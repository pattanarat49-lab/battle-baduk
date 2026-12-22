// Serves the static game and keeps anonymous play statistics in a SQLite-backed Durable Object.
// POST /api/event  {type: "start"|"move"|"end", game, player, char, size, color, winner, how, moves, state}
// GET  /stats      summary page and games in progress,  GET /api/stats  the same numbers as JSON
// GET  /watch?g=…  live board of one game,  GET /api/game?g=…  its latest position
// POST /api/acct/<op>  accounts, leaderboard, chat, online rooms, weekly tournament (worker/hub.js), in their own Durable Object
// GET  /api/ws         the same over a WebSocket, with live updates of subscribed keys
// POST /api/ask  a character answers a typed question with a language model (worker/ask.js)
// GET  /api/cancel  always {n: 0}, without touching the Durable Object: game pages opened before the cancel button was removed still poll it
import { DurableObject } from "cloudflare:workers";
import { WATCH } from "./watch.js";
import { makeHub } from "./hub.js";
import { ask, LIMITS } from "./ask.js";

const CHARS = {
  michio: "ครูมิชิโอะ", mek: "เมฆ", chai: "ไรเดอร์ชัย", win: "ลุงวิน", ek: "ครูเอก", yuto: "ยูโตะ", joker: "โจ๊กเกอร์",
  chris: "คริส", kai: "ไค", jay: "เจ",
  weiqi: "เว่ยฉี", tora: "โทระ", kan: "กัน", todo: "โทโด", kuroshiro: "คุโระ & ชิโระ", sai: "ไซ", takemiya: "ทาเคมิยะ", changho: "อีชางโฮ", seigen: "อู๋ ชิงหยวน", hikaru: "ฮิคารุ"
};
const HOWS = new Set(["score", "resign", "timeout"]);
const id = v => typeof v === "string" && /^[a-z0-9]{6,32}$/.test(v) ? v : null;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, GET, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" };

export class Stats extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // who is on the site right now: player -> last time heard from, kept in memory only (no rows read or written)
    this.online = new Map();
    this.sql.exec(`CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY, player TEXT, char TEXT, size INTEGER, color INTEGER,
      started INTEGER, ended INTEGER, winner TEXT, how TEXT, moves INTEGER)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS live (game TEXT PRIMARY KEY, char TEXT, updated INTEGER, ended INTEGER, state TEXT)`);
    // placement-test results (games against Hikaru); rank: 1 kyu = 0, 15 kyu = -14, 1 dan = 1
    this.sql.exec(`CREATE TABLE IF NOT EXISTS exams (game TEXT PRIMARY KEY, player TEXT, ended INTEGER, how TEXT, moves INTEGER,
      graded INTEGER, not_best REAL, rank REAL)`);
    // Cloudflare bills every row a query reads, so nothing here may scan a whole table on a regular request.
    // live has no index on updated on purpose: every move rewrites that column, and an index would double the rows written
    this.sql.exec("DROP INDEX IF EXISTS live_updated");
    this.sql.exec("CREATE INDEX IF NOT EXISTS games_started ON games (started)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS exams_ended ON exams (ended)");
    // running totals for the stats page, kept up to date as games start and end; char '' is the all-characters total
    this.sql.exec(`CREATE TABLE IF NOT EXISTS tally (char TEXT PRIMARY KEY, games INTEGER, players INTEGER, finished INTEGER, cancelled INTEGER,
      human_wins INTEGER, ai_wins INTEGER, resigns INTEGER, timeouts INTEGER, moves_sum INTEGER, moves_n INTEGER)`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS tally_players (player TEXT, char TEXT, PRIMARY KEY (player, char))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS daily (day TEXT PRIMARY KEY, games INTEGER, players INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS daily_players (player TEXT, day TEXT, PRIMARY KEY (player, day))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS exam_tally (id INTEGER PRIMARY KEY, tests INTEGER, players INTEGER, ranked INTEGER, full INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS exam_players (player TEXT PRIMARY KEY)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS exam_ranks (r REAL PRIMARY KEY, n INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER)");
    // Analysis and Tsumego: how many times they were opened and by how many players (one row per mode, one per player and mode)
    this.sql.exec("CREATE TABLE IF NOT EXISTS mode_tally (mode TEXT PRIMARY KEY, opens INTEGER, players INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS mode_players (player TEXT, mode TEXT, PRIMARY KEY (player, mode))");
    // LEARN: each lesson passed for the first time, per device; running totals so the stats page reads only small tables
    this.sql.exec("CREATE TABLE IF NOT EXISTS learn_done (player TEXT, lesson TEXT, PRIMARY KEY (player, lesson))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS learn_lessons (lesson TEXT PRIMARY KEY, idx INTEGER, title TEXT, players INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS learn_people (player TEXT PRIMARY KEY, n INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS learn_hist (n INTEGER PRIMARY KEY, players INTEGER)");
    // AI test matches (two characters, run by .github/workflows/ai-match.yml): kept out of the players' totals
    this.sql.exec("CREATE TABLE IF NOT EXISTS matches (game TEXT PRIMARY KEY, b TEXT, w TEXT, winner TEXT, how TEXT, margin REAL, moves INTEGER, ended INTEGER)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS matches_ended ON matches (ended)");
    // typed questions answered by the language model, per UTC day (Workers AI's free allocation resets then); who '' is the whole site
    this.sql.exec("CREATE TABLE IF NOT EXISTS asks (day TEXT, who TEXT, n INTEGER, PRIMARY KEY (day, who)) WITHOUT ROWID");
    this.askTimes = new Map(); // who -> times of the last minute's questions, in memory only
    if ((this.sql.exec("SELECT v FROM meta WHERE k = 'tally'").toArray()[0]?.v || 0) < 1) ctx.storage.transactionSync(() => this.rebuildTally());
  }
  // counts one question to the language model, or says which limit it hit: "busy" (this minute), "you" or "site" (today)
  takeAsk(who) {
    const now = Date.now(), day = new Date(now).toISOString().slice(0, 10);
    const recent = (this.askTimes.get(who) || []).filter(t => now - t < 60e3);
    if (recent.length >= LIMITS.minute) return "busy";
    const n = w => this.sql.exec("SELECT n FROM asks WHERE day = ? AND who = ?", day, w).toArray()[0]?.n || 0;
    const site = n("");
    if (site >= LIMITS.day) return "site";
    if (n(who) >= LIMITS.each) return "you";
    if (!site) this.sql.exec("DELETE FROM asks WHERE day < ?", day);
    if (this.askTimes.size > 2000) this.askTimes.clear();
    recent.push(now); this.askTimes.set(who, recent);
    for (const w of ["", who]) this.sql.exec("INSERT INTO asks (day, who, n) VALUES (?, ?, 1) ON CONFLICT (day, who) DO UPDATE SET n = n + 1", day, w);
    return null;
  }
  // one-off upgrade of older data: fills in exam fields added later, then counts every stored game into the running totals
  rebuildTally() {
    // games that ended before the rank threshold was lowered still get a rank from the share of non-Best moves they stored
    // average move score (Best 0, Good 1, Normal 2, Bad 3), added 2026-10-29; older rows have none
    if (!this.sql.exec("PRAGMA table_info(exams)").toArray().some(c => c.name === "score")) this.sql.exec("ALTER TABLE exams ADD COLUMN score REAL");
    for (const r of this.sql.exec("SELECT game, not_best FROM exams WHERE rank IS NULL AND graded >= 20 AND moves >= 100 AND not_best IS NOT NULL").toArray())
      this.sql.exec("UPDATE exams SET rank = ? WHERE game = ?", Math.round(estimateRankOld(r.not_best) * 10) / 10, r.game);
    for (const t of ["tally", "tally_players", "daily", "daily_players", "exam_tally", "exam_players", "exam_ranks"]) this.sql.exec(`DELETE FROM ${t}`);
    const sums = `COUNT(*), COUNT(DISTINCT player), COALESCE(SUM(ended IS NOT NULL AND how != 'cancel'), 0), COALESCE(SUM(how = 'cancel'), 0),
      COALESCE(SUM(winner = 'human'), 0), COALESCE(SUM(winner = 'ai'), 0), COALESCE(SUM(how = 'resign'), 0), COALESCE(SUM(how = 'timeout'), 0),
      COALESCE(SUM(moves), 0), COUNT(moves) FROM games`;
    this.sql.exec(`INSERT INTO tally SELECT char, ${sums} GROUP BY char`);
    this.sql.exec(`INSERT INTO tally SELECT '', ${sums}`);
    this.sql.exec("INSERT OR IGNORE INTO tally_players SELECT DISTINCT player, char FROM games");
    this.sql.exec("INSERT OR IGNORE INTO tally_players SELECT DISTINCT player, '' FROM games");
    this.sql.exec(`INSERT INTO daily SELECT ${DAY_SQL} AS day, COUNT(*), COUNT(DISTINCT player) FROM games GROUP BY day`);
    this.sql.exec(`INSERT OR IGNORE INTO daily_players SELECT DISTINCT player, ${DAY_SQL} FROM games`);
    this.sql.exec(`INSERT INTO exam_tally SELECT 1, COUNT(*), COUNT(DISTINCT player), COALESCE(SUM(rank IS NOT NULL), 0), COALESCE(SUM(rank IS NOT NULL AND how = 'score'), 0) FROM exams`);
    this.sql.exec("INSERT OR IGNORE INTO exam_players SELECT DISTINCT player FROM exams");
    this.sql.exec("INSERT INTO exam_ranks SELECT ROUND(rank) AS r, COUNT(*) FROM exams WHERE rank IS NOT NULL GROUP BY r");
    this.sql.exec("INSERT INTO meta (k, v) VALUES ('tally', 1) ON CONFLICT(k) DO UPDATE SET v = 1");
  }
  // adds to a character's totals and to the all-characters row
  bump(char, cols) {
    const set = Object.keys(cols).map(c => `${c} = ${c} + ?`).join(", "), vals = Object.values(cols);
    for (const c of [char, ""]) {
      this.sql.exec("INSERT OR IGNORE INTO tally VALUES (?, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)", c);
      this.sql.exec(`UPDATE tally SET ${set} WHERE char = ?`, ...vals, c);
    }
  }
  // true when this is the first time the row goes in
  firstTime(sql, ...args) { return this.sql.exec(sql, ...args).rowsWritten > 0; }
  // latest position of a game, kept for spectators; old rows are dropped as new ones arrive
  saveState(e, ended) {
    if (!e.state) return;
    if (e.match) e.state = { ...e.state, match: e.match, result: e.result || null };
    const now = Date.now();
    this.sql.exec(`INSERT INTO live (game, char, updated, ended, state) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(game) DO UPDATE SET updated = excluded.updated, ended = COALESCE(live.ended, excluded.ended), state = excluded.state`,
      e.game, e.char, now, ended ? now : null, JSON.stringify(e.state));
    if (e.type === "start") this.sql.exec("DELETE FROM live WHERE updated < ?", now - 864e5);
  }
  liveGames() {
    return this.sql.exec(`SELECT live.game, live.char, updated, live.ended, state, games.how FROM live LEFT JOIN games ON games.id = live.game
        WHERE updated >= ? ORDER BY updated DESC LIMIT 50`, Date.now() - 20 * 6e4)
      .toArray().map(r => { const st = JSON.parse(r.state); return { game: r.game, char: r.char, updated: r.updated, ended: r.ended, how: r.how || (st.result && st.result.how), size: st.size, moveNo: st.moveNo, human: st.human, match: st.match || null }; });
  }
  game(g) {
    const r = this.sql.exec("SELECT game, char, updated, ended, state FROM live WHERE game = ?", g).toArray()[0];
    if (!r) return null;
    const res = this.sql.exec("SELECT winner, how FROM games WHERE id = ?", g).toArray()[0] || {};
    return { game: r.game, char: r.char, updated: r.updated, ended: r.ended, winner: res.winner || null, how: res.how || null, now: Date.now(), ...JSON.parse(r.state) };
  }
  record(e) {
    const now = Date.now();
    if (e.player && e.player !== "aimatch") this.online.set(e.player, now);
    if (e.type === "ping") return;
    if (e.type === "open") {
      this.sql.exec("INSERT INTO mode_tally VALUES (?, 1, 0) ON CONFLICT(mode) DO UPDATE SET opens = opens + 1", e.mode);
      if (this.firstTime("INSERT OR IGNORE INTO mode_players VALUES (?, ?)", e.player, e.mode)) this.sql.exec("UPDATE mode_tally SET players = players + 1 WHERE mode = ?", e.mode);
      return;
    }
    if (e.type === "learn") {
      for (const l of e.lessons) {
        if (!this.firstTime("INSERT OR IGNORE INTO learn_done VALUES (?, ?)", e.player, l.id)) continue;
        this.sql.exec("INSERT INTO learn_lessons VALUES (?, ?, ?, 1) ON CONFLICT(lesson) DO UPDATE SET players = players + 1, idx = excluded.idx, title = excluded.title", l.id, l.i, l.t);
        const n = this.sql.exec("INSERT INTO learn_people VALUES (?, 1) ON CONFLICT(player) DO UPDATE SET n = n + 1 RETURNING n", e.player).toArray()[0].n;
        if (n > 1) this.sql.exec("UPDATE learn_hist SET players = players - 1 WHERE n = ?", n - 1);
        this.sql.exec("INSERT INTO learn_hist VALUES (?, 1) ON CONFLICT(n) DO UPDATE SET players = players + 1", n);
      }
      return;
    }
    if (e.type === "move") { this.saveState(e, false); return; }
    if (e.match) {
      this.saveState(e, e.type === "end");
      if (e.type === "end") this.sql.exec("INSERT OR IGNORE INTO matches VALUES (?, ?, ?, ?, ?, ?, ?, ?)", e.game, e.match.b, e.match.w, e.result.winner, e.result.how, e.result.margin, e.moves, now);
      return;
    }
    if (e.type === "start") {
      this.saveState(e, false);
      if (!this.firstTime("INSERT OR IGNORE INTO games (id, player, char, size, color, started) VALUES (?, ?, ?, ?, ?, ?)",
        e.game, e.player, e.char, e.size, e.color, now)) return;
      this.bump(e.char, { games: 1 });
      for (const c of [e.char, ""])
        if (this.firstTime("INSERT OR IGNORE INTO tally_players VALUES (?, ?)", e.player, c)) this.sql.exec("UPDATE tally SET players = players + 1 WHERE char = ?", c);
      const day = thaiDay(now);
      this.sql.exec("INSERT INTO daily VALUES (?, 1, 0) ON CONFLICT(day) DO UPDATE SET games = games + 1", day);
      if (this.firstTime("INSERT OR IGNORE INTO daily_players VALUES (?, ?)", e.player, day)) this.sql.exec("UPDATE daily SET players = players + 1 WHERE day = ?", day);
    } else {
      this.saveState(e, true);
      // only the first result of a game counts
      const g = this.sql.exec("SELECT char, ended, how FROM games WHERE id = ?", e.game).toArray()[0];
      if (g && g.ended === null) {
        this.sql.exec("UPDATE games SET ended = ?, winner = ?, how = ?, moves = ? WHERE id = ?", now, e.winner, e.how, e.moves, e.game);
        this.bump(g.char, { finished: 1, human_wins: +(e.winner === "human"), ai_wins: +(e.winner === "ai"), resigns: +(e.how === "resign"),
          timeouts: +(e.how === "timeout"), moves_sum: e.moves ?? 0, moves_n: +(e.moves !== null) });
      }
      const cancelled = g?.how === "cancel";
      if (e.exam && !cancelled && this.firstTime("INSERT OR IGNORE INTO exams (game, player, ended, how, moves, graded, not_best, rank, score) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        e.game, e.player, now, e.how, e.moves, e.exam.graded, e.exam.notBest, e.exam.rank, e.exam.score)) {
        const ranked = e.exam.rank !== null;
        this.sql.exec("INSERT OR IGNORE INTO exam_tally VALUES (1, 0, 0, 0, 0)");
        this.sql.exec("UPDATE exam_tally SET tests = tests + 1, ranked = ranked + ?, full = full + ? WHERE id = 1", +ranked, +(ranked && e.how === "score"));
        if (this.firstTime("INSERT OR IGNORE INTO exam_players VALUES (?)", e.player)) this.sql.exec("UPDATE exam_tally SET players = players + 1 WHERE id = 1");
        if (ranked) this.sql.exec("INSERT INTO exam_ranks VALUES (ROUND(?), 1) ON CONFLICT(r) DO UPDATE SET n = n + 1", e.exam.rank);
      }
    }
  }
  // one answer serves every visitor for a minute
  charTally() {
    return Object.fromEntries(this.sql.exec("SELECT char, human_wins, ai_wins FROM tally WHERE char != ''").toArray().map(r => [r.char, { hw: r.human_wins || 0, aw: r.ai_wins || 0 }]));
  }
  summary() {
    if (!(this.sumCache && Date.now() - this.sumCache.at < 6e4)) this.sumCache = { at: Date.now(), s: this.summaryNow() };
    return { ...this.sumCache.s, online: this.onlineNow() };
  }
  // a page pings every 2 minutes while it is visible, so anyone heard from in the last 3 minutes is counted as online
  onlineNow() {
    const since = Date.now() - 18e4;
    for (const [p, t] of this.online) if (t < since) this.online.delete(p);
    return this.online.size;
  }
  summaryNow() {
    const all = this.sql.exec("SELECT * FROM tally").toArray().map(r => ({ ...r, avg_moves: r.moves_n ? r.moves_sum / r.moves_n : null }));
    const rows = all.filter(r => r.char !== ""), total = all.find(r => r.char === "") || { games: 0, players: 0 };
    const days = this.sql.exec("SELECT day, games, players FROM daily WHERE day >= ? ORDER BY day", thaiDay(Date.now() - 14 * 864e5)).toArray();
    const exams = this.sql.exec("SELECT tests, players, ranked, full FROM exam_tally").toArray()[0] || { tests: 0, players: 0, ranked: 0, full: 0 };
    const examRanks = this.sql.exec("SELECT r, n FROM exam_ranks ORDER BY r DESC").toArray();
    const examRecent = this.sql.exec("SELECT ended, how, moves, graded, not_best, rank, score FROM exams ORDER BY ended DESC LIMIT 10").toArray();
    const modes = Object.fromEntries(this.sql.exec("SELECT mode, opens, players FROM mode_tally").toArray().map(r => [r.mode, r]));
    const learn = { lessons: this.sql.exec("SELECT lesson, idx, title, players FROM learn_lessons ORDER BY idx").toArray(),
      hist: this.sql.exec("SELECT n, players FROM learn_hist WHERE players > 0 ORDER BY n").toArray() };
    const matches = this.sql.exec("SELECT game, b, w, winner, how, margin, moves, ended FROM matches ORDER BY ended DESC LIMIT 40").toArray();
    return { total, chars: rows, days, live: this.liveGames(), exams, examRanks, examRecent, modes, learn, matches };
  }
}

// the stats page counts days in Thai time
const thaiDay = t => new Date(t + 7 * 36e5).toISOString().slice(0, 10);
const DAY_SQL = "date(started / 1000, 'unixepoch', '+7 hours')";

// only well-formed positions are stored and shown to spectators
function cleanState(s) {
  if (!s || ![9, 13, 19].includes(s.size) || typeof s.board !== "string" || s.board.length !== s.size * s.size || !/^[.bw]+$/.test(s.board)) return null;
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi ? v : 0;
  const clock = c => Array.isArray(c) && c.length === 3 ? [int(c[0], 0, 3600), int(c[1], 0, 9), int(c[2], 0, 60)] : null;
  return { size: s.size, board: s.board, last: int(s.last, -1, 360), moveNo: int(s.moveNo, 0, 2000), toPlay: s.toPlay === 2 ? 2 : 1, human: s.human === 2 ? 2 : 1,
    caps: Array.isArray(s.caps) ? [int(s.caps[0], 0, 400), int(s.caps[1], 0, 400)] : [0, 0],
    clocks: Array.isArray(s.clocks) && s.clocks.length === 2 ? [clock(s.clocks[0]), clock(s.clocks[1])] : null, winB: int(s.winB, 0, 100),
    leadB: typeof s.leadB === "number" && Math.abs(s.leadB) <= 400 ? Math.round(s.leadB * 10) / 10 : null,
    moves: Array.isArray(s.moves) && s.moves.length <= 1000 && s.moves.every(m => Number.isInteger(m) && m >= -1 && m < s.size * s.size) ? s.moves : null };
}

// LEARN on /stats: who opened it, who passed lessons, how far they got, and how many passed each lesson
function learnSection(s) {
  const L = s.learn || { lessons: [], hist: [] }, o = (s.modes || {}).learn || {};
  const people = L.hist.reduce((a, r) => a + r.players, 0), clears = L.hist.reduce((a, r) => a + r.n * r.players, 0);
  const top = Math.max(1, ...L.lessons.map(r => r.players));
  const hist = L.hist.length ? `<div class="wrap" style="margin-top:10px;padding:8px 14px">${L.hist.map(r => `<div class="day"><span>${r.n} ด่าน</span><i style="width:${Math.max(2, r.players / Math.max(...L.hist.map(x => x.players)) * 100)}%"></i><b>${r.players} คน</b></div>`).join("")}</div>` : "";
  const table = L.lessons.length ? `<div class="wrap" style="margin-top:10px"><table style="min-width:0"><thead><tr><th style="text-align:left">ด่าน</th><th>ผ่านแล้ว</th><th style="width:40%"></th></tr></thead><tbody>${L.lessons.map(r => `<tr><th>${r.idx + 1}. ${r.title || r.lesson}</th><td>${r.players} คน</td><td><div class="day" style="grid-template-columns:1fr;padding:0"><i style="width:${Math.max(2, r.players / top * 100)}%"></i></div></td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">ยังไม่มีใครผ่านด่าน</p>`;
  return `<section><h2>Learn (บทเรียน)</h2><div class="tiles"><div class="tile"><b>${o.players || 0} คน</b><span>เคยเปิด Learn (${o.opens || 0} ครั้ง)</span></div>
<div class="tile"><b>${people} คน</b><span>ผ่านอย่างน้อย 1 ด่าน · รวมผ่าน ${clears} ด่าน${people ? ` · เฉลี่ย ${(clears / people).toFixed(1)} ด่าน/คน` : ""}</span></div></div>
${people ? `<p class="muted" style="margin:10px 0 0">แต่ละคนผ่านไปกี่ด่าน</p>` : ""}${hist}${table}
<p class="muted">นับตั้งแต่ 12 พ.ย. 2026 · นับคนตามเครื่อง · ด่านที่ผ่านไว้ก่อนหน้าจะถูกนับเมื่อคนนั้นเปิด Learn ครั้งถัดไป</p></section>`;
}
const MODES = new Set(["analysis", "tsumego", "photo", "learn", "joseki", "kifu"]); // photo: a board picture uploaded in Analysis
function clean(b) {
  if (b && b.type === "ping") { const player = id(b.player); return player ? { type: "ping", player } : null; }
  if (b && b.type === "learn") {
    const player = id(b.player);
    const lessons = Array.isArray(b.lessons) ? b.lessons.slice(0, 100).filter(l => l && typeof l.id === "string" && /^[a-z0-9]{1,12}$/.test(l.id) && Number.isInteger(l.i) && l.i >= 0 && l.i < 500)
      .map(l => ({ id: l.id, i: l.i, t: typeof l.t === "string" ? l.t.replace(/[<>&"'`]/g, "").slice(0, 40) : "" })) : [];
    return player && lessons.length ? { type: "learn", player, lessons } : null;
  }
  if (b && b.type === "open") { const player = id(b.player); return player && MODES.has(b.mode) ? { type: "open", player, mode: b.mode } : null; }
  if (!b || !["start", "move", "end"].includes(b.type)) return null;
  const e = { type: b.type, game: id(b.game), player: id(b.player), char: b.char, state: cleanState(b.state) };
  if (!e.game || !e.player || !(e.char in CHARS)) return null;
  if (b.match) {
    // an AI test match: black and white characters, the winner as a colour and the margin in points
    if (!(b.match.b in CHARS) || !(b.match.w in CHARS) || b.match.b !== e.char) return null;
    e.match = { b: b.match.b, w: b.match.w };
    if (b.type === "end") {
      if (b.winner !== "b" && b.winner !== "w") return null;
      const m = typeof b.margin === "number" && isFinite(b.margin) && Math.abs(b.margin) < 400 ? Math.round(Math.abs(b.margin) * 10) / 10 : null;
      e.result = { winner: b.winner, how: HOWS.has(b.how) ? b.how : "score", margin: m };
      e.moves = Number.isInteger(b.moves) && b.moves >= 0 && b.moves < 2000 ? b.moves : null;
    }
    return b.type === "move" && !e.state ? null : e;
  }
  if (b.type === "move") return e.state ? e : null;
  if (b.type === "start") {
    e.size = [9, 13, 19].includes(b.size) ? b.size : 19;
    e.color = b.color === 2 ? 2 : 1;
  } else {
    if (b.winner !== "human" && b.winner !== "ai") return null;
    e.winner = b.winner; e.how = HOWS.has(b.how) ? b.how : "score";
    e.moves = Number.isInteger(b.moves) && b.moves >= 0 && b.moves < 2000 ? b.moves : null;
    const x = b.exam;
    if (e.char === "hikaru" && x && Number.isInteger(x.graded) && x.graded >= 0 && x.graded < 1000) {
      const num = (v, lo, hi) => typeof v === "number" && isFinite(v) && v >= lo && v <= hi ? v : null;
      e.exam = { graded: x.graded, notBest: num(x.notBest, 0, 100), score: num(x.score, 0, 3), rank: null };
      // an older page may leave the rank out; it is the same estimate the game shows
      if (x.graded >= 20 && e.moves >= 100) e.exam.rank = num(x.rank, -30, 10) ??
        (e.exam.score !== null ? Math.round(estimateRank(e.exam.score) * 10) / 10 : e.exam.notBest === null ? null : Math.round(estimateRankOld(e.exam.notBest) * 10) / 10);
    }
  }
  return e;
}

const pct = (a, b) => b ? Math.round(100 * a / b) + "%" : "–";
// same bands as EXAM_BANDS in src/nn_main.js: an average move score (Best 0, Good 1, Normal 2, Bad 3) below "under" reads as "rank"
const EXAM_BANDS = [[0.11, 5], [0.22, 4], [0.33, 3], [0.44, 2], [0.55, 1], [0.66, 0], [0.77, -1], [0.88, -2], [0.99, -3], [1.10, -4],
  [1.14, -5], [1.18, -6], [1.22, -7], [1.36, -8], [1.50, -9], [1.65, -10], [1.80, -11], [Infinity, -12]];
// the table before 2026-10-29, by share of non-Best moves, for results sent without a score
const EXAM_CALIB_OLD = [{ rank: -14, avg: 60 }, { rank: -7, avg: 50.5 }, { rank: -4, avg: 30 }, { rank: 1, avg: 18.25 }, { rank: 4, avg: 10.3 }, { rank: 5, avg: 4.35 }];
function rankFrom(T, avg) {
  if (avg >= T[0].avg) return T[0].rank;
  for (let i = 1; i < T.length; i++) if (avg >= T[i].avg) {
    const a = T[i - 1], b = T[i]; return a.rank + (a.avg - avg) / (a.avg - b.avg) * (b.rank - a.rank);
  }
  return T[T.length - 1].rank;
}
const estimateRank = v => EXAM_BANDS.find(([under]) => v < under)[1], estimateRankOld = v => rankFrom(EXAM_CALIB_OLD, v);
const rankName = v => { const r = Math.min(9, Math.floor(v + 1e-6)); return r >= 1 ? r + " ดั้ง" : (1 - r) + " คิว"; };
const HOW_TH = { score: "นับแต้ม", resign: "ยอมแพ้", timeout: "หมดเวลา", cancel: "ยกเลิก" };
// AI test matches: a standings table (wins, losses, average margin) and the latest games, each linked to its board
function matchSection(s, ago) {
  const ms = s.matches || [];
  if (!ms.length) return "";
  const st = {};
  const row = k => st[k] || (st[k] = { w: 0, l: 0, pts: 0 });
  for (const m of ms) {
    const win = m.winner === "b" ? m.b : m.w, lose = m.winner === "b" ? m.w : m.b;
    row(win).w++; row(lose).l++; row(win).pts += m.margin || 0; row(lose).pts -= m.margin || 0;
  }
  const table = Object.entries(st).sort((a, b) => b[1].w - a[1].w || b[1].pts - a[1].pts).map(([k, r]) =>
    `<tr><th>${CHARS[k]}</th><td>${r.w}</td><td>${r.l}</td><td>${(r.pts >= 0 ? "+" : "") + (r.pts / (r.w + r.l)).toFixed(1)}</td></tr>`).join("");
  const games = ms.map(m => `<tr><th><a href="/watch?g=${m.game}">${CHARS[m.b]} ⚫ vs ⚪ ${CHARS[m.w]}</a></th><td>${CHARS[m.winner === "b" ? m.b : m.w]} ชนะ</td>
    <td>${m.margin === null ? "–" : (m.how === "score" ? "" : "~") + m.margin + " แต้ม"}</td><td>${HOW_TH[m.how] || m.how}</td><td>${m.moves ?? "–"}</td><td>${ago(m.ended)}</td></tr>`).join("");
  return `<section><h2>AI แข่งกันเอง (ทดสอบ)</h2><div class="wrap"><table style="min-width:0"><thead><tr><th style="text-align:left">ตัวละคร</th><th>ชนะ</th><th>แพ้</th><th>แต้มเฉลี่ยต่อเกม</th></tr></thead><tbody>${table}</tbody></table></div>
<div class="wrap" style="margin-top:10px"><table><thead><tr><th style="text-align:left">เกม</th><th>ผล</th><th>ห่าง</th><th>จบด้วย</th><th>ตา</th><th>เมื่อ</th></tr></thead><tbody>${games}</tbody></table></div>
<p class="muted">เกมทดสอบที่ AI เล่นกันเองบนเซิร์ฟเวอร์ ไม่นับรวมในสถิติผู้เล่น · "~" คือแต้มที่ AI ประเมินตอนอีกฝ่ายยอมแพ้</p></section>`;
}
function page(s) {
  const order = Object.keys(CHARS);
  const by = Object.fromEntries(s.chars.map(r => [r.char, r]));
  const rows = order.map(k => {
    const r = by[k] || {};
    const fin = (r.human_wins || 0) + (r.ai_wins || 0);
    return `<tr><th>${CHARS[k]}</th><td>${r.games || 0}</td><td>${r.players || 0}</td><td>${fin}</td>
      <td>${r.human_wins || 0}</td><td>${r.ai_wins || 0}</td><td>${pct(r.human_wins || 0, fin)}</td><td>${r.avg_moves ? Math.round(r.avg_moves) : "–"}</td></tr>`;
  }).join("");
  const max = Math.max(1, ...s.days.map(d => d.games));
  const days = s.days.map(d => `<div class="day"><span>${d.day.slice(5)}</span><i style="width:${Math.round(100 * d.games / max)}%"></i><b>${d.games} เกม · ${d.players} คน</b></div>`).join("") || "<p class=\"muted\">ยังไม่มีข้อมูล</p>";
  const ago = t => { const m = Math.round((s.now - t) / 6e4); return m < 1 ? "เมื่อสักครู่" : m < 60 ? m + " นาทีที่แล้ว" : m < 1440 ? Math.round(m / 60) + " ชั่วโมงที่แล้ว" : Math.round(m / 1440) + " วันที่แล้ว"; };
  const live = s.live.length ? `<div class="live">${s.live.map(g => `<a class="lg${g.match ? " ai" : ""}" href="/watch?g=${g.game}"><b>${g.match ? `${CHARS[g.match.b]} ⚫ vs ⚪ ${CHARS[g.match.w]}` : CHARS[g.char]}</b>
    <span>${g.match ? "AI ทดสอบ" : `${g.size}×${g.size} · คนถือ${g.human === 1 ? "ดำ" : "ขาว"}`} · ตาที่ ${g.moveNo}</span><span class="${g.ended ? "done" : "on"}">${g.how === "cancel" ? "ยกเลิก" : g.ended ? "จบแล้ว" : "● กำลังเล่น"} · ${ago(g.updated)}</span></a>`).join("")}</div>`
    : `<p class="muted">ตอนนี้ยังไม่มีใครเล่นอยู่ (หน้านี้รีเฟรชเองทุก 1 นาที)</p>`;
  return `<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">

<title>Baduk Battle Stats</title>
<style>
:root { --bg: #15333a; --surface: #20474f; --fg: #f3ead8; --muted: #b3c8c5; --line: rgba(243,234,216,.14); --accent: #e3b06a; color-scheme: dark; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.5 "IBM Plex Sans Thai", "Leelawadee UI", system-ui, sans-serif; padding: 20px 16px; }
main { max-width: 860px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
h1 { margin: 0; font-size: 28px; } h2 { margin: 0 0 8px; font-size: 18px; color: var(--accent); }
.tiles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.tile { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px; }
.tile b { display: block; font-size: 30px; font-variant-numeric: tabular-nums; } .tile span, .muted { color: var(--muted); font-size: 13px; }
.wrap { overflow-x: auto; background: var(--surface); border: 1px solid var(--line); border-radius: 12px; }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; min-width: 560px; }
th, td { padding: 8px 10px; border-bottom: 1px solid var(--line); text-align: right; white-space: nowrap; }
thead th { color: var(--muted); font-weight: 500; font-size: 13px; } tbody th { text-align: left; } tr:last-child > * { border-bottom: 0; }
.day { display: grid; grid-template-columns: 48px 1fr auto; gap: 10px; align-items: center; font-size: 13px; padding: 3px 0; }
.live { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
.lg { display: flex; flex-direction: column; gap: 2px; background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 10px 14px; color: var(--fg); text-decoration: none; }
.online b { color: #9fd8c0; }
.lg:hover { border-color: var(--accent); } .lg.ai { border-style: dashed; } .lg span { font-size: 13px; color: var(--muted); } .lg .on { color: #9fd8c0; }
.day i { display: block; height: 10px; border-radius: 5px; background: var(--accent); min-width: 4px; } .day span, .day b { color: var(--muted); font-weight: 400; }
</style></head><body><main>
<h1>สถิติ Baduk Battle</h1>
<div class="tile online"><b>● ${s.online || 0} คน</b><span>ออนไลน์อยู่ตอนนี้ (เปิดเว็บอยู่ใน 3 นาทีล่าสุด · อัปเดตทุก 1 นาที)</span></div>
<div class="tiles"><div class="tile"><b>${s.total.games}</b><span>เกมที่เริ่มเล่นทั้งหมด</span></div><div class="tile"><b>${s.total.players}</b><span>ผู้เล่น (นับตามเครื่อง)</span></div></div>
<section><h2>กำลังเล่นอยู่ตอนนี้</h2>${live}</section>
<section><h2>โหมดอื่น</h2><div class="tiles">${[["analysis", "Analysis (วิเคราะห์เกม)", "เปิด"], ["tsumego", "Tsumego (โจทย์)", "เปิด"], ["joseki", "Joseki (คลังโจเซกิ)", "เปิด"], ["kifu", "Kifu (คลังเกมมืออาชีพ)", "เปิด"], ["learn", "Learn (เรียนแบบ Duolingo)", "เปิด"], ["photo", "อัปโหลดรูปกระดาน (Analysis)", "อัปรูป"]].map(([k, t, v]) => { const m = (s.modes || {})[k] || {};
  return `<div class="tile"><b>${m.players || 0} คน</b><span>${t} · ${v}ทั้งหมด ${m.opens || 0} ครั้ง</span></div>`; }).join("")}</div>
<p class="muted">นับตั้งแต่ 31 ต.ค. 2026 · นับคนตามเครื่อง · เปิดซ้ำในหน้าเดิมโดยไม่รีเฟรชนับครั้งเดียว · อัปรูปนับเริ่ม 31 ต.ค. และนับทุกครั้งที่อัป</p></section>
${learnSection(s)}
<section><h2>สอบวัดระดับ (ฮิคารุ)</h2>
<div class="tiles"><div class="tile"><b>${s.exams.tests || 0}</b><span>สอบจบแล้ว (${s.exams.players || 0} คน)</span></div>
<div class="tile"><b>${s.exams.ranked || 0}</b><span>ได้ผลระดับ (เกมยาวอย่างน้อย 100 ตา) · เล่นจนนับแต้ม ${s.exams.full || 0}</span></div></div>
${s.examRanks.length ? `<div class="wrap" style="margin-top:10px"><table style="min-width:0"><thead><tr><th style="text-align:left">ระดับที่ได้</th><th>จำนวน</th></tr></thead><tbody>${s.examRanks.map(r => `<tr><th>${rankName(r.r)}</th><td>${r.n}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">ยังไม่มีใครสอบจบ</p>`}
${s.examRecent.length ? `<div class="wrap" style="margin-top:10px"><table style="min-width:0"><thead><tr><th style="text-align:left">ล่าสุด</th><th>ผล</th><th>คะแนน</th><th>ไม่ใช่ Best</th><th>ตาที่ให้คะแนน</th><th>จบด้วย</th></tr></thead><tbody>${s.examRecent.map(r => `<tr><th>${ago(r.ended)}</th><td>${r.rank === null ? "ไม่พอประเมิน" : rankName(r.rank)}</td><td>${r.score === null ? "–" : r.score.toFixed(2)}</td><td>${r.not_best === null ? "–" : Math.round(r.not_best) + "%"}</td><td>${r.graded}</td><td>${HOW_TH[r.how] || r.how}</td></tr>`).join("")}</tbody></table></div>` : ""}
<p class="muted">แนะนำให้ผู้สอบเล่นจนจบกระดานและนับแต้ม ผลจะใกล้เคียงที่สุด</p>
<details open style="margin-top:10px"><summary style="cursor:pointer;color:var(--accent)">ตารางให้คะแนนที่ใช้อยู่ตอนนี้</summary>
<p class="muted">เกรดแต่ละตา (แต้มที่เสียเทียบกับตาที่ดีที่สุด): Best ≤ 0.5 = 0 คะแนน · Good ≤ 2 = 1 · Normal ≤ 5 = 2 · Bad มากกว่า 5 = 3 ·
คะแนนเฉลี่ย = ผลรวม ÷ จำนวนตาที่ได้เกรด (ยิ่งน้อยยิ่งเก่ง) · ต้องได้เกรดอย่างน้อย 20 ตา และเกมยาวอย่างน้อย 100 ตา</p>
<div class="wrap"><table style="min-width:0"><thead><tr><th style="text-align:left">คะแนนเฉลี่ย</th><th>ระดับ</th></tr></thead><tbody>${EXAM_BANDS.map(([under, r], i) => {
  const lo = i ? EXAM_BANDS[i - 1][0] : 0;
  return `<tr><th>${under === Infinity ? lo.toFixed(2) + " ขึ้นไป" : i ? lo.toFixed(2) + "–" + under.toFixed(2) : "ต่ำกว่า " + under.toFixed(2)}</th><td>${rankName(r)}</td></tr>`;
}).join("")}</tbody></table></div>
<p class="muted">โบนัส (บวกกันได้ สูงสุด 9 ดั้ง): ชนะฮิคารุ +1 (ชนะ 10 แต้มขึ้นไป +2) · Bad ไม่เกิน 2% และ Normal ไม่เกิน 10% +1 · Best เกิน 80% +1</p></details></section>
<section><h2>แยกตามตัวละคร</h2><div class="wrap"><table>
<thead><tr><th style="text-align:left">ตัวละคร</th><th>เกม</th><th>ผู้เล่น</th><th>เล่นจบ</th><th>คนชนะ</th><th>AI ชนะ</th><th>คนชนะ %</th><th>ตาเฉลี่ย</th></tr></thead>
<tbody>${rows}</tbody></table></div>
<p class="muted">"เล่นจบ" นับเกมที่มีผลแพ้ชนะ (นับแต้ม ยอมแพ้ หรือหมดเวลา) เกมที่ปิดกลางคันจะนับแค่ในช่อง "เกม"</p></section>
${matchSection(s, ago)}
<section><h2>14 วันล่าสุด</h2>${days}</section>
</main><script>setInterval(() => { if (!document.hidden) location.reload(); }, 60000);</script></body></html>`;
}

// Player accounts, chat, leaderboard, online rooms and live games (worker/hub.js), kept apart from Stats so they never
// touch its tables. Rows are written on sign-up, login, saves, chat messages and online moves; reads are by primary key.
// Live positions of games against the AI ("lv…" keys) stay in memory only: they change every move and are not worth a row.
const CODE = "2026-12-22a"; // bumped with server changes; /api/online reports it for the Worker and for the Accounts object
export class Accounts extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql, mem = new Map();
    sql.exec("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)");
    this.handle = makeHub({
      get: async k => { if (k.startsWith("lv")) return mem.has(k) ? mem.get(k) : null; const r = sql.exec("SELECT v FROM kv WHERE k = ?", k).toArray()[0]; return r ? JSON.parse(r.v) : null; },
      put: async (k, v) => { if (k.startsWith("lv")) { mem.set(k, v); if (mem.size > 400) mem.delete(mem.keys().next().value); return; } sql.exec("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", k, JSON.stringify(v)); },
      del: async k => { if (k.startsWith("lv")) { mem.delete(k); return; } sql.exec("DELETE FROM kv WHERE k = ?", k); }
    });
    this.store = { get: async k => k.startsWith("lv") ? (mem.has(k) ? mem.get(k) : null) : (r => r ? JSON.parse(r.v) : null)(sql.exec("SELECT v FROM kv WHERE k = ?", k).toArray()[0]) };
    // wrong passwords per address over 10 minutes, in memory only: guessing across many names gets slowed down too
    this.bad = new Map();
  }
  async call(op, body, ip) {
    const now = Date.now(), b = this.bad.get(ip);
    if (b && now - b.at < 10 * 60e3 && b.n >= 30) return { status: 429, body: { error: "ลองผิดหลายครั้งเกินไป รอสักครู่แล้วลองใหม่" } };
    const r = await this.handle(op, body);
    if (r.status === 401 && (op === "login" || op === "recover")) {
      const v = b && now - b.at < 10 * 60e3 ? b : { at: now, n: 0 }; v.n++; this.bad.set(ip, v);
      if (this.bad.size > 5000) this.bad.clear();
    }
    if (r.changed && r.changed.length) await this.push(r.changed);
    if (op.startsWith("tour") || (r.changed && r.changed.includes("tour"))) await this.plan();
    return { status: r.status, body: r.body };
  }
  // the weekly tournament (worker/tourney.js) has no timer of its own: an alarm wakes this object at Sunday 19:00 and
  // then every minute while games are on, to start the draw and end games whose clock ran out
  async plan() {
    const t = await this.handle.wake();
    if (t == null) return;
    const cur = await this.ctx.storage.getAlarm();
    if (cur == null || cur > t) await this.ctx.storage.setAlarm(Math.max(Date.now() + 1000, t)); // an earlier alarm just ticks and plans again
  }
  async alarm() {
    const r = await this.handle("tourTick", {});
    if (r.changed && r.changed.length) await this.push(r.changed);
    await this.plan();
  }
  // One WebSocket per open page (hibernation API: an idle socket costs nothing, messages sent out are free, messages in
  // are billed 20 to 1). The page subscribes to store keys ({sub: [keys]}, kept on the socket so it survives hibernation)
  // and gets {k, v} whenever one changes; it sends operations as {re, op, body} and gets {re, status, body} back.
  async fetch(req) {
    if (req.headers.get("Upgrade") !== "websocket") return new Response("websocket only", { status: 426 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ subs: [], ip: req.headers.get("cf-connecting-ip") || "" });
    await this.push(["online"]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  async webSocketMessage(ws, data) {
    let m = null; try { m = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data)); } catch (e) {}
    if (!m || typeof m !== "object") return;
    const att = ws.deserializeAttachment() || { subs: [] };
    if (Array.isArray(m.sub)) {
      att.subs = m.sub.filter(k => typeof k === "string" && /^(chat|rooms|lvidx|online|here|tour|inv:[^\s]{1,32}|room:[A-Z0-9]{6}|rc:[A-Z0-9]{6}|lv:[a-z0-9]{6,32})$/.test(k)).slice(0, 10);
      ws.serializeAttachment(att);
      for (const k of att.subs) ws.send(JSON.stringify({ k, v: await this.value(k), now: Date.now() }));
      return;
    }
    if (typeof m.op === "string") {
      if (["login", "signup", "recover"].includes(m.op)) return ws.send(JSON.stringify({ re: m.re, status: 400, body: { error: "use https" } }));
      const r = await this.call(m.op, m.body, att.ip || "");
      ws.send(JSON.stringify({ re: m.re, status: r.status, body: r.body, now: Date.now() }));
    }
  }
  // every open page keeps one socket (it subscribes to "here"), so the number of sockets is the number of people online;
  // the chat screen subscribes to "online" and gets the new count whenever someone arrives or leaves
  async webSocketClose(ws, code) { try { ws.close(code, "bye"); } catch (e) {} this.leaving = ws; await this.push(["online"]); this.leaving = null; }
  async webSocketError(ws) { this.leaving = ws; await this.push(["online"]); this.leaving = null; }
  // GET /api/online: the count without a socket, and which server code this object is running (to check a deploy)
  info() { return { n: this.ctx.getWebSockets().filter(w => w.readyState === 1).length, code: CODE }; }
  async value(k) {
    if (k === "here") return null;
    if (k === "online") return { n: this.ctx.getWebSockets().filter(w => w !== this.leaving && w.readyState === 1).length };
    return k === "chat" ? (((await this.store.get("chat")) || { m: [] }).m) : await this.store.get(k);
  }
  async push(keys) {
    const socks = this.ctx.getWebSockets(), cache = new Map();
    for (const w of socks) {
      let att = null; try { att = w.deserializeAttachment(); } catch (e) {}
      for (const k of keys) {
        if (!att || !att.subs || !att.subs.includes(k)) continue;
        if (!cache.has(k)) cache.set(k, JSON.stringify({ k, v: await this.value(k), now: Date.now() }));
        try { w.send(cache.get(k)); } catch (e) {}
      }
    }
  }
}

export default {
  // an error shows its message instead of Cloudflare's bare "Error 1101", so a failure can be read off the page
  async fetch(req, env) {
    try { return await handle(req, env); }
    catch (e) {
      console.error(e);
      return new Response("stats error: " + (e && e.message || e), { status: 500, headers: { ...CORS, "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
    }
  }
};

async function handle(req, env) {
  const url = new URL(req.url);
  const stub = () => env.STATS.get(env.STATS.idFromName("global"));
  if (url.pathname === "/api/event") {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (req.method !== "POST") return new Response("method", { status: 405, headers: CORS });
    let body = null;
    try { body = JSON.parse(await req.text()); } catch (e) {}
    const e = clean(body);
    if (!e) return new Response("bad event", { status: 400, headers: CORS });
    await stub().record(e);
    return new Response(null, { status: 204, headers: CORS });
  }
  if (url.pathname === "/api/ask") {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (req.method !== "POST") return new Response("method", { status: 405, headers: CORS });
    const text = await req.text();
    let body = null;
    if (text.length <= 20000) try { body = JSON.parse(text); } catch (e) {}
    // the address is only kept as a hash that changes every day
    const take = async () => {
      const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(new Date().toISOString().slice(0, 10) + "|" + (req.headers.get("cf-connecting-ip") || "")));
      return stub().takeAsk([...new Uint8Array(h).slice(0, 8)].map(x => x.toString(16).padStart(2, "0")).join(""));
    };
    const r = await ask(body, env.AI, take);
    return Response.json(r.body, { status: r.status, headers: { ...CORS, "cache-control": "no-store" } });
  }
  if (url.pathname === "/api/online") {
    let r; try { r = await env.ACCOUNTS.get(env.ACCOUNTS.idFromName("accounts")).info(); } catch (e) { r = { error: String(e && e.message || e) }; }
    return Response.json({ worker: CODE, ...r }, { headers: { ...CORS, "cache-control": "no-store" } });
  }
  if (url.pathname === "/api/ws") return env.ACCOUNTS.get(env.ACCOUNTS.idFromName("accounts")).fetch(req);
  if (url.pathname.startsWith("/api/acct/")) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (req.method !== "POST") return new Response("method", { status: 405, headers: CORS });
    const text = await req.text();
    if (text.length > 2e6) return Response.json({ error: "ข้อมูลใหญ่เกินไป" }, { status: 413, headers: CORS });
    let body = null;
    try { body = JSON.parse(text); } catch (e) {}
    const acct = env.ACCOUNTS.get(env.ACCOUNTS.idFromName("accounts"));
    const r = await acct.call(url.pathname.slice(10), body, req.headers.get("cf-connecting-ip") || "");
    return Response.json(r.body, { status: r.status, headers: { ...CORS, "cache-control": "no-store" } });
  }
  const html = body => new Response(body, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  if (url.pathname === "/api/chars") {
    // finished games per character for the character cards: cached at the edge for 5 minutes, so page loads rarely reach the Durable Object
    const key = new Request(url.origin + "/api/chars"), hit = await caches.default.match(key);
    if (hit) return hit;
    const res = Response.json(await stub().charTally(), { headers: { ...CORS, "cache-control": "public, max-age=300" } });
    await caches.default.put(key, res.clone());
    return res;
  }
  if (url.pathname === "/api/stats") return Response.json(await stub().summary(), { headers: CORS });
  if (url.pathname === "/stats" || url.pathname === "/stats/") return html(page({ ...(await stub().summary()), now: Date.now() }));
  if (url.pathname === "/api/game") {
    const g = id(url.searchParams.get("g") || ""), st = g && await stub().game(g);
    return st ? Response.json(st, { headers: { ...CORS, "cache-control": "no-store" } }) : new Response("not found", { status: 404, headers: CORS });
  }
  if (url.pathname === "/watch") return html(WATCH);
  if (url.pathname === "/api/cancel") return Response.json({ n: 0 }, { headers: CORS });
  return env.ASSETS.fetch(req);
}


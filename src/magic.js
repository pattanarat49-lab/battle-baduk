// Doom Jr. magic mode (draft page magic.html, owner 2026-12-05): a 1-dan opponent who may cast one of three spells
// before his move each turn: (1) move one of his own stones to any empty point, (2) flip the colour of any stone,
// (3) put a green rune on one of his own stones, after which it can never be captured (or flipped). Every spell shows a
// green magic effect on the board where it was cast. The player may use the same spells (checkbox on the setup card).
// The game keeps its own position (MB below, rune rules); the KataGo network only reads positions as move lists, so
// each position is rebuilt as a list of placements with passes in between (toSeq).
(() => {
  "use strict";
  const E = GoEngine(null), F = GoFeatures(E);
  const { Board, PASS, EMPTY, BLACK, WHITE } = E;
  const KOMI = 6.5, MODEL = "b10";
  const MAIN_MS = 30 * 60e3, BYO_MS = 30e3, BYO_N = 3;           // owner's rule: 30 min + byoyomi 30 s x 3 in every mode
  const CD = { 1: 6, 2: 10, 3: 8 };                               // turns before a spell can be cast again
  const SP_NAME = { 1: "ย้ายหมาก", 2: "เปลี่ยนสี", 3: "อักษรรูน" };
  const DOOM_GAP = 3;                                             // Doom Jr. casts at most once in this many of his turns
  const DOOM_FROM = 14;                                           // and not before this move number (nothing to work on yet)
  const $ = id => document.getElementById(id);
  const RUNES = "ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃᛇᛈᛉᛊᛏᛒᛖᛗᛚᛜᛞᛟ";

  // ---------- position with rune rules ----------
  class MB {
    constructor(n) { this.n = n; this.c = new Uint8Array(n * n); this.rune = new Uint8Array(n * n); this.caps = [0, 0, 0]; this.ko = -1; this.toPlay = BLACK; this.passes = 0; this.last = -1; this.moveNo = 0; }
    clone() { const m = new MB(this.n); m.c.set(this.c); m.rune.set(this.rune); m.caps = this.caps.slice(); m.ko = this.ko; m.toPlay = this.toPlay; m.passes = this.passes; m.last = this.last; m.moveNo = this.moveNo; return m; }
    nb(i) { const n = this.n, x = i % n, y = (i / n) | 0, o = []; if (x > 0) o.push(i - 1); if (x < n - 1) o.push(i + 1); if (y > 0) o.push(i - n); if (y < n - 1) o.push(i + n); return o; }
    group(i) {
      const col = this.c[i], st = [i], seen = new Set([i]), libs = new Set();
      for (let k = 0; k < st.length; k++) for (const q of this.nb(st[k])) {
        if (this.c[q] === EMPTY) libs.add(q); else if (this.c[q] === col && !seen.has(q)) { seen.add(q); st.push(q); }
      }
      return { stones: st, libs };
    }
    // groups of colour col next to the points in `near` with no liberty lose their stones, except rune stones
    capture(col, near, by) {
      const removed = [], done = new Set();
      for (const p of near) for (const q of this.nb(p).concat([p])) {
        if (this.c[q] !== col || done.has(q)) continue;
        const g = this.group(q); g.stones.forEach(s => done.add(s));
        if (g.libs.size) continue;
        for (const s of g.stones) if (!this.rune[s]) { this.c[s] = EMPTY; removed.push(s); }
      }
      this.caps[by] += removed.length;
      return removed;
    }
    legal(i, col) { if (i === PASS) return true; if (this.c[i] !== EMPTY || i === this.ko) return false; const t = this.clone(); return t.play(i, col, true) !== null; }
    // returns the captured points, or null when illegal (suicide or ko)
    play(i, col, test) {
      if (i === PASS) { this.passes++; this.toPlay = 3 - col; this.last = -1; this.ko = -1; this.moveNo++; return []; }
      if (this.c[i] !== EMPTY || i === this.ko) return null;
      this.c[i] = col;
      const removed = this.capture(3 - col, [i], col);
      const g = this.group(i);
      if (!g.libs.size && !removed.length) { this.c[i] = EMPTY; return null; }
      this.ko = removed.length === 1 && g.stones.length === 1 && g.libs.size === 1 ? removed[0] : -1;
      this.toPlay = 3 - col; this.passes = 0; this.last = i; this.moveNo++;
      return removed;
    }
    // ---- spells (cast before the move; the side to move stays the same) ----
    spellMove(from, to, col) {
      if (this.c[from] !== col || this.c[to] !== EMPTY) return null;
      const r = this.rune[from];
      this.c[from] = EMPTY; this.rune[from] = 0; this.c[to] = col; this.rune[to] = r;
      const removed = this.capture(3 - col, [to], col);
      if (!this.group(to).libs.size && !removed.length && !r) { this.c[to] = EMPTY; this.rune[to] = 0; this.c[from] = col; this.rune[from] = r; return null; }
      this.ko = -1;
      return removed;
    }
    spellFlip(i, caster) {
      if (this.c[i] === EMPTY || this.rune[i]) return null;
      const nc = 3 - this.c[i], old = this.c[i];
      this.c[i] = nc;
      const removed = this.capture(old, [i], nc);
      if (!this.group(i).libs.size && !removed.length) { this.c[i] = old; return null; }
      this.ko = -1;
      return removed;
    }
    spellRune(i, col) { if (this.c[i] !== col || this.rune[i]) return null; this.rune[i] = 1; return []; }
  }

  // ---------- the position as a move list for the network ----------
  // stones go down one at a time (passes keep the colours alternating) in an order where no placement captures or is
  // suicide; the opponent's last stone goes last so the network sees it as the last move
  function toSeq(mb, toPlay) {
    const n = mb.n, eb = new Board(n), pt = i => eb.pt(i % n, (i / n) | 0);
    const left = { [BLACK]: [], [WHITE]: [] };
    for (let i = 0; i < n * n; i++) if (mb.c[i]) left[mb.c[i]].push(i);
    if (mb.last >= 0 && mb.c[mb.last]) { const L = left[mb.c[mb.last]]; L.splice(L.indexOf(mb.last), 1); L.push(mb.last); }
    const build = first => {
      const b = new Board(n), seq = [], rem = { [BLACK]: left[BLACK].slice(), [WHITE]: left[WHITE].slice() };
      if (first === WHITE) { b.play(PASS); seq.push(PASS); }
      let idle = 0;
      while ((rem[BLACK].length || rem[WHITE].length) && idle < 3) {
        const c = b.toPlay, L = rem[c];
        let k = -1;
        for (let j = 0; j < L.length; j++) { const p = pt(L[j]); if (b.isLegal(p, c) && !b.captures(p, c)) { k = j; break; } }
        if (k >= 0) { b.play(pt(L[k])); seq.push(pt(L[k])); L.splice(k, 1); idle = 0; } else { b.play(PASS); seq.push(PASS); idle++; }
      }
      return { b, seq };
    };
    let r = build(BLACK);
    if (r.b.toPlay !== toPlay) { const r2 = build(WHITE); if (r2.b.toPlay === toPlay) r = r2; }
    if (r.b.toPlay !== toPlay) { r.b.play(PASS); r.seq.push(PASS); }
    return r;
  }
  const toIdx = (b, p) => { const [x, y] = b.xy(p); return y * b.n + x; };

  // ---------- network ----------
  let AI = null, ready = false;
  async function initEngine() {
    try {
      let backend = "cpu";
      try { if (await tf.setBackend("webgl")) backend = "webgl"; } catch (e) {}
      if (backend !== "webgl") await tf.setBackend("cpu");
      await tf.ready();
      const [meta, buf] = await Promise.all([fetch(MODEL + ".json").then(r => r.json()), fetch(MODEL + ".bin").then(r => r.arrayBuffer())]);
      const build = () => { AI = GoNNAI(E, F, GoTFNet(tf).build(meta, buf)); };
      build();
      const sane = async () => {
        let ev; try { ev = (await AI.evalMany(19, [[new Board(19).pt(3, 3)]], KOMI))[0]; } catch (e) { return false; }
        let bi = 0; for (let i = 1; i < 361; i++) if (ev.policy[i] > ev.policy[bi]) bi = i;
        return [72, 300, 288].includes(bi);
      };
      if (!(await sane())) {
        let ok = false;
        try { if (tf.wasm) { tf.wasm.setWasmPaths(new URL("./", location.href).href); if (await tf.setBackend("wasm")) { await tf.ready(); build(); ok = await sane(); backend = "wasm"; } } } catch (e) {}
        if (!ok) { await tf.setBackend("cpu"); await tf.ready(); build(); backend = "cpu"; }
      }
      ready = true;
      $("engine").textContent = `สมอง AI พร้อม (${backend === "webgl" ? "การ์ดจอ" : backend === "wasm" ? "WebAssembly" : "CPU"})`;
      $("start").disabled = false;
    } catch (e) { console.error(e); $("engine").textContent = "โหลดสมอง AI ไม่สำเร็จ: " + e.message; }
  }

  // ---------- game state ----------
  let n = 19, mb = null, human = BLACK, ai = WHITE, meMagic = true, over = null, busy = false, gen = 0;
  let cd = null, doomLast = -99, spellUsed = false, sel = null, pick = null, hover = -1, preview = -1, winB = 0.5;
  let clocks = null, tickAt = 0, scoreMarks = null;
  const settings = { size: 19, color: BLACK };

  function freshClock() { return { main: MAIN_MS, per: BYO_N, byo: BYO_MS }; }
  function newGame() {
    gen++; n = settings.size; mb = new MB(n);
    human = settings.color || (Math.random() < 0.5 ? BLACK : WHITE); ai = 3 - human;
    meMagic = $("meMagic").checked;
    cd = { [BLACK]: { 1: 0, 2: 0, 3: 0 }, [WHITE]: { 1: 0, 2: 0, 3: 0 } };
    doomLast = -99; spellUsed = false; sel = null; pick = null; over = null; busy = false; fx.length = 0; scoreMarks = null; winB = 0.5;
    clocks = { [BLACK]: freshClock(), [WHITE]: freshClock() }; tickAt = performance.now();
    $("log").innerHTML = ""; $("result").style.display = "none";
    $("mySpells").style.display = meMagic ? "" : "none";
    $("dotAI").style.background = ai === BLACK ? "#111" : "#f4f4f4"; $("dotMe").style.background = human === BLACK ? "#111" : "#f4f4f4";
    document.body.classList.add("playing"); scrollTo(0, 0);
    resize(); say(pickLine("hello")); render();
    if (mb.toPlay === ai) aiTurn();
  }

  // ---------- talk ----------
  const LINES = {
    hello: ["กระดานนี้… จะเป็นของข้า|มาเถอะ ข้าจะให้เจ้าเห็นเวทมนต์ที่แท้จริง|หมากล้อมธรรมดามันน่าเบื่อ มาเล่นแบบของข้า"],
    s1: ["หมากของข้าเดินได้ทุกที่ที่ข้าต้องการ|หายตัว… แล้วปรากฏตรงนี้|ตำแหน่งนี้ดีกว่า ย้ายซะ"],
    s2: ["หมากเม็ดนี้… ตอนนี้เป็นของข้าแล้ว|สีของเจ้า? ไม่มีอีกต่อไป|เปลี่ยนข้างซะ!"],
    s3: ["รูนสีเขียวจะปกป้องเจ้า|เม็ดนี้ไม่มีวันตาย|อักษรโบราณ จงผนึก!"],
    meS: ["หึ… เจ้าก็ใช้เวทเป็นเหมือนกันรึ|เวทของเจ้ายังอ่อนนัก|น่าสนใจ… แต่ยังไม่พอ"],
    caught: ["เจ้ากล้ากินหมากของข้า?|แค่นั้นเองหรือ"],
    capture: ["หายไปซะ|ไร้ค่า"],
    ahead: ["เวทมนต์ชนะทุกสิ่ง"], behind: ["ยัง… ข้ายังไม่ได้ใช้พลังทั้งหมด"],
    win: ["เวทมนต์ของข้าไร้เทียมทาน|กลับไปฝึกมาใหม่เถอะ"], lose: ["เป็นไปไม่ได้… เจ้าชนะเวทมนต์ของข้า?|ครั้งหน้า ข้าจะไม่ออมมืออีก"],
    pass: ["ข้าผ่าน ไม่มีอะไรเหลือให้ทำแล้ว"]
  };
  const pickLine = k => { const a = LINES[k][0].split("|"); return a[(Math.random() * a.length) | 0]; };
  const say = t => { $("sayT").textContent = t; };
  const log = (t, g) => { const d = document.createElement("div"); d.textContent = t; if (g) d.className = "g"; $("log").prepend(d); };
  const coord = i => { const x = i % n, y = (i / n) | 0; return "ABCDEFGHJKLMNOPQRST"[x] + (n - y); };

  // ---------- effects ----------
  const fx = [];
  function addFx(f) { f.t0 = performance.now(); fx.push(f); kick(); }
  let raf = 0;
  function kick() { if (!raf) raf = requestAnimationFrame(frame); }
  function frame() { raf = 0; render(); if (fx.length || hasRunes()) raf = requestAnimationFrame(frame); }
  const hasRunes = () => mb && mb.rune.some(v => v);
  let zap = null;
  function magicSound() {
    try {
      zap = zap || new (window.AudioContext || window.webkitAudioContext)();
      const t = zap.currentTime, o = zap.createOscillator(), g = zap.createGain(), o2 = zap.createOscillator();
      o.type = "sawtooth"; o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(880, t + 0.5);
      o2.type = "sine"; o2.frequency.setValueAtTime(660, t); o2.frequency.exponentialRampToValueAtTime(1320, t + 0.6);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
      o.connect(g); o2.connect(g); g.connect(zap.destination); o.start(t); o2.start(t); o.stop(t + 0.9); o2.stop(t + 0.9);
    } catch (e) {}
  }

  // ---------- spells ----------
  // returns true when cast; animates and logs
  function cast(spell, col, a, b) {
    let removed;
    if (spell === 1) removed = mb.spellMove(a, b, col);
    else if (spell === 2) removed = mb.spellFlip(a, col);
    else removed = mb.spellRune(a, col);
    if (removed === null) return false;
    cd[col][spell] = CD[spell];
    const who = col === ai ? "Doom Jr." : "คุณ";
    if (spell === 1) { addFx({ kind: "beam", a, b }); addFx({ kind: "circle", p: b, big: true }); log(`✦ ${who} ใช้เวทย้ายหมาก ${coord(a)} → ${coord(b)}${removed.length ? ` กิน ${removed.length} เม็ด` : ""}`, 1); }
    if (spell === 2) { addFx({ kind: "circle", p: a, big: true }); addFx({ kind: "flip", p: a }); log(`✦ ${who} ใช้เวทเปลี่ยนสีหมาก ${coord(a)}${removed.length ? ` กิน ${removed.length} เม็ด` : ""}`, 1); }
    if (spell === 3) { addFx({ kind: "circle", p: a, big: true }); addFx({ kind: "runeIn", p: a }); log(`✦ ${who} ใช้เวทอักษรรูนที่ ${coord(a)}`, 1); }
    for (const r of removed) addFx({ kind: "burst", p: r });
    magicSound();
    return true;
  }
  function tickCooldowns(col) { for (const s of [1, 2, 3]) if (cd[col][s] > 0) cd[col][s]--; }
  function canCast(col, s) {
    if (cd[col][s] > 0) return false;
    for (let i = 0; i < n * n; i++) {
      if (s === 1 && mb.c[i] === col) return true;
      if (s === 2 && mb.c[i] && !mb.rune[i]) return true;
      if (s === 3 && mb.c[i] === col && !mb.rune[i]) return true;
    }
    return false;
  }

  // ---------- Doom Jr.'s turn ----------
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function evalPos(list) {
    const seqs = list.map(m => toSeq(m, ai).seq);
    const evs = [];
    for (let i = 0; i < seqs.length; i += 16) evs.push(...await AI.evalMany(n, seqs.slice(i, i + 16), KOMI));
    return evs.map(ev => (ev.pla === ai ? ev.win - ev.loss : ev.loss - ev.win));
  }
  // picks a spell worth casting now, or null
  async function doomSpell() {
    if (mb.moveNo < DOOM_FROM || mb.moveNo - doomLast < DOOM_GAP * 2) return null;
    const root = toSeq(mb, ai), ev = await AI.evaluate(n, root.seq, KOMI);
    const v0 = ev.win - ev.loss, own = i => { const v = ev.own[((i / n) | 0) * 19 + (i % n)]; return ev.pla === ai ? v : -v; };
    const cands = [];
    // 2: flip an opponent stone, best near Doom's stones in contested areas
    if (cd[ai][2] === 0) {
      const opts = [];
      for (let i = 0; i < n * n; i++) {
        if (mb.c[i] !== human || mb.rune[i]) continue;
        let near = 0; for (const q of mb.nb(i)) if (mb.c[q] === ai) near++;
        opts.push({ i, k: near * 2 + (1 - Math.abs(own(i))) + Math.random() * 0.3 });
      }
      opts.sort((a, b) => b.k - a.k);
      for (const o of opts.slice(0, 24)) { const m = mb.clone(); if (m.spellFlip(o.i, ai) !== null) cands.push({ s: 2, a: o.i, m }); }
    }
    // 1: move a dead or useless own stone onto one of the network's favourite points
    if (cd[ai][1] === 0) {
      const src = [];
      for (let i = 0; i < n * n; i++) if (mb.c[i] === ai) src.push({ i, k: own(i) });
      src.sort((a, b) => a.k - b.k);
      const dst = [];
      for (let i = 0; i < n * n; i++) if (mb.c[i] === EMPTY) dst.push({ i, k: ev.policy[((i / n) | 0) * 19 + (i % n)] });
      dst.sort((a, b) => b.k - a.k);
      for (const s of src.slice(0, 4)) for (const d of dst.slice(0, 6)) { const m = mb.clone(); if (m.spellMove(s.i, d.i, ai) !== null) cands.push({ s: 1, a: s.i, b: d.i, m }); }
    }
    let best = null;
    if (cands.length) {
      const vals = await evalPos(cands.map(c => c.m));
      // what the opponent could do after it: the value at Doom's move is what counts, so it stays from Doom's view
      cands.forEach((c, k) => { c.gain = vals[k] - v0; if (!best || c.gain > best.gain) best = c; });
    }
    // 3: a rune on a big group of Doom's that is about to be captured (the network can't see runes, so a rule decides)
    if (cd[ai][3] === 0) {
      let bestG = null;
      const seen = new Set();
      for (let i = 0; i < n * n; i++) {
        if (mb.c[i] !== ai || seen.has(i)) continue;
        const g = mb.group(i); g.stones.forEach(s => seen.add(s));
        if (g.stones.some(s => mb.rune[s]) || g.stones.length < 3 || g.libs.size > 2) continue;
        const sc = g.stones.length * (g.libs.size === 1 ? 2 : 1);
        if (!bestG || sc > bestG.sc) bestG = { g, sc };
      }
      if (bestG) {
        // the stone with the most neighbours holds the shape together
        let st = bestG.g.stones[0], k = -1;
        for (const s of bestG.g.stones) { const c = mb.nb(s).filter(q => mb.c[q] === ai).length; if (c > k) { k = c; st = s; } }
        const gain = 0.05 * Math.min(bestG.sc, 12);
        if (!best || gain > best.gain) best = { s: 3, a: st, gain };
      }
    }
    return best && best.gain > 0.12 ? best : null;
  }
  async function aiTurn() {
    if (over || busy) return;
    busy = true; const my = gen;
    renderSide();
    try {
      await sleep(250);
      const sp = await doomSpell();
      if (my !== gen) return;
      if (sp) {
        say(pickLine("s" + sp.s));
        await sleep(500);
        if (my !== gen) return;
        cast(sp.s, ai, sp.a, sp.b);
        doomLast = mb.moveNo;
        renderSide();
        await sleep(1500);
        if (my !== gen) return;
      }
      const { seq, b } = toSeq(mb, ai);
      const s = await AI.think(n, seq, KOMI, { visits: 1, temperature: 0.45, local: 3, keepTerritory: true });
      if (my !== gen) return;
      const ev = await AI.evaluate(n, seq, KOMI);
      const wAI = ev.pla === ai ? ev.win / (ev.win + ev.loss) : ev.loss / (ev.win + ev.loss);
      winB = ai === BLACK ? wAI : 1 - wAI;
      let mv = s.move === PASS ? PASS : toIdx(b, s.move);
      if (mv !== PASS && !mb.legal(mv, ai)) {
        // the rune rules can make the network's move illegal here: the next best legal one
        const order = [];
        for (let i = 0; i < n * n; i++) order.push({ i, p: ev.policy[((i / n) | 0) * 19 + (i % n)] });
        order.sort((a, c) => c.p - a.p);
        mv = PASS; for (const o of order.slice(0, 30)) if (mb.legal(o.i, ai)) { mv = o.i; break; }
      }
      if (mb.moveNo > n * n * 0.6 && wAI < 0.03) { busy = false; finish(human, "Doom Jr. ยอมแพ้"); say(pickLine("lose")); return; }
      busy = false;
      doMove(mv, ai);
    } catch (e) { console.error(e); busy = false; say("(เกิดข้อผิดพลาด: " + e.message + ")"); }
  }

  function doMove(i, col) {
    const capsBefore = mb.caps[col];
    const r = mb.play(i, col);
    if (r === null) return false;
    tickCooldowns(col); spellUsed = false; sel = null; pick = null; preview = -1;
    clockMoved(col);
    if (i === PASS) { log(`${col === ai ? "Doom Jr." : "คุณ"} ผ่าน`); if (col === ai) say(pickLine("pass")); }
    else {
      clack();
      const took = mb.caps[col] - capsBefore;
      if (took) { r.forEach(p => addFx({ kind: "burst", p, plain: true })); if (col === ai) say(pickLine("capture")); else say(pickLine("caught")); }
    }
    if (mb.passes >= 2) { startScoring(); return true; }
    render();
    if (mb.toPlay === ai) aiTurn();
    return true;
  }

  // ---------- end of game ----------
  async function startScoring() {
    busy = true; render();
    const my = gen;
    const { b, seq } = toSeq(mb, mb.toPlay);
    b.caps[BLACK] = mb.caps[BLACK]; b.caps[WHITE] = mb.caps[WHITE];
    let dead = new Set();
    try { dead = await AI.findDead(b, seq, KOMI); } catch (e) { console.error(e); }
    if (my !== gen) return;
    for (const p of [...dead]) if (mb.rune[toIdx(b, p)]) dead.delete(p); // a rune stone never dies
    const r = E.countScore(b, dead, "japanese", KOMI, dead.own);
    scoreMarks = { dead: new Set([...dead].map(p => toIdx(b, p))), terr: new Map([...r.terr].map(([p, o]) => [toIdx(b, p), o])) };
    const lead = r.b - (r.w + KOMI);
    const line = `ดำ พื้นที่ ${r.terrB} + เชลย ${r.capB} = ${r.b} · ขาว พื้นที่ ${r.terrW} + เชลย ${r.capW} + โคมิ ${KOMI} = ${r.w + KOMI}`;
    busy = false;
    finish(lead > 0 ? BLACK : WHITE, `${lead > 0 ? "ดำ" : "ขาว"}ชนะ ${Math.abs(lead)} แต้ม`, line);
  }
  function finish(winner, why, line) {
    over = { winner }; busy = false;
    $("resT").textContent = winner === human ? "VICTORY" : "DEFEAT";
    $("resL").textContent = why; $("resN").textContent = line || "";
    $("result").style.display = "block";
    say(pickLine(winner === ai ? "win" : "lose"));
    render();
  }

  // ---------- clocks ----------
  function clockMoved(col) { const c = clocks[col]; if (c.main <= 0) c.byo = BYO_MS; }
  function tick() {
    const t = performance.now(), dt = t - tickAt; tickAt = t;
    if (mb && !over && !busy_scoring()) {
      const c = clocks[mb.toPlay];
      if (c.main > 0) c.main -= dt; else { c.byo -= dt; if (c.byo <= 0) { c.per--; c.byo = BYO_MS; if (c.per <= 0) { finish(3 - mb.toPlay, `${mb.toPlay === human ? "คุณ" : "Doom Jr."}หมดเวลา`); } } }
      renderClocks();
    }
  }
  const busy_scoring = () => false;
  const fmt = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${(s / 60) | 0}:${String(s % 60).padStart(2, "0")}`; };
  function renderClocks() {
    for (const [col, id] of [[ai, "clkAI"], [human, "clkMe"]]) {
      const c = clocks[col], el = $(id);
      if (c.main > 0) { el.textContent = fmt(c.main); el.classList.remove("byo"); } else { el.textContent = `${Math.ceil(c.byo / 1000)} (${c.per})`; el.classList.add("byo"); }
    }
  }

  // ---------- drawing ----------
  const cv = $("cv"), g = cv.getContext("2d");
  let S = 600, cell = 30, pad = 30;
  function resize() {
    const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    S = Math.max(200, r.width); cv.width = S * dpr; cv.height = S * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    pad = S / (n + 1); cell = (S - 2 * pad) / (n - 1);
    render();
  }
  const P = i => [pad + (i % n) * cell, pad + ((i / n) | 0) * cell];
  function stone(x, y, col, a) {
    g.save(); g.globalAlpha = a == null ? 1 : a;
    const r = cell * 0.47, gr = g.createRadialGradient(x - r * 0.35, y - r * 0.35, r * 0.1, x, y, r);
    if (col === BLACK) { gr.addColorStop(0, "#555"); gr.addColorStop(1, "#0a0a0a"); } else { gr.addColorStop(0, "#fff"); gr.addColorStop(1, "#cfcfcf"); }
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
    g.restore();
  }
  function drawBoard(t) {
    g.fillStyle = "#c79a55"; g.fillRect(0, 0, S, S);
    const wood = g.createLinearGradient(0, 0, S, S); wood.addColorStop(0, "#d6aa62"); wood.addColorStop(1, "#b9883f");
    g.fillStyle = wood; g.fillRect(0, 0, S, S);
    g.strokeStyle = "#3b2a12"; g.lineWidth = 1;
    for (let k = 0; k < n; k++) {
      g.beginPath(); g.moveTo(pad, pad + k * cell); g.lineTo(pad + (n - 1) * cell, pad + k * cell); g.stroke();
      g.beginPath(); g.moveTo(pad + k * cell, pad); g.lineTo(pad + k * cell, pad + (n - 1) * cell); g.stroke();
    }
    const hs = n === 19 ? [3, 9, 15] : n === 13 ? [3, 6, 9] : [2, 4, 6];
    g.fillStyle = "#3b2a12";
    for (const a of hs) for (const b of hs) { if (n === 9 && (a === 4) !== (b === 4)) continue; g.beginPath(); g.arc(pad + a * cell, pad + b * cell, Math.max(2, cell * 0.1), 0, 7); g.fill(); }
    g.font = `${Math.max(9, cell * 0.36)}px sans-serif`; g.fillStyle = "#4a3415"; g.textAlign = "center"; g.textBaseline = "middle";
    for (let k = 0; k < n; k++) { g.fillText("ABCDEFGHJKLMNOPQRST"[k], pad + k * cell, pad * 0.4); g.fillText(String(n - k), pad * 0.4, pad + k * cell); }
  }
  function drawRune(x, y, t, idx) {
    const r = cell * 0.47, pulse = 0.6 + 0.4 * Math.sin(t / 300 + idx);
    g.save();
    g.shadowColor = "#39ff7a"; g.shadowBlur = 10 + 10 * pulse;
    g.strokeStyle = `rgba(57,255,122,${0.6 + 0.4 * pulse})`; g.lineWidth = Math.max(1.5, cell * 0.07);
    g.beginPath(); g.arc(x, y, r * 1.02, 0, 7); g.stroke();
    g.fillStyle = `rgba(120,255,150,${0.75 + 0.25 * pulse})`;
    g.font = `bold ${cell * 0.55}px serif`; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(RUNES[idx % RUNES.length], x, y + 1);
    g.restore();
  }
  function drawFx(t) {
    for (let k = fx.length - 1; k >= 0; k--) {
      const f = fx[k], age = t - f.t0, life = f.kind === "beam" ? 1100 : f.kind === "burst" ? 700 : 1700;
      if (age > life) { fx.splice(k, 1); continue; }
      const u = age / life;
      g.save(); g.globalCompositeOperation = "lighter";
      if (f.kind === "circle") {
        const [x, y] = P(f.p), R = cell * (f.big ? 2.2 : 1.4) * Math.min(1, u * 3), a = u < 0.75 ? 1 : (1 - u) * 4;
        g.translate(x, y);
        // glow
        const gl = g.createRadialGradient(0, 0, 0, 0, 0, R * 1.4); gl.addColorStop(0, `rgba(80,255,130,${0.55 * a})`); gl.addColorStop(1, "rgba(0,255,80,0)");
        g.fillStyle = gl; g.beginPath(); g.arc(0, 0, R * 1.4, 0, 7); g.fill();
        g.shadowColor = "#39ff7a"; g.shadowBlur = 16;
        g.strokeStyle = `rgba(110,255,150,${a})`; g.lineWidth = 2;
        g.rotate(age / 400);
        g.beginPath(); g.arc(0, 0, R, 0, 7); g.stroke();
        g.beginPath(); g.arc(0, 0, R * 0.72, 0, 7); g.stroke();
        // hexagram
        g.beginPath(); for (let j = 0; j <= 6; j++) { const an = j * Math.PI * 2 / 3; const px = Math.cos(an) * R * 0.72, py = Math.sin(an) * R * 0.72; j ? g.lineTo(px, py) : g.moveTo(px, py); } g.stroke();
        g.beginPath(); for (let j = 0; j <= 6; j++) { const an = j * Math.PI * 2 / 3 + Math.PI / 3; const px = Math.cos(an) * R * 0.72, py = Math.sin(an) * R * 0.72; j ? g.lineTo(px, py) : g.moveTo(px, py); } g.stroke();
        g.fillStyle = `rgba(160,255,170,${a})`; g.font = `bold ${Math.max(8, R * 0.2)}px serif`; g.textAlign = "center"; g.textBaseline = "middle";
        for (let j = 0; j < 12; j++) { g.save(); g.rotate(j * Math.PI / 6); g.fillText(RUNES[(j + f.p) % RUNES.length], 0, -R * 0.86); g.restore(); }
        g.rotate(-age / 200);
        // shockwave
        g.strokeStyle = `rgba(57,255,122,${(1 - u)})`; g.lineWidth = 3; g.beginPath(); g.arc(0, 0, cell * 0.5 + u * cell * 3.5, 0, 7); g.stroke();
        // sparks rising
        for (let j = 0; j < 18; j++) {
          const an = j * 2.39996 + f.p, rr = R * (0.2 + ((j * 37) % 10) / 12), up = u * cell * 2.5 * (0.5 + (j % 5) / 5);
          g.fillStyle = `rgba(150,255,140,${a * (0.5 + (j % 3) / 4)})`;
          g.beginPath(); g.arc(Math.cos(an) * rr, Math.sin(an) * rr - up, 1.5 + (j % 3), 0, 7); g.fill();
        }
      } else if (f.kind === "beam") {
        const [x1, y1] = P(f.a), [x2, y2] = P(f.b), a = 1 - u;
        g.shadowColor = "#39ff7a"; g.shadowBlur = 20; g.strokeStyle = `rgba(90,255,140,${a})`; g.lineWidth = cell * 0.25 * a + 1;
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2 - Math.hypot(x2 - x1, y2 - y1) * 0.25;
        g.beginPath(); g.moveTo(x1, y1); g.quadraticCurveTo(mx, my, x2, y2); g.stroke();
        for (let j = 0; j < 10; j++) {
          const s = ((u * 1.6 + j / 10) % 1), px = (1 - s) * (1 - s) * x1 + 2 * (1 - s) * s * mx + s * s * x2, py = (1 - s) * (1 - s) * y1 + 2 * (1 - s) * s * my + s * s * y2;
          g.fillStyle = `rgba(200,255,200,${a})`; g.beginPath(); g.arc(px, py, cell * 0.12, 0, 7); g.fill();
        }
        // ghost of the stone leaving
        const [sx, sy] = P(f.a); g.strokeStyle = `rgba(57,255,122,${a})`; g.lineWidth = 2; g.beginPath(); g.arc(sx, sy, cell * 0.47 * (1 + u), 0, 7); g.stroke();
      } else if (f.kind === "flip") {
        const [x, y] = P(f.p);
        for (let j = 0; j < 3; j++) { const rr = cell * (0.4 + ((u * 2 + j / 3) % 1) * 1.2); g.strokeStyle = `rgba(80,255,130,${1 - u})`; g.lineWidth = 2; g.beginPath(); g.arc(x, y, rr, 0, 7); g.stroke(); }
        // the old colour spinning away
        g.globalCompositeOperation = "source-over";
        if (u < 0.5) { g.translate(x, y); g.scale(Math.cos(u * Math.PI * 2), 1); g.globalAlpha = 1 - u * 2; g.fillStyle = mb.c[f.p] === BLACK ? "#eee" : "#111"; g.beginPath(); g.arc(0, 0, cell * 0.47, 0, 7); g.fill(); }
      } else if (f.kind === "runeIn") {
        const [x, y] = P(f.p), s = 1 + (1 - Math.min(1, u * 2)) * 2.5;
        g.fillStyle = `rgba(120,255,150,${1 - u * 0.5})`; g.shadowColor = "#39ff7a"; g.shadowBlur = 25;
        g.font = `bold ${cell * 0.55 * s}px serif`; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillText(RUNES[f.p % RUNES.length], x, y);
      } else if (f.kind === "burst") {
        const [x, y] = P(f.p);
        for (let j = 0; j < 10; j++) {
          const an = j * Math.PI / 5, rr = u * cell * 1.2;
          g.fillStyle = f.plain ? `rgba(255,240,200,${(1 - u) * 0.8})` : `rgba(90,255,140,${1 - u})`;
          g.beginPath(); g.arc(x + Math.cos(an) * rr, y + Math.sin(an) * rr, cell * 0.08, 0, 7); g.fill();
        }
      }
      g.restore();
    }
  }
  function render() {
    if (!mb) return;
    const t = performance.now();
    drawBoard(t);
    // a green wash over the whole board while a spell is being cast
    const strong = fx.filter(f => f.kind === "circle").map(f => 1 - (t - f.t0) / 1700);
    if (strong.length) { g.fillStyle = `rgba(0,60,20,${0.35 * Math.max(...strong)})`; g.fillRect(0, 0, S, S); }
    for (let i = 0; i < n * n; i++) if (mb.c[i]) {
      const [x, y] = P(i);
      const dead = scoreMarks && scoreMarks.dead.has(i);
      stone(x, y, mb.c[i], dead ? 0.45 : 1);
      if (mb.rune[i]) drawRune(x, y, t, i);
    }
    if (mb.last >= 0 && mb.c[mb.last]) { const [x, y] = P(mb.last); g.strokeStyle = mb.c[mb.last] === BLACK ? "#fff" : "#000"; g.lineWidth = 2; g.beginPath(); g.arc(x, y, cell * 0.22, 0, 7); g.stroke(); }
    if (scoreMarks) for (const [i, o] of scoreMarks.terr) if (o) { const [x, y] = P(i); g.fillStyle = o === BLACK ? "#111" : "#fafafa"; g.fillRect(x - cell * 0.14, y - cell * 0.14, cell * 0.28, cell * 0.28); }
    // selection for the player's spell
    if (sel && sel.from >= 0) { const [x, y] = P(sel.from); g.save(); g.strokeStyle = "#39ff7a"; g.shadowColor = "#39ff7a"; g.shadowBlur = 12; g.lineWidth = 3; g.beginPath(); g.arc(x, y, cell * 0.55, 0, 7); g.stroke(); g.restore(); }
    if (!over && mb.toPlay === human && !busy && hover >= 0) {
      const [x, y] = P(hover);
      if (sel) { g.save(); g.strokeStyle = "rgba(57,255,122,.9)"; g.setLineDash([4, 3]); g.lineWidth = 2; g.beginPath(); g.arc(x, y, cell * 0.5, 0, 7); g.stroke(); g.restore(); }
      else if (mb.c[hover] === EMPTY) stone(x, y, human, 0.45);
    }
    if (preview >= 0 && !sel) { const [x, y] = P(preview); stone(x, y, human, 0.7); }
    drawFx(t);
    renderSide();
  }
  function renderSide() {
    if (!mb) return;
    $("plAI").classList.toggle("turn", !over && mb.toPlay === ai);
    $("plMe").classList.toggle("turn", !over && mb.toPlay === human);
    $("capAI").textContent = mb.caps[ai]; $("capMe").textContent = mb.caps[human];
    const cdTxt = col => [1, 2, 3].map(s => `${SP_NAME[s]} ${cd[col][s] ? `<span>${cd[col][s]}</span>` : "✓"}`).join(" · ");
    $("cdAI").innerHTML = "เวท: " + cdTxt(ai);
    $("cdMe").innerHTML = meMagic ? "เวท: " + cdTxt(human) : "";
    const myTurn = !over && !busy && mb.toPlay === human;
    document.querySelectorAll("#mySpells button").forEach(b => {
      const s = +b.dataset.s;
      b.disabled = !myTurn || spellUsed || !canCast(human, s);
      b.classList.toggle("on", !!sel && sel.s === s);
    });
    $("pass").disabled = $("resign").disabled = !myTurn;
    $("wrB").style.width = Math.round(winB * 100) + "%";
    $("hint").textContent = over ? "" : busy ? "Doom Jr. กำลังคิด…" : mb.toPlay !== human ? "" :
      sel ? (sel.s === 1 ? (sel.from < 0 ? "เลือกหมากของคุณที่จะย้าย" : "เลือกจุดว่างที่จะย้ายไป") : sel.s === 2 ? "เลือกหมากที่จะเปลี่ยนสี" : "เลือกหมากของคุณที่จะติดรูน") + " (แตะปุ่มเวทอีกครั้งเพื่อยกเลิก)" :
      spellUsed ? "ใช้เวทแล้ว ตานี้วางหมากได้เลย" : "ตาคุณ" + (meMagic ? " · จะใช้เวทก่อนวางหมากก็ได้" : "");
  }

  // ---------- input ----------
  const touch = matchMedia("(pointer: coarse)").matches;
  function ptAt(e) {
    const r = cv.getBoundingClientRect(), x = (e.clientX - r.left - pad) / cell, y = (e.clientY - r.top - pad) / cell;
    const ix = Math.round(x), iy = Math.round(y);
    if (ix < 0 || iy < 0 || ix >= n || iy >= n || Math.hypot(x - ix, y - iy) > 0.5) return -1;
    return iy * n + ix;
  }
  cv.addEventListener("mousemove", e => { const p = ptAt(e); if (p !== hover) { hover = p; render(); } });
  cv.addEventListener("mouseleave", () => { hover = -1; render(); });
  cv.addEventListener("click", e => {
    if (!mb || over || busy || mb.toPlay !== human) return;
    const p = ptAt(e); if (p < 0) return;
    if (sel) {
      if (sel.s === 1) {
        if (sel.from < 0) { if (mb.c[p] === human) { sel.from = p; render(); } return; }
        if (mb.c[p] === human) { sel.from = p; render(); return; }
        if (mb.c[p] !== EMPTY) return;
        if (cast(1, human, sel.from, p)) { spellUsed = true; sel = null; say(pickLine("meS")); } else $("hint").textContent = "ย้ายไปจุดนั้นไม่ได้ (หมากจะไม่มีลมหายใจ)";
      } else if (sel.s === 2) {
        if (!mb.c[p]) return;
        if (mb.rune[p]) { $("hint").textContent = "หมากที่ติดรูนเปลี่ยนสีไม่ได้"; return; }
        if (cast(2, human, p)) { spellUsed = true; sel = null; say(pickLine("meS")); } else $("hint").textContent = "เปลี่ยนสีเม็ดนั้นไม่ได้ (จะไม่มีลมหายใจ)";
      } else {
        if (mb.c[p] !== human || mb.rune[p]) return;
        if (cast(3, human, p)) { spellUsed = true; sel = null; say(pickLine("meS")); }
      }
      render(); return;
    }
    if (!mb.legal(p, human)) return;
    if (touch && preview !== p) { preview = p; render(); return; } // touch screens: first tap previews, second tap plays
    doMove(p, human);
  });
  document.querySelectorAll("#mySpells button").forEach(b => b.addEventListener("click", () => {
    const s = +b.dataset.s;
    sel = sel && sel.s === s ? null : { s, from: -1 }; preview = -1; render();
  }));
  $("pass").onclick = () => { if (!over && !busy && mb.toPlay === human) { sel = null; doMove(PASS, human); } };
  $("resign").onclick = () => { if (!over && mb) finish(ai, "คุณยอมแพ้"); };
  $("menu").onclick = () => { gen++; over = { winner: 0 }; document.body.classList.remove("playing"); };
  $("again").onclick = () => newGame();
  $("close").onclick = () => { $("result").style.display = "none"; };
  for (const [seg, key] of [["szSeg", "size"], ["colSeg", "color"]]) {
    $(seg).querySelectorAll("button").forEach(b => b.addEventListener("click", () => {
      $(seg).querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b)); settings[key] = +b.dataset.v;
    }));
  }
  $("start").onclick = () => { if (ready) newGame(); };
  addEventListener("resize", () => { if (mb) resize(); });
  let actx = null;
  function clack() {
    try {
      actx = actx || zap || new (window.AudioContext || window.webkitAudioContext)();
      const t = actx.currentTime, o = actx.createOscillator(), og = actx.createGain();
      o.frequency.setValueAtTime(1100, t); o.frequency.exponentialRampToValueAtTime(520, t + 0.05);
      og.gain.setValueAtTime(0.3, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
      o.connect(og).connect(actx.destination); o.start(t); o.stop(t + 0.08);
    } catch (e) {}
  }
  setInterval(tick, 200);
  // test hook for the draft: window.__magic gives access to the state
  window.__magic = { get mb() { return mb; }, cast: (s, col, a, b) => { const r = cast(s, col, a, b); render(); return r; }, get ai() { return ai; }, get human() { return human; }, doomSpell: () => doomSpell(), toSeq, MB };
  initEngine();
})();

// Magic mode (draft page magic.html, owner 2026-12-05): 1-dan opponents who may cast one of three spells before their
// move each turn. The player may use the same spells as the chosen opponent (checkbox on the setup card).
//  Doom Jr. (green): 1 move one of his own stones to any empty point, 2 flip the colour of any stone, 3 put a green rune
//    on one of his own stones, after which it can never be captured (or flipped).
//  Vanda (red): 1 blast: destroy the stones on the 4 points around the point chosen, 2 blind: for the opponent's next 5
//    moves every stone looks the same colour to them (the caster still sees the board), 3 zone: a 5x5 area where the
//    caster's stones can never die.
// Every spell shows a magic effect in the character's colour where it was cast. The game keeps its own position (MB
// below, with the magic rules); the KataGo network only reads positions as move lists, so each position is rebuilt as
// a list of placements with passes in between (toSeq).
(() => {
  "use strict";
  const E = GoEngine(null), F = GoFeatures(E);
  const { Board, PASS, EMPTY, BLACK, WHITE } = E;
  const KOMI = 6.5, MODEL = "b10";
  const MAIN_MS = 30 * 60e3, BYO_MS = 30e3, BYO_N = 3;           // owner's rule: 30 min + byoyomi 30 s x 3 in every mode
  const AI_GAP = 3;                                               // the AI casts at most once in this many of its turns
  const AI_FROM = 14;                                             // and not before this move number (nothing to work on yet)
  const BLIND_N = 5, ZONE_R = 2;                                  // blind lasts 5 of the target's moves; zone is 5x5
  const $ = id => document.getElementById(id);
  const RUNES = "ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃᛇᛈᛉᛊᛏᛒᛖᛗᛚᛜᛞᛟ";
  const CHARS = {
    doom: {
      id: "doom", name: "Doom Jr.", en: "DOOM JR.", img: "chars/doomjr.jpg", face: "chars/doomjr_face.jpg", rgb: [57, 255, 122], light: [160, 255, 170], red: false,
      rank: "1 ดั้ง · จอมเวทหมากล้อม",
      bio: "ทายาทจอมเวทสวมหน้ากากเหล็ก ฝีมือหมากล้อมราว 1 ดั้ง แต่ไม่เคยเล่นตามกติกาธรรมดา ทุกตาก่อนเดินหมาก เขาเลือกร่ายเวทได้ 1 แบบ แล้วกระดานก็จะลุกเป็นแสงสีเขียว",
      spells: {
        1: { name: "ย้ายหมาก", icon: "⇄", cd: 6, desc: "ย้ายหมากของตัวเอง 1 เม็ดไปวางจุดว่างที่ไหนก็ได้" },
        2: { name: "เปลี่ยนสี", icon: "◐", cd: 10, desc: "เปลี่ยนสีหมากบนกระดาน 1 เม็ด เม็ดไหนก็ได้ (ยกเว้นเม็ดที่ติดรูน)" },
        3: { name: "อักษรรูน", icon: "ᚱ", cd: 8, desc: "หมากของตัวเอง 1 เม็ดติดรูนสีเขียว จะไม่มีวันถูกกิน และเปลี่ยนสีไม่ได้" }
      },
      lines: {
        hello: "กระดานนี้… จะเป็นของข้า|มาเถอะ ข้าจะให้เจ้าเห็นเวทมนต์ที่แท้จริง|หมากล้อมธรรมดามันน่าเบื่อ มาเล่นแบบของข้า",
        s1: "หมากของข้าเดินได้ทุกที่ที่ข้าต้องการ|หายตัว… แล้วปรากฏตรงนี้|ตำแหน่งนี้ดีกว่า ย้ายซะ",
        s2: "หมากเม็ดนี้… ตอนนี้เป็นของข้าแล้ว|สีของเจ้า? ไม่มีอีกต่อไป|เปลี่ยนข้างซะ!",
        s3: "รูนสีเขียวจะปกป้องเจ้า|เม็ดนี้ไม่มีวันตาย|อักษรโบราณ จงผนึก!",
        meS: "หึ… เจ้าก็ใช้เวทเป็นเหมือนกันรึ|เวทของเจ้ายังอ่อนนัก|น่าสนใจ… แต่ยังไม่พอ",
        caught: "เจ้ากล้ากินหมากของข้า?|แค่นั้นเองหรือ", capture: "หายไปซะ|ไร้ค่า",
        win: "เวทมนต์ของข้าไร้เทียมทาน|กลับไปฝึกมาใหม่เถอะ", lose: "เป็นไปไม่ได้… เจ้าชนะเวทมนต์ของข้า?|ครั้งหน้า ข้าจะไม่ออมมืออีก",
        pass: "ข้าผ่าน ไม่มีอะไรเหลือให้ทำแล้ว", blinded: "อะไร… ข้ามองไม่เห็นสี!|ตาของข้า… เจ้าทำอะไร!"
      }
    },
    vanda: {
      id: "vanda", name: "Vanda", en: "VANDA", img: "chars/vanda.jpg", face: "chars/vanda_face.jpg", rgb: [255, 59, 78], light: [255, 170, 160], red: true,
      rank: "1 ดั้ง · แม่มดสีเลือด",
      bio: "แม่มดผมแดงสวมมงกุฎเขาโค้ง ฝีมือหมากล้อมราว 1 ดั้ง พลังเวทสีแดงของเธอทั้งทำลาย ทั้งลวงตา และกางอาณาเขตที่ไม่มีใครแตะต้องได้",
      spells: {
        1: { name: "ระเบิด", icon: "✹", cd: 8, desc: "เลือกจุดบนกระดาน หมากทั้ง 4 จุดที่อยู่รอบจุดนั้น (บน ล่าง ซ้าย ขวา) ถูกระเบิดหายไป" },
        2: { name: "ลวงตา", icon: "◉", cd: 14, desc: "อีกฝ่ายเห็นหมากทุกเม็ดเป็นสีเดียวกันไป 5 ตาเดิน แต่คนร่ายยังเห็นกระดานตามจริง" },
        3: { name: "Zone", icon: "▣", cd: 12, desc: "กางอาณาเขต 5×5 รอบจุดที่เลือก หมากของคนร่ายในเขตนี้จะไม่มีวันตาย" }
      },
      lines: {
        hello: "นั่งลงสิ… กระดานนี้จะเป็นสีแดงในไม่ช้า|อยากเห็นเวทมนต์ของจริงไหม|เล่นให้สนุกหน่อยนะ ก่อนที่ทุกอย่างจะพังทลาย",
        s1: "แตกสลายซะ!|ระเบิดเป็นจุณ|ไม่มีอะไรเหลือ",
        s2: "ตอนนี้เจ้าแยกสีออกไหมล่ะ|ทุกอย่างเป็นสีเดียวกันในสายตาเจ้า|มองให้ดีนะ… ถ้ามองออก",
        s3: "อาณาเขตของข้า ไม่มีใครแตะได้|ในเขตนี้ ไม่มีความตาย|กางเขตแดน!",
        meS: "เจ้าก็มีเวทมนต์งั้นรึ|สีแดงของเจ้ายังจางนัก|น่าสนุกขึ้นแล้วสิ",
        caught: "กล้าดีนี่|เจ็บนิดหน่อยเท่านั้น", capture: "หายไปซะ|อ่อนแอ",
        win: "ทุกอย่างกลายเป็นสีแดงแล้ว|ยังห่างไกลจากข้านัก", lose: "…เจ้าทำลายเวทของข้าได้|ไม่เลว ครั้งหน้าข้าจะเอาจริง",
        pass: "ข้าผ่าน", blinded: "ฮึ… เจ้ากล้าลวงตาข้า?|ข้าไม่ต้องใช้ตาก็เล่นได้"
      }
    }
  };
  let ch = CHARS.doom;
  const SP = s => ch.spells[s];

  // ---------- position with the magic rules ----------
  class MB {
    constructor(n) { this.n = n; this.c = new Uint8Array(n * n); this.rune = new Uint8Array(n * n); this.zones = []; this.caps = [0, 0, 0]; this.ko = -1; this.toPlay = BLACK; this.passes = 0; this.last = -1; this.moveNo = 0; }
    clone() { const m = new MB(this.n); m.c.set(this.c); m.rune.set(this.rune); m.zones = this.zones.slice(); m.caps = this.caps.slice(); m.ko = this.ko; m.toPlay = this.toPlay; m.passes = this.passes; m.last = this.last; m.moveNo = this.moveNo; return m; }
    nb(i) { const n = this.n, x = i % n, y = (i / n) | 0, o = []; if (x > 0) o.push(i - 1); if (x < n - 1) o.push(i + 1); if (y > 0) o.push(i - n); if (y < n - 1) o.push(i + n); return o; }
    inZone(i, col) { const x = i % this.n, y = (i / this.n) | 0; return this.zones.some(z => z.owner === col && Math.abs(x - z.x) <= ZONE_R && Math.abs(y - z.y) <= ZONE_R); }
    // a stone that can never die: a rune stone, or its owner's stone inside its owner's zone
    prot(i) { return this.c[i] !== EMPTY && (!!this.rune[i] || this.inZone(i, this.c[i])); }
    group(i) {
      const col = this.c[i], st = [i], seen = new Set([i]), libs = new Set();
      for (let k = 0; k < st.length; k++) for (const q of this.nb(st[k])) {
        if (this.c[q] === EMPTY) libs.add(q); else if (this.c[q] === col && !seen.has(q)) { seen.add(q); st.push(q); }
      }
      return { stones: st, libs };
    }
    // groups of colour col next to the points in `near` with no liberty lose their stones, except protected ones
    capture(col, near, by) {
      const removed = [], done = new Set();
      for (const p of near) for (const q of this.nb(p).concat([p])) {
        if (this.c[q] !== col || done.has(q)) continue;
        const g = this.group(q); g.stones.forEach(s => done.add(s));
        if (g.libs.size) continue;
        const kill = g.stones.filter(s => !this.prot(s));
        for (const s of kill) { this.c[s] = EMPTY; this.rune[s] = 0; removed.push(s); }
      }
      this.caps[by] += removed.length;
      return removed;
    }
    legal(i, col) { if (i === PASS) return true; if (this.c[i] !== EMPTY || i === this.ko) return false; const t = this.clone(); return t.play(i, col) !== null; }
    // returns the captured points, or null when illegal (suicide or ko)
    play(i, col) {
      if (i === PASS) { this.passes++; this.toPlay = 3 - col; this.last = -1; this.ko = -1; this.moveNo++; return []; }
      if (this.c[i] !== EMPTY || i === this.ko) return null;
      this.c[i] = col;
      const removed = this.capture(3 - col, [i], col);
      const g = this.group(i);
      if (!g.libs.size && !removed.length && !this.prot(i)) { this.c[i] = EMPTY; return null; }
      this.ko = removed.length === 1 && g.stones.length === 1 && g.libs.size === 1 ? removed[0] : -1;
      this.toPlay = 3 - col; this.passes = 0; this.last = i; this.moveNo++;
      return removed;
    }
    // ---- spells (cast before the move; the side to move stays the same); null = not allowed ----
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
    // the stones on the 4 points around i go (protected ones stay); the opponent's count as the caster's prisoners
    spellBlast(i, caster) {
      const hit = this.nb(i).filter(q => this.c[q] !== EMPTY && !this.prot(q));
      if (!hit.length) return null;
      for (const q of hit) { if (this.c[q] === 3 - caster) this.caps[caster]++; this.c[q] = EMPTY; this.rune[q] = 0; }
      this.ko = -1;
      return hit;
    }
    spellZone(i, caster) { this.zones.push({ x: i % this.n, y: (i / this.n) | 0, owner: caster }); return []; }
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
  let cd = null, aiLast = -99, spellUsed = false, sel = null, hover = -1, preview = -1, winB = 0.5;
  let blind = null; // { target: colour that sees one colour, left: its moves still blinded }
  let clocks = null, tickAt = 0, scoreMarks = null;
  const settings = { size: 19, color: BLACK, char: "doom" };

  function freshClock() { return { main: MAIN_MS, per: BYO_N, byo: BYO_MS }; }
  function newGame() {
    gen++; n = settings.size; mb = new MB(n); ch = CHARS[settings.char];
    human = settings.color || (Math.random() < 0.5 ? BLACK : WHITE); ai = 3 - human;
    meMagic = $("meMagic").checked;
    cd = { [BLACK]: { 1: 0, 2: 0, 3: 0 }, [WHITE]: { 1: 0, 2: 0, 3: 0 } };
    aiLast = -99; spellUsed = false; sel = null; over = null; busy = false; fx.length = 0; scoreMarks = null; winB = 0.5; blind = null;
    clocks = { [BLACK]: freshClock(), [WHITE]: freshClock() }; tickAt = performance.now();
    $("log").innerHTML = ""; $("result").style.display = "none";
    $("mySpells").style.display = meMagic ? "" : "none";
    $("aiName").textContent = ch.name; $("sayN").textContent = ch.name + ":"; $("aiFace").src = ch.face;
    $("spellBtns").innerHTML = [1, 2, 3].map(s => `<button data-s="${s}"><span class="i">${SP(s).icon}</span>${SP(s).name}</button>`).join("");
    $("spellBtns").querySelectorAll("button").forEach(b => b.addEventListener("click", () => spellButton(+b.dataset.s)));
    $("dotAI").style.background = ai === BLACK ? "#111" : "#f4f4f4"; $("dotMe").style.background = human === BLACK ? "#111" : "#f4f4f4";
    document.body.classList.add("playing"); scrollTo(0, 0);
    resize(); say(pickLine("hello")); render();
    if (mb.toPlay === ai) aiTurn();
  }

  // ---------- talk ----------
  const pickLine = k => { const a = ch.lines[k].split("|"); return a[(Math.random() * a.length) | 0]; };
  const say = t => { $("sayT").textContent = t; };
  const log = (t, g) => { const d = document.createElement("div"); d.textContent = t; if (g) d.className = "g"; $("log").prepend(d); };
  const coord = i => { const x = i % n, y = (i / n) | 0; return "ABCDEFGHJKLMNOPQRST"[x] + (n - y); };

  // ---------- effects ----------
  const fx = [];
  const C = (a, light) => { const c = light ? ch.light : ch.rgb; return `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a))})`; };
  const HEX = () => `rgb(${ch.rgb.join(",")})`;
  function addFx(f) { f.t0 = performance.now(); fx.push(f); kick(); }
  let raf = 0;
  function kick() { if (!raf) raf = requestAnimationFrame(frame); }
  function frame() { raf = 0; render(); if (fx.length || (mb && (mb.rune.some(v => v) || mb.zones.length || blind))) raf = requestAnimationFrame(frame); }
  let actx = null;
  const audio = () => (actx = actx || new (window.AudioContext || window.webkitAudioContext)());
  function magicSound(boom) {
    try {
      const a = audio(), t = a.currentTime, g = a.createGain();
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(boom ? 0.3 : 0.12, t + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
      g.connect(a.destination);
      if (boom) {
        const len = a.sampleRate * 0.8, buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
        const s = a.createBufferSource(), lp = a.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 600;
        s.buffer = buf; s.connect(lp).connect(g); s.start(t);
        return;
      }
      const o = a.createOscillator(), o2 = a.createOscillator();
      o.type = "sawtooth"; o.frequency.setValueAtTime(ch.red ? 330 : 220, t); o.frequency.exponentialRampToValueAtTime(ch.red ? 110 : 880, t + 0.5);
      o2.type = "sine"; o2.frequency.setValueAtTime(660, t); o2.frequency.exponentialRampToValueAtTime(ch.red ? 440 : 1320, t + 0.6);
      o.connect(g); o2.connect(g); o.start(t); o2.start(t); o.stop(t + 0.9); o2.stop(t + 0.9);
    } catch (e) {}
  }
  function clack() {
    try {
      const a = audio(), t = a.currentTime, o = a.createOscillator(), og = a.createGain();
      o.frequency.setValueAtTime(1100, t); o.frequency.exponentialRampToValueAtTime(520, t + 0.05);
      og.gain.setValueAtTime(0.3, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
      o.connect(og).connect(a.destination); o.start(t); o.stop(t + 0.08);
    } catch (e) {}
  }

  // ---------- spells ----------
  // applies a spell to position m (no effects); returns the removed points or null when not allowed
  function apply(m, s, col, a, b) {
    if (ch.id === "doom") return s === 1 ? m.spellMove(a, b, col) : s === 2 ? m.spellFlip(a, col) : m.spellRune(a, col);
    if (s === 1) return m.spellBlast(a, col);
    if (s === 2) return blind ? null : [];
    return m.spellZone(a, col);
  }
  // casts on the game: animates and logs; returns true when cast
  function cast(s, col, a, b) {
    const before = mb.c.slice();
    const removed = apply(mb, s, col, a, b);
    if (removed === null) return false;
    cd[col][s] = SP(s).cd;
    const who = col === ai ? ch.name : "คุณ", took = removed.length ? ` กิน ${removed.length} เม็ด` : "";
    if (ch.id === "doom") {
      if (s === 1) { addFx({ kind: "beam", a, b }); addFx({ kind: "circle", p: b }); log(`✦ ${who} ใช้เวทย้ายหมาก ${coord(a)} → ${coord(b)}${took}`, 1); }
      if (s === 2) { addFx({ kind: "circle", p: a }); addFx({ kind: "flip", p: a, was: before[a] }); log(`✦ ${who} ใช้เวทเปลี่ยนสีหมาก ${coord(a)}${took}`, 1); }
      if (s === 3) { addFx({ kind: "circle", p: a }); addFx({ kind: "runeIn", p: a }); log(`✦ ${who} ใช้เวทอักษรรูนที่ ${coord(a)}`, 1); }
      for (const r of removed) addFx({ kind: "burst", p: r });
    } else {
      if (s === 1) {
        addFx({ kind: "circle", p: a }); addFx({ kind: "blast", p: a });
        for (const r of removed) addFx({ kind: "shard", p: r, was: before[r] });
        log(`✹ ${who} ใช้เวทระเบิดที่ ${coord(a)} ทำลาย ${removed.length} เม็ด`, 1);
      }
      if (s === 2) {
        blind = { target: 3 - col, left: BLIND_N };
        addFx({ kind: "fog" });
        log(`◉ ${who} ใช้เวทลวงตา ${col === ai ? "คุณ" : ch.name}เห็นหมากเป็นสีเดียว ${BLIND_N} ตา`, 1);
        if (col === human) setTimeout(() => say(pickLine("blinded")), 1200);
      }
      if (s === 3) { addFx({ kind: "circle", p: a }); addFx({ kind: "zoneIn", p: a }); log(`▣ ${who} กาง Zone 5×5 ที่ ${coord(a)}`, 1); }
    }
    magicSound(ch.id === "vanda" && s === 1);
    return true;
  }
  function tickCooldowns(col) { for (const s of [1, 2, 3]) if (cd[col][s] > 0) cd[col][s]--; }
  function canCast(col, s) {
    if (cd[col][s] > 0) return false;
    if (ch.id === "vanda") return s === 2 ? !blind : true;
    for (let i = 0; i < n * n; i++) {
      if (s === 1 && mb.c[i] === col) return true;
      if (s === 2 && mb.c[i] && !mb.rune[i]) return true;
      if (s === 3 && mb.c[i] === col && !mb.rune[i]) return true;
    }
    return false;
  }

  // ---------- the AI's turn ----------
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function evalPos(list) {
    const seqs = list.map(m => toSeq(m, ai).seq);
    const evs = [];
    for (let i = 0; i < seqs.length; i += 16) evs.push(...await AI.evalMany(n, seqs.slice(i, i + 16), KOMI));
    return evs.map(ev => (ev.pla === ai ? ev.lead : -ev.lead)); // points ahead, from the AI's view
  }
  // the AI's weakest group in danger (3+ stones, at most 2 liberties, not protected yet), for the rune and the zone
  function weakGroup() {
    let best = null; const seen = new Set();
    for (let i = 0; i < n * n; i++) {
      if (mb.c[i] !== ai || seen.has(i)) continue;
      const g = mb.group(i); g.stones.forEach(s => seen.add(s));
      if (g.stones.some(s => mb.prot(s)) || g.stones.length < 3 || g.libs.size > 2) continue;
      const sc = g.stones.length * (g.libs.size === 1 ? 2 : 1);
      if (!best || sc > best.sc) best = { g, sc };
    }
    return best;
  }
  // picks a spell worth casting now, or null
  async function aiSpell() {
    if (mb.moveNo < AI_FROM || mb.moveNo - aiLast < AI_GAP * 2) return null;
    const root = toSeq(mb, ai), ev = await AI.evaluate(n, root.seq, KOMI);
    const v0 = ev.win - ev.loss, l0 = ev.pla === ai ? ev.lead : -ev.lead, own = i => { const v = ev.own[((i / n) | 0) * 19 + (i % n)]; return ev.pla === ai ? v : -v; };
    const pol = i => ev.policy[((i / n) | 0) * 19 + (i % n)];
    const cands = [];
    if (ch.id === "doom") {
      // flip an opponent stone, best near Doom's stones in contested areas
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
      // move a dead or useless own stone onto one of the network's favourite points
      if (cd[ai][1] === 0) {
        const src = [], dst = [];
        for (let i = 0; i < n * n; i++) { if (mb.c[i] === ai) src.push({ i, k: own(i) }); else if (mb.c[i] === EMPTY) dst.push({ i, k: pol(i) }); }
        src.sort((a, b) => a.k - b.k); dst.sort((a, b) => b.k - a.k);
        for (const s of src.slice(0, 4)) for (const d of dst.slice(0, 6)) { const m = mb.clone(); if (m.spellMove(s.i, d.i, ai) !== null) cands.push({ s: 1, a: s.i, b: d.i, m }); }
      }
    } else if (cd[ai][1] === 0) {
      // blast: the points whose 4 neighbours hold the most opponent stones and none of hers
      const opts = [];
      for (let i = 0; i < n * n; i++) {
        let opp = 0, mine = 0;
        for (const q of mb.nb(i)) if (!mb.prot(q)) { if (mb.c[q] === human) opp++; else if (mb.c[q] === ai) mine++; }
        if (opp >= 2 && opp > mine) opts.push({ i, k: opp - mine * 1.5 + (1 - Math.abs(own(i))) + Math.random() * 0.3 });
      }
      opts.sort((a, b) => b.k - a.k);
      for (const o of opts.slice(0, 24)) { const m = mb.clone(); if (m.spellBlast(o.i, ai) !== null) cands.push({ s: 1, a: o.i, m }); }
    }
    let best = null;
    if (cands.length) {
      const vals = await evalPos(cands.map(c => c.m));
      cands.forEach((c, k) => { c.gain = vals[k] - l0; if (!best || c.gain > best.gain) best = c; });
    }
    // protection (rune / zone) for a group about to be captured: the network can't see it, so a rule decides
    if (cd[ai][3] === 0) {
      const wg = weakGroup();
      if (wg) {
        let st = wg.g.stones[0], k = -1;
        for (const s of wg.g.stones) { const c = mb.nb(s).filter(q => mb.c[q] === ai).length; if (c > k) { k = c; st = s; } }
        const gain = 0.8 * Math.min(wg.sc, 12); // about the points the group is worth
        if (!best || gain > best.gain) best = { s: 3, a: st, gain };
      }
    }
    // blind: worth it in a close middle game, when nothing better is on
    if (ch.id === "vanda" && cd[ai][2] === 0 && !blind && mb.moveNo >= 30 && Math.abs(v0) < 0.7 && Math.random() < 0.35) {
      if (!best || best.gain < 4) best = { s: 2, gain: 4 };
    }
    return best && best.gain > 3.5 ? best : null; // gains are in points
  }
  async function aiTurn() {
    if (over || busy) return;
    busy = true; const my = gen;
    renderSide();
    try {
      await sleep(250);
      const sp = await aiSpell();
      if (my !== gen) return;
      if (sp) {
        say(pickLine("s" + sp.s));
        await sleep(500);
        if (my !== gen) return;
        cast(sp.s, ai, sp.a, sp.b);
        aiLast = mb.moveNo;
        renderSide();
        await sleep(1500);
        if (my !== gen) return;
      }
      const { seq, b } = toSeq(mb, ai);
      // blinded by the player's spell: the AI can't tell the colours apart and plays half by feel
      const blinded = blind && blind.target === ai;
      const s = await AI.think(n, seq, KOMI, blinded ? { visits: 1, temperature: 1.6 } : { visits: 1, temperature: 0.45, local: 3, keepTerritory: true });
      if (my !== gen) return;
      const ev = await AI.evaluate(n, seq, KOMI);
      const wAI = ev.pla === ai ? ev.win / (ev.win + ev.loss) : ev.loss / (ev.win + ev.loss);
      winB = ai === BLACK ? wAI : 1 - wAI;
      let mv = s.move === PASS ? PASS : toIdx(b, s.move);
      if (mv !== PASS && !mb.legal(mv, ai)) {
        // the magic rules can make the network's move illegal here: the next best legal one
        const order = [];
        for (let i = 0; i < n * n; i++) order.push({ i, p: ev.policy[((i / n) | 0) * 19 + (i % n)] });
        order.sort((a, c) => c.p - a.p);
        mv = PASS; for (const o of order.slice(0, 30)) if (mb.legal(o.i, ai)) { mv = o.i; break; }
      }
      if (mb.moveNo > n * n * 0.6 && wAI < 0.03) { busy = false; finish(human, `${ch.name} ยอมแพ้`); return; }
      busy = false;
      doMove(mv, ai);
    } catch (e) { console.error(e); busy = false; say("(เกิดข้อผิดพลาด: " + e.message + ")"); }
  }

  function doMove(i, col) {
    const capsBefore = mb.caps[col];
    const r = mb.play(i, col);
    if (r === null) return false;
    tickCooldowns(col); spellUsed = false; sel = null; preview = -1;
    if (blind && blind.target === col && --blind.left <= 0) { blind = null; log("ผลของเวทลวงตาหมดแล้ว"); }
    clockMoved(col);
    if (i === PASS) { log(`${col === ai ? ch.name : "คุณ"} ผ่าน`); if (col === ai) say(pickLine("pass")); }
    else {
      clack();
      const took = mb.caps[col] - capsBefore;
      if (took) { r.forEach(p => addFx({ kind: "burst", p, plain: true })); say(pickLine(col === ai ? "capture" : "caught")); }
    }
    if (mb.passes >= 2) { startScoring(); return true; }
    render();
    if (mb.toPlay === ai) aiTurn();
    return true;
  }

  // ---------- end of game ----------
  async function startScoring() {
    busy = true; blind = null; render();
    const my = gen;
    const { b, seq } = toSeq(mb, mb.toPlay);
    b.caps[BLACK] = mb.caps[BLACK]; b.caps[WHITE] = mb.caps[WHITE];
    let dead = new Set();
    try { dead = await AI.findDead(b, seq, KOMI); } catch (e) { console.error(e); }
    if (my !== gen) return;
    for (const p of [...dead]) if (mb.prot(toIdx(b, p))) dead.delete(p); // a protected stone never dies
    const r = E.countScore(b, dead, "japanese", KOMI, dead.own);
    scoreMarks = { dead: new Set([...dead].map(p => toIdx(b, p))), terr: new Map([...r.terr].map(([p, o]) => [toIdx(b, p), o])) };
    const lead = r.b - (r.w + KOMI);
    const line = `ดำ พื้นที่ ${r.terrB} + เชลย ${r.capB} = ${r.b} · ขาว พื้นที่ ${r.terrW} + เชลย ${r.capW} + โคมิ ${KOMI} = ${r.w + KOMI}`;
    busy = false;
    finish(lead > 0 ? BLACK : WHITE, `${lead > 0 ? "ดำ" : "ขาว"}ชนะ ${Math.abs(lead)} แต้ม`, line);
  }
  function finish(winner, why, line) {
    over = { winner }; busy = false; blind = null;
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
    if (mb && !over) {
      const c = clocks[mb.toPlay];
      if (c.main > 0) c.main -= dt; else { c.byo -= dt; if (c.byo <= 0) { c.per--; c.byo = BYO_MS; if (c.per <= 0) finish(3 - mb.toPlay, `${mb.toPlay === human ? "คุณ" : ch.name}หมดเวลา`); } }
      renderClocks();
    }
  }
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
  // the player blinded by Vanda's spell sees every stone in one colour
  const humanBlind = () => blind && blind.target === human && !over;
  function stone(x, y, col, a) {
    g.save(); g.globalAlpha = a == null ? 1 : a;
    const r = cell * 0.47, gr = g.createRadialGradient(x - r * 0.35, y - r * 0.35, r * 0.1, x, y, r);
    if (col === 3) { gr.addColorStop(0, "#d04a55"); gr.addColorStop(1, "#4a0a12"); }
    else if (col === BLACK) { gr.addColorStop(0, "#555"); gr.addColorStop(1, "#0a0a0a"); } else { gr.addColorStop(0, "#fff"); gr.addColorStop(1, "#cfcfcf"); }
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
    g.restore();
  }
  function drawBoard() {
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
  function drawZones(t) {
    for (const z of mb.zones) {
      const x0 = Math.max(0, z.x - ZONE_R), x1 = Math.min(n - 1, z.x + ZONE_R), y0 = Math.max(0, z.y - ZONE_R), y1 = Math.min(n - 1, z.y + ZONE_R);
      const L = pad + (x0 - 0.5) * cell, T = pad + (y0 - 0.5) * cell, W = (x1 - x0 + 1) * cell, H = (y1 - y0 + 1) * cell;
      const pulse = 0.5 + 0.5 * Math.sin(t / 400 + z.x);
      g.save();
      g.fillStyle = C(0.10 + 0.06 * pulse); g.fillRect(L, T, W, H);
      g.shadowColor = HEX(); g.shadowBlur = 12 + 8 * pulse; g.strokeStyle = C(0.75 + 0.25 * pulse); g.lineWidth = 2.5;
      g.strokeRect(L, T, W, H);
      g.setLineDash([cell * 0.3, cell * 0.2]); g.lineDashOffset = -t / 60; g.strokeStyle = C(0.5, true); g.lineWidth = 1;
      g.strokeRect(L + 4, T + 4, W - 8, H - 8);
      g.shadowBlur = 0; g.setLineDash([]);
      // whose zone: a small stone of the owner's colour in the corner
      g.fillStyle = z.owner === BLACK ? "#111" : "#f4f4f4"; g.strokeStyle = C(1); g.lineWidth = 1.5;
      g.beginPath(); g.arc(L + cell * 0.22, T + cell * 0.22, cell * 0.14, 0, 7); g.fill(); g.stroke();
      g.restore();
    }
  }
  function drawRune(x, y, t, idx) {
    const r = cell * 0.47, pulse = 0.6 + 0.4 * Math.sin(t / 300 + idx);
    g.save();
    g.shadowColor = HEX(); g.shadowBlur = 10 + 10 * pulse;
    g.strokeStyle = C(0.6 + 0.4 * pulse); g.lineWidth = Math.max(1.5, cell * 0.07);
    g.beginPath(); g.arc(x, y, r * 1.02, 0, 7); g.stroke();
    g.fillStyle = C(0.75 + 0.25 * pulse, true);
    g.font = `bold ${cell * 0.55}px serif`; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(RUNES[idx % RUNES.length], x, y + 1);
    g.restore();
  }
  const LIFE = { beam: 1100, burst: 700, blast: 1300, shard: 1200, fog: 1800, zoneIn: 1600 };
  function drawFx(t) {
    for (let k = fx.length - 1; k >= 0; k--) {
      const f = fx[k], age = t - f.t0, life = LIFE[f.kind] || 1700;
      if (age > life) { fx.splice(k, 1); continue; }
      const u = age / life;
      g.save(); g.globalCompositeOperation = "lighter";
      if (f.kind === "circle") {
        const [x, y] = P(f.p), R = cell * 2.2 * Math.min(1, u * 3), a = u < 0.75 ? 1 : (1 - u) * 4;
        g.translate(x, y);
        const gl = g.createRadialGradient(0, 0, 0, 0, 0, R * 1.4 + 0.1); gl.addColorStop(0, C(0.55 * a)); gl.addColorStop(1, C(0));
        g.fillStyle = gl; g.beginPath(); g.arc(0, 0, R * 1.4, 0, 7); g.fill();
        g.save();
        g.shadowColor = HEX(); g.shadowBlur = 16;
        g.strokeStyle = C(a, true); g.lineWidth = 2;
        g.rotate((ch.red ? -1 : 1) * age / 400);
        g.beginPath(); g.arc(0, 0, R, 0, 7); g.stroke();
        g.beginPath(); g.arc(0, 0, R * 0.72, 0, 7); g.stroke();
        // a hexagram for Doom Jr., a pentagram for Vanda
        const pts = ch.red ? 5 : 3, step = ch.red ? 2 : 1;
        for (let rep = 0; rep < (ch.red ? 1 : 2); rep++) {
          g.beginPath();
          for (let j = 0; j <= pts; j++) { const an = (j * step) * Math.PI * 2 / pts + rep * Math.PI / 3 - Math.PI / 2; const px = Math.cos(an) * R * 0.72, py = Math.sin(an) * R * 0.72; j ? g.lineTo(px, py) : g.moveTo(px, py); }
          g.stroke();
        }
        g.fillStyle = C(a, true); g.font = `bold ${Math.max(8, R * 0.2)}px serif`; g.textAlign = "center"; g.textBaseline = "middle";
        for (let j = 0; j < 12; j++) { g.save(); g.rotate(j * Math.PI / 6); g.fillText(RUNES[(j + (f.p | 0)) % RUNES.length], 0, -R * 0.86); g.restore(); }
        g.restore();
        g.strokeStyle = C(1 - u); g.lineWidth = 3; g.beginPath(); g.arc(0, 0, cell * 0.5 + u * cell * 3.5, 0, 7); g.stroke();
        for (let j = 0; j < 18; j++) {
          const an = j * 2.39996 + (f.p | 0), rr = R * (0.2 + ((j * 37) % 10) / 12), up = u * cell * 2.5 * (0.5 + (j % 5) / 5);
          g.fillStyle = C(a * (0.5 + (j % 3) / 4), true);
          g.beginPath(); g.arc(Math.cos(an) * rr, Math.sin(an) * rr - up, 1.5 + (j % 3), 0, 7); g.fill();
        }
      } else if (f.kind === "beam") {
        const [x1, y1] = P(f.a), [x2, y2] = P(f.b), a = 1 - u;
        g.shadowColor = HEX(); g.shadowBlur = 20; g.strokeStyle = C(a); g.lineWidth = cell * 0.25 * a + 1;
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2 - Math.hypot(x2 - x1, y2 - y1) * 0.25;
        g.beginPath(); g.moveTo(x1, y1); g.quadraticCurveTo(mx, my, x2, y2); g.stroke();
        for (let j = 0; j < 10; j++) {
          const s = ((u * 1.6 + j / 10) % 1), px = (1 - s) * (1 - s) * x1 + 2 * (1 - s) * s * mx + s * s * x2, py = (1 - s) * (1 - s) * y1 + 2 * (1 - s) * s * my + s * s * y2;
          g.fillStyle = C(a, true); g.beginPath(); g.arc(px, py, cell * 0.12, 0, 7); g.fill();
        }
        g.strokeStyle = C(a); g.lineWidth = 2; g.beginPath(); g.arc(x1, y1, cell * 0.47 * (1 + u), 0, 7); g.stroke();
      } else if (f.kind === "flip") {
        const [x, y] = P(f.p);
        for (let j = 0; j < 3; j++) { const rr = cell * (0.4 + ((u * 2 + j / 3) % 1) * 1.2); g.strokeStyle = C(1 - u); g.lineWidth = 2; g.beginPath(); g.arc(x, y, rr, 0, 7); g.stroke(); }
        g.globalCompositeOperation = "source-over";
        if (u < 0.5) { g.translate(x, y); g.scale(Math.cos(u * Math.PI * 2), 1); g.globalAlpha = 1 - u * 2; g.fillStyle = f.was === BLACK ? "#111" : "#eee"; g.beginPath(); g.arc(0, 0, cell * 0.47, 0, 7); g.fill(); }
      } else if (f.kind === "runeIn") {
        const [x, y] = P(f.p), s = 1 + (1 - Math.min(1, u * 2)) * 2.5;
        g.fillStyle = C(1 - u * 0.5, true); g.shadowColor = HEX(); g.shadowBlur = 25;
        g.font = `bold ${cell * 0.55 * s}px serif`; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillText(RUNES[f.p % RUNES.length], x, y);
      } else if (f.kind === "burst") {
        const [x, y] = P(f.p);
        for (let j = 0; j < 10; j++) {
          const an = j * Math.PI / 5, rr = u * cell * 1.2;
          g.fillStyle = f.plain ? `rgba(255,240,200,${(1 - u) * 0.8})` : C(1 - u);
          g.beginPath(); g.arc(x + Math.cos(an) * rr, y + Math.sin(an) * rr, cell * 0.08, 0, 7); g.fill();
        }
      } else if (f.kind === "blast") {
        // fireball: white-hot core, red fire, a shockwave and flame along the 4 lines
        const [x, y] = P(f.p), e = Math.min(1, u * 4), a = 1 - u;
        const R = cell * (0.6 + 1.8 * e);
        const gl = g.createRadialGradient(x, y, 0, x, y, R);
        gl.addColorStop(0, `rgba(255,255,220,${a})`); gl.addColorStop(0.3, `rgba(255,190,90,${a})`); gl.addColorStop(0.6, C(a * 0.9)); gl.addColorStop(1, C(0));
        g.fillStyle = gl; g.beginPath(); g.arc(x, y, R, 0, 7); g.fill();
        g.strokeStyle = C(a * 0.9, true); g.lineWidth = 4 * a + 1; g.beginPath(); g.arc(x, y, cell * (0.5 + 4 * u), 0, 7); g.stroke();
        g.shadowColor = HEX(); g.shadowBlur = 20;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const lg = g.createLinearGradient(x, y, x + dx * cell * 1.6, y + dy * cell * 1.6);
          lg.addColorStop(0, `rgba(255,230,150,${a})`); lg.addColorStop(1, C(0));
          g.strokeStyle = lg; g.lineWidth = cell * 0.5 * a + 0.5; g.beginPath(); g.moveTo(x, y); g.lineTo(x + dx * cell * 1.6 * e, y + dy * cell * 1.6 * e); g.stroke();
        }
        for (let j = 0; j < 24; j++) {
          const an = j * 2.39996, rr = cell * (0.3 + u * (1.5 + (j % 5) * 0.4));
          g.fillStyle = j % 2 ? `rgba(255,200,120,${a})` : C(a, true);
          g.beginPath(); g.arc(x + Math.cos(an) * rr, y + Math.sin(an) * rr, 1.5 + (j % 3) * 1.2 * a, 0, 7); g.fill();
        }
      } else if (f.kind === "shard") {
        // the destroyed stone breaks into pieces flying away
        const [x, y] = P(f.p);
        g.globalCompositeOperation = "source-over";
        for (let j = 0; j < 7; j++) {
          const an = j * 0.9 + (f.p % 7), d = u * cell * (1 + (j % 3) * 0.5);
          g.save(); g.translate(x + Math.cos(an) * d, y + Math.sin(an) * d + u * u * cell); g.rotate(u * 6 + j);
          g.globalAlpha = 1 - u; g.fillStyle = f.was === BLACK ? "#1a1a1a" : "#eee";
          g.beginPath(); g.moveTo(0, -cell * 0.18); g.lineTo(cell * 0.15, cell * 0.12); g.lineTo(-cell * 0.14, cell * 0.1); g.closePath(); g.fill();
          g.restore();
        }
        g.globalCompositeOperation = "lighter";
        g.fillStyle = C((1 - u) * 0.8); g.beginPath(); g.arc(x, y, cell * 0.5 * (1 - u), 0, 7); g.fill();
      } else if (f.kind === "fog") {
        // a red haze rolls over the whole board
        g.globalCompositeOperation = "source-over";
        const a = u < 0.3 ? u / 0.3 : (1 - u) / 0.7;
        for (let j = 0; j < 9; j++) {
          const cx = S * (0.15 + 0.35 * (j % 3)) + Math.sin(t / 500 + j) * cell, cy = S * (0.15 + 0.35 * ((j / 3) | 0)) + Math.cos(t / 600 + j) * cell;
          const gr = g.createRadialGradient(cx, cy, 0, cx, cy, S * 0.35);
          gr.addColorStop(0, C(0.35 * a)); gr.addColorStop(1, C(0));
          g.fillStyle = gr; g.fillRect(0, 0, S, S);
        }
        g.fillStyle = C(a, true); g.font = `bold ${S * 0.12}px serif`; g.textAlign = "center"; g.textBaseline = "middle";
        g.shadowColor = HEX(); g.shadowBlur = 30; g.fillText("◉", S / 2, S / 2);
      } else if (f.kind === "zoneIn") {
        // the zone's walls rise out from the centre
        const [x, y] = P(f.p), e = Math.min(1, u * 2.5), a = 1 - u * 0.6;
        const h = (ZONE_R + 0.5) * cell * e;
        g.shadowColor = HEX(); g.shadowBlur = 25; g.strokeStyle = C(a, true); g.lineWidth = 4;
        g.strokeRect(x - h, y - h, h * 2, h * 2);
        g.fillStyle = C(0.25 * a); g.fillRect(x - h, y - h, h * 2, h * 2);
        for (let j = 0; j < 16; j++) {
          const side = j % 4, s = ((j * 0.37 + u) % 1) * 2 - 1, px = side < 2 ? x + s * h : x + (side === 2 ? -h : h), py = side < 2 ? y + (side === 0 ? -h : h) : y + s * h;
          g.fillStyle = C(a, true); g.beginPath(); g.arc(px, py - u * cell, 2, 0, 7); g.fill();
        }
      }
      g.restore();
    }
  }
  function render() {
    if (!mb) return;
    const t = performance.now();
    drawBoard();
    drawZones(t);
    const strong = fx.filter(f => f.kind === "circle").map(f => 1 - (t - f.t0) / 1700);
    if (strong.length) { g.fillStyle = ch.red ? `rgba(70,0,10,${0.35 * Math.max(...strong)})` : `rgba(0,60,20,${0.35 * Math.max(...strong)})`; g.fillRect(0, 0, S, S); }
    const hb = humanBlind();
    for (let i = 0; i < n * n; i++) if (mb.c[i]) {
      const [x, y] = P(i);
      const dead = scoreMarks && scoreMarks.dead.has(i);
      stone(x, y, hb ? 3 : mb.c[i], dead ? 0.45 : 1);
      if (mb.rune[i]) drawRune(x, y, t, i);
    }
    if (!hb && mb.last >= 0 && mb.c[mb.last]) { const [x, y] = P(mb.last); g.strokeStyle = mb.c[mb.last] === BLACK ? "#fff" : "#000"; g.lineWidth = 2; g.beginPath(); g.arc(x, y, cell * 0.22, 0, 7); g.stroke(); }
    if (hb) { g.fillStyle = `rgba(120,0,15,${0.12 + 0.05 * Math.sin(t / 300)})`; g.fillRect(0, 0, S, S); }
    if (scoreMarks) for (const [i, o] of scoreMarks.terr) if (o) { const [x, y] = P(i); g.fillStyle = o === BLACK ? "#111" : "#fafafa"; g.fillRect(x - cell * 0.14, y - cell * 0.14, cell * 0.28, cell * 0.28); }
    if (sel && sel.from >= 0 && ch.id === "doom") { const [x, y] = P(sel.from); g.save(); g.strokeStyle = HEX(); g.shadowColor = HEX(); g.shadowBlur = 12; g.lineWidth = 3; g.beginPath(); g.arc(x, y, cell * 0.55, 0, 7); g.stroke(); g.restore(); }
    if (!over && mb.toPlay === human && !busy && hover >= 0) {
      const [x, y] = P(hover);
      if (sel) {
        g.save(); g.strokeStyle = C(0.95); g.setLineDash([4, 3]); g.lineWidth = 2;
        if (ch.id === "vanda" && sel.s === 1) for (const q of mb.nb(hover)) { const [qx, qy] = P(q); g.beginPath(); g.arc(qx, qy, cell * 0.5, 0, 7); g.stroke(); }
        else if (ch.id === "vanda" && sel.s === 3) { const h = (ZONE_R + 0.5) * cell; g.strokeRect(x - h, y - h, h * 2, h * 2); }
        else { g.beginPath(); g.arc(x, y, cell * 0.5, 0, 7); g.stroke(); }
        g.restore();
      } else if (mb.c[hover] === EMPTY) stone(x, y, hb ? 3 : human, 0.45);
    }
    if (preview >= 0 && !sel) { const [x, y] = P(preview); stone(x, y, hb ? 3 : human, 0.7); }
    drawFx(t);
    renderSide();
  }
  function renderSide() {
    if (!mb) return;
    $("plAI").classList.toggle("turn", !over && mb.toPlay === ai);
    $("plMe").classList.toggle("turn", !over && mb.toPlay === human);
    $("capAI").textContent = mb.caps[ai]; $("capMe").textContent = mb.caps[human];
    const cdTxt = col => [1, 2, 3].map(s => `${SP(s).name} ${cd[col][s] ? `<span>${cd[col][s]}</span>` : "✓"}`).join(" · ");
    const bl = col => blind && blind.target === col ? ` · <span>ถูกลวงตาอีก ${blind.left} ตา</span>` : "";
    $("cdAI").innerHTML = "เวท: " + cdTxt(ai) + bl(ai);
    $("cdMe").innerHTML = (meMagic ? "เวท: " + cdTxt(human) : "") + bl(human);
    const myTurn = !over && !busy && mb.toPlay === human;
    $("spellBtns").querySelectorAll("button").forEach(b => {
      const s = +b.dataset.s;
      b.disabled = !myTurn || spellUsed || !canCast(human, s);
      b.classList.toggle("on", !!sel && sel.s === s);
    });
    $("pass").disabled = $("resign").disabled = !myTurn;
    $("wrB").style.width = Math.round(winB * 100) + "%";
    const pickTxt = !sel ? "" : ch.id === "doom"
      ? (sel.s === 1 ? (sel.from < 0 ? "เลือกหมากของคุณที่จะย้าย" : "เลือกจุดว่างที่จะย้ายไป") : sel.s === 2 ? "เลือกหมากที่จะเปลี่ยนสี" : "เลือกหมากของคุณที่จะติดรูน")
      : (sel.s === 1 ? "เลือกจุดกลาง หมาก 4 จุดรอบๆ จะถูกระเบิด" : "เลือกจุดกลางของ Zone 5×5") + (touch ? " · แตะซ้ำเพื่อยืนยัน" : "");
    $("hint").textContent = over ? "" : busy ? `${ch.name} กำลังคิด…` : mb.toPlay !== human ? "" :
      sel ? pickTxt + " (แตะปุ่มเวทอีกครั้งเพื่อยกเลิก)" :
      humanBlind() ? `คุณถูกลวงตา! มองไม่ออกว่าเม็ดไหนสีอะไร อีก ${blind.left} ตา` :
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
  const casted = () => { spellUsed = true; sel = null; say(pickLine("meS")); };
  function spellButton(s) {
    if (!mb || over || busy || mb.toPlay !== human || spellUsed) return;
    preview = -1;
    if (ch.id === "vanda" && s === 2) { if (cast(2, human)) casted(); render(); return; } // blind needs no target
    sel = sel && sel.s === s ? null : { s, from: -1 }; render();
  }
  cv.addEventListener("mousemove", e => { const p = ptAt(e); if (p !== hover) { hover = p; render(); } });
  cv.addEventListener("mouseleave", () => { hover = -1; render(); });
  cv.addEventListener("click", e => {
    if (!mb || over || busy || mb.toPlay !== human) return;
    const p = ptAt(e); if (p < 0) return;
    if (sel) {
      const msg = t => { $("hint").textContent = t; };
      if (ch.id === "doom") {
        if (sel.s === 1) {
          if (sel.from < 0 || mb.c[p] === human) { if (mb.c[p] === human) { sel.from = p; render(); } return; }
          if (mb.c[p] !== EMPTY) return;
          if (cast(1, human, sel.from, p)) casted(); else msg("ย้ายไปจุดนั้นไม่ได้ (หมากจะไม่มีลมหายใจ)");
        } else if (sel.s === 2) {
          if (!mb.c[p]) return;
          if (mb.rune[p]) { msg("หมากที่ติดรูนเปลี่ยนสีไม่ได้"); return; }
          if (cast(2, human, p)) casted(); else msg("เปลี่ยนสีเม็ดนั้นไม่ได้ (จะไม่มีลมหายใจ)");
        } else {
          if (mb.c[p] !== human || mb.rune[p]) return;
          if (cast(3, human, p)) casted();
        }
      } else {
        // touch screens: the first tap shows the area, a second tap on the same point casts
        if (touch && sel.from !== p) { sel.from = p; hover = p; render(); return; }
        if (sel.s === 1) { if (cast(1, human, p)) casted(); else { msg("รอบจุดนั้นไม่มีหมากที่ระเบิดได้"); return; } }
        else if (cast(3, human, p)) casted();
      }
      render(); return;
    }
    if (!mb.legal(p, human)) return;
    if (touch && preview !== p) { preview = p; render(); return; } // touch screens: first tap previews, second tap plays
    doMove(p, human);
  });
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
  // ---------- character select ----------
  function showChar(id) {
    settings.char = id; const c = CHARS[id]; ch = c;
    document.documentElement.classList.toggle("red", c.red);
    $("pick").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.c === id));
    $("portrait").src = c.img; $("cName").textContent = c.en; $("cRank").textContent = c.rank; $("cBio").textContent = c.bio;
    $("cSpells").innerHTML = [1, 2, 3].map(s => `<div class="spell"><div class="ic">${c.spells[s].icon}</div><div><b>เวท ${s} · ${c.spells[s].name}</b><br><span class="bio">${c.spells[s].desc}</span></div></div>`).join("");
    $("cRule").textContent = `ใช้เวทได้ตาละ 1 แบบ ก่อนเดินหมากตานั้น แต่ละเวทต้องรอก่อนใช้ซ้ำ (${[1, 2, 3].map(s => `${c.spells[s].name} ${c.spells[s].cd} ตา`).join(" · ")})`;
  }
  $("pick").innerHTML = Object.values(CHARS).map(c => `<button data-c="${c.id}"><img src="${c.face}" alt=""><div><b>${c.name}</b><br><small>${c.rank}</small></div></button>`).join("");
  $("pick").querySelectorAll("button").forEach(b => b.addEventListener("click", () => showChar(b.dataset.c)));
  showChar(new URLSearchParams(location.search).get("c") === "vanda" ? "vanda" : "doom");
  $("start").onclick = () => { if (ready) newGame(); };
  addEventListener("resize", () => { if (mb) resize(); });
  setInterval(tick, 200);
  // test hook for the draft
  window.__magic = { get mb() { return mb; }, cast: (s, col, a, b) => { const r = cast(s, col, a, b); render(); return r; }, get ai() { return ai; }, get human() { return human; }, get blind() { return blind; }, aiSpell: () => aiSpell(), toSeq, MB, render };
  initEngine();
})();

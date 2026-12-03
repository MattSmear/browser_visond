// browser_visond: plays the midimatrix note for note on a SoundFont instrument
// (spessasynth_lib, in vendor/) while the picture scrolls under a line. It stands in for
// sonify.js, with the same functions, when data/player.json exists.
//
//  - One spike, one note, at the spike's own time. Speed is a setting of its own (data seconds
//    per second of listening); zoom does not change it.
//  - Pitch. Units are lumped into notes by ViSoND/webview.py (K-means on the similarity axis);
//    note number i plays the i-th pitch of the chosen scale from the lowest note up, from pitch
//    tables that visond.py wrote.
//  - Each track plays on its own MIDI channel with its own instrument; sniffs on one more.
//  - The scrolling follows the original transport in sonify.js: the view moves by whole
//    columns on a fixed grid with the line at its middle, and the line moves where the view
//    cannot. Notes are handed to the instrument a little ahead of the line, each with the
//    audio time at which it is to start.
"use strict";

const VisondPlayer = (() => {
  const LOOK_S = 0.15;       // notes are handed over this far ahead of the line
  const LEAD_S = 0.08;       // from pressing play to the first sound
  const LATE_S = 0.05;       // after a stall, notes later than this are dropped, not bunched
  const PROCESSOR = "vendor/spessasynth_lib/spessasynth_processor.min.js";
  const ROOTS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const SPEEDS = [[0.1, "1/10 of real time"], [0.2, "1/5 of real time"], [1 / 3, "1/3 of real time"],
                  [0.5, "1/2 of real time"], [1, "real time"], [2, "2 × real time"]];
  const noteName = (m) => ROOTS[m % 12] + (Math.floor(m / 12) - 1);

  // The opening settings. Matt, 2026-12-03: speed 1/5; sniffs on the Melodic Tom (program 117); ring 127
  // (the most a MIDI controller can say; he asked for 128); "a new note cuts the same note" off.
  const DEF = { speed: 0.2, vol: 0.7, scale: "Pentatonic Major", root: "C", notes: 15, low: 48,
                len: 10, ring: 127, retrig: false, cap: 350, reverb: false, sniffOn: true,
                sniffProg: 117, sniffLow: 36 };
  const cfg = { ...DEF, on: [], prog: [] };

  let S = null;              // { ctx, synth, master }
  let loading = null, failed = "";
  let playing = false, A = null, raf = 0, suspendTimer = 0, flushTimer = 0, frames = 0;
  let next = 0, nextSniff = 0;      // the next spike and sniff not yet handed to the instrument
  let map = null;            // pitchMap(cfg)
  let shiftCss = 0, head = null, drawn = { x: -1, shift: -1 }, rendered = "", lat = -1;

  const nTracks = () => VISOND.tracks.length;
  // MIDI channel 9 is the drum channel, so it is skipped
  const channelOf = (i) => (i < 9 ? i : i + 1);
  const sniffChannel = () => channelOf(nTracks());

  // ------------------------------------------------------------ pitch
  // The pitch of every row under settings c: unit -> note group -> that step of the scale,
  // counted from the first pitch at or above the lowest note (visond.py's rule). If the scale
  // has fewer pitches than notes asked for, fewer notes are used; if they do not fit above the
  // lowest note, the lowest note moves down. Both are reported.
  function pitchMap(c) {
    const ladder = VISOND.ladders[c.scale][c.root];
    const asked = Math.min(c.notes, VISOND.n_units);
    let k = asked, g = VISOND.groups[k], top = Math.max(...g) + 1;
    while (top > ladder.length) { k = Math.min(k - 1, ladder.length); g = VISOND.groups[k]; top = Math.max(...g) + 1; }
    let start = lowerBound(ladder, c.low), moved = false;
    if (start + top > ladder.length) { start = ladder.length - top; moved = true; }
    return { pitch: Int16Array.from(g, (i) => ladder[start + i]), notes: top, fewer: k < asked,
             moved, low: ladder[start], high: ladder[start + top - 1] };
  }
  const sniffPitch = (c, bin) => Math.min(127, Math.max(0, c.sniffLow + bin));

  // ------------------------------------------------------------ transport
  // Pure functions of an anchor and a time; the self-test runs them on a made-up clock.
  // An anchor fixes the grid of columns (column g covers ticks T0a + g dT to T0a + (g+1) dT)
  // and the clock: data time tH sounds at audio time aA, then `speed` data seconds per second.
  function makeAnchor(t0, t1, W, tH, now, speed, endTick) {
    const s = t1 - t0, dT = s * FS / W, T0a = t0 * FS, PA = (tH - t0) * FS / dT;
    return { W, s, dT, T0a, PA, tH, aA: now + LEAD_S, speed, rate: W * speed / s, k: 0,
             fresh: true, own: { t0, t1 },
             kmax: Math.max(0, Math.floor((endTick - T0a) / dT - W + 1e-6)) };
  }
  const dataTime = (a, audio) => a.tH + Math.max(0, audio - a.aA) * a.speed;
  const audioTime = (a, t) => a.aA + (t - a.tH) / a.speed;
  function position(a, heard) {
    const P = a.PA + Math.max(0, heard - a.aA) * a.rate;
    let k = Math.floor(P - a.W / 2), frac = P - a.W / 2 - k;
    if (k < 0) { k = 0; frac = 0; }
    if (k >= a.kmax) { k = a.kmax; frac = 0; }
    return { P, k, frac, col: P - k };
  }
  // Events [i, j) of a time-sorted list (times[q] * unit seconds) that start sounding within
  // LOOK_S of audio time `now` and have not been handed over.
  function due(a, now, times, i, unit) {
    const horizon = a.tH + (now + LOOK_S - a.aA) * a.speed;
    let j = i;
    while (j < times.length && times[j] * unit < horizon) j++;
    return j;
  }

  // ------------------------------------------------------------ the instrument
  // The instrument file (a SoundFont). player.json names it as one file (soundfont.url), or, for a
  // web host that limits the size of a file, as parts (soundfont.parts, a list of addresses) that
  // joined in order are the file. A page that lists parts also gives the whole file's length
  // (soundfont.bytes) and its SHA-256 (soundfont.sha256, in hex); both are checked after joining,
  // so a missing, cut or swapped part is an error and never a wrong sound. (The SHA-256 check
  // needs a secure page: https, or localhost. Without one the length check is all there is.)
  async function loadSoundFont(sf = VISOND.soundfont) {
    const urls = sf.parts || [sf.url];
    const bufs = await Promise.all(urls.map(async (u) => {
      const r = await fetch(u);
      if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
      return r.arrayBuffer();
    }));
    let whole = bufs[0];
    if (bufs.length > 1) {
      const out = new Uint8Array(bufs.reduce((n, b) => n + b.byteLength, 0));
      let at = 0;
      for (const b of bufs) { out.set(new Uint8Array(b), at); at += b.byteLength; }
      whole = out.buffer;
    }
    if (sf.bytes && whole.byteLength !== sf.bytes)
      throw new Error(`${sf.name}: ${whole.byteLength} bytes arrived, ${sf.bytes} expected`);
    if (sf.sha256 && globalThis.crypto && crypto.subtle) {
      const hex = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", whole)),
                             (x) => x.toString(16).padStart(2, "0")).join("");
      if (hex !== sf.sha256) throw new Error(`${sf.name}: the parts do not join to the original file (SHA-256 differs)`);
    }
    return whole;
  }

  async function buildSynth(ctx) {
    await ctx.audioWorklet.addModule(PROCESSOR);
    const { WorkletSynthesizer } = await import("./vendor/spessasynth_lib/index.js");
    const synth = new WorkletSynthesizer(ctx);
    await synth.soundBankManager.addSoundBank(await loadSoundFont(), "main");
    await synth.isReady;
    return synth;
  }

  function applySettings(synth, c) {
    synth.setSystemParameter("monophonicRetrigger", c.retrig);
    synth.setSystemParameter("voiceCap", c.cap);
    synth.setSystemParameter("effectsEnabled", c.reverb);
    for (let i = 0; i <= nTracks(); i++) {
      const sniff = i === nTracks(), ch = sniff ? sniffChannel() : channelOf(i);
      synth.programChange(ch, sniff ? c.sniffProg : c.prog[i]);
      synth.controllerChange(ch, 72, c.ring);        // MIDI "release time": 64 = the instrument's own
    }
  }

  function note(synth, ch, pitch, velocity, at, seconds) {
    synth.noteOn(ch, pitch, velocity, { time: at });
    synth.noteOff(ch, pitch, { time: at + seconds });
  }

  async function initLive() {
    // made while handling the key press or click, as browsers require for sound
    const ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "interactive" });
    const synth = await buildSynth(ctx);
    const master = ctx.createGain();
    master.gain.value = 0;
    const lim = ctx.createDynamicsCompressor();     // catches peaks when many notes coincide
    lim.threshold.value = -6; lim.knee.value = 6; lim.ratio.value = 20;
    lim.attack.value = 0.002; lim.release.value = 0.1;
    synth.connect(master); master.connect(lim); lim.connect(ctx.destination);
    return { ctx, synth, master };
  }

  // ------------------------------------------------------------ playing
  function anchor(tH) {
    A = makeAnchor(state.t0, state.t1, layout.W, tH, S.ctx.currentTime, cfg.speed, TE * FS);
    next = lowerBound(ticks, Math.ceil(tH * FS));
    nextSniff = VISOND.sniff ? lowerBound(VISOND.sniff.times_s, tH) : 0;
  }
  const mine = () => A && state.t0 === A.own.t0 && state.t1 === A.own.t1 && layout.W === A.W;
  const grid = () => (playing && mine() && !A.fresh ? { T0: A.T0a, dT: A.dT, j0: A.k } : null);

  function schedule() {
    const { ctx, synth } = S, now = ctx.currentTime;
    const end = due(A, now, ticks, next, 1 / FS), seconds = cfg.len / 1000 / A.speed;
    for (let q = next; q < end; q++) {
      const row = rows[q], tr = VISOND.row_track[row], at = audioTime(A, ticks[q] / FS);
      if (cfg.on[tr] && at >= now - LATE_S) note(synth, channelOf(tr), map.pitch[row], VISOND.velocity, at, seconds);
    }
    next = end;
    const sn = VISOND.sniff;
    if (!sn) return;
    const send = due(A, now, sn.times_s, nextSniff, 1);
    for (let q = nextSniff; q < send; q++) {
      const at = audioTime(A, sn.times_s[q]);
      if (cfg.sniffOn && at >= now - LATE_S)
        note(synth, sniffChannel(), sniffPitch(cfg, sn.bins[q]), sn.velocity, at, sn.note_ms / 1000 / A.speed);
    }
    nextSniff = send;
  }

  function shiftCanvases() {
    const c = document.getElementById("gl");
    c.style.transform = shiftCss ? `translateX(${-shiftCss}px)` : "";
    c.style.clipPath = shiftCss ? `inset(0 0 0 ${shiftCss}px)` : "";
  }

  function tick() {
    if (!playing) return;
    raf = requestAnimationFrame(tick);
    const ctx = S.ctx;
    // the view was moved or zoomed: go on from its middle. Only the speed changed: from here.
    if (!mine()) anchor(0.5 * (state.t0 + state.t1));
    else if (cfg.speed !== A.speed) anchor(dataTime(A, ctx.currentTime));
    const l = ctx.outputLatency || ctx.baseLatency || 0;
    lat = lat < 0 ? l : lat + 0.05 * (l - lat);
    const heard = ctx.currentTime - lat, tNow = dataTime(A, heard), p = position(A, heard);
    if (tNow >= TE) { stop(); return; }
    const cellCss = state.block / layout.dpr;
    shiftCss = Math.floor(p.frac * state.block) / layout.dpr;
    head = { x: layout.x + (p.col - p.frac) * cellCss, t: tNow };
    VideoPanel.follow(tNow, cfg.speed);        // the video (if the session has one) plays on the playhead
    shiftCanvases();
    if (p.k !== A.k || A.fresh) {
      A.k = p.k; A.fresh = false;
      state.t0 = (A.T0a + p.k * A.dT) / FS; state.t1 = state.t0 + A.s;
      clampView();
      A.own = { t0: state.t0, t1: state.t1 };
      render();
    } else if (rendered !== viewKey()) render();
    else if (shiftCss !== drawn.shift || Math.abs(head.x - drawn.x) > 0.3) { drawOverlay(); Traces.draw(); }
    schedule();
    if (frames++ % 15 === 0) { updateStatus(); showNow(); }
  }

  function afterRender() { rendered = viewKey(); }

  async function start() {
    if (playing || loading) return;
    failed = "";
    try {
      if (!S) {
        loading = initLive(); syncUI(); updateStatus();
        S = await loading; loading = null;
      }
      clearTimeout(suspendTimer); clearTimeout(flushTimer);
      await S.ctx.resume();
    } catch (err) {
      loading = null; failed = err.message; console.error("sound:", err); syncUI(); updateStatus();
      return;
    }
    applySettings(S.synth, cfg);
    map = pitchMap(cfg);
    playing = true; lat = -1; frames = 0;
    anchor(state.t0 <= TS ? state.t0 : 0.5 * (state.t0 + state.t1));
    S.master.gain.cancelScheduledValues(S.ctx.currentTime);
    S.master.gain.setTargetAtTime(cfg.vol, S.ctx.currentTime, 0.02);
    syncUI();
    raf = requestAnimationFrame(tick);
  }

  function stop() {
    if (!playing) return;
    playing = false; cancelAnimationFrame(raf);
    const now = S.ctx.currentTime;
    S.master.gain.cancelScheduledValues(now); S.master.gain.setTargetAtTime(0, now, 0.03);
    S.synth.stopAll(true);
    // notes already handed over start within LOOK_S: silence them too, then rest the audio
    flushTimer = setTimeout(() => { if (!playing) S.synth.stopAll(true); }, (LOOK_S + 0.1) * 1000);
    suspendTimer = setTimeout(() => { if (!playing) S.ctx.suspend(); }, 700);
    shiftCss = 0; head = null; A = null;
    VideoPanel.unfollow();
    shiftCanvases(); syncUI(); showNow(); requestRender();
  }
  const toggle = () => (playing ? stop() : start());

  // ------------------------------------------------------------ drawing, status
  function drawHead(ctx) {
    if (!playing || !head) return;
    drawn = { x: head.x, shift: shiftCss };
    const { y: py, h: ph, x: px, w: pw } = layout;
    ctx.save();
    ctx.strokeStyle = THEME.head; ctx.fillStyle = THEME.strong; ctx.lineWidth = 1.5;
    // the line runs from the top of the lanes (they are above the units) to under the units
    ctx.beginPath(); ctx.moveTo(head.x, layout.traceH ? layout.traceY : py - 5); ctx.lineTo(head.x, py + ph + 5); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(head.x - 5, py - 9); ctx.lineTo(head.x + 5, py - 9); ctx.lineTo(head.x, py - 2);
    ctx.closePath(); ctx.fill();
    ctx.restore();       // (no mark on the overview strip: a ViSoND session has none)
  }

  const speedText = () => (SPEEDS.find(([v]) => Math.abs(v - cfg.speed) < 1e-3) || [0, `${cfg.speed} × real time`])[1];
  function status() {
    if (loading) return ` · loading instruments (${VISOND.soundfont.name})`;
    if (failed) return ` · sound could not start: ${failed}`;
    if (!playing) return "";
    return ` · playing at ${speedText()} · ${S.synth.voiceCount} sounds now`;
  }
  function showNow() {
    const el = document.getElementById("vnow");
    if (!el) return;
    const m = pitchMap(cfg);
    el.textContent = `${m.notes} notes, ${noteName(m.low)} to ${noteName(m.high)}` +
      (m.fewer ? " (this scale has no more pitches)" : "") +
      (m.moved ? " (lowest note moved down so they fit)" : "") +
      (playing ? ` · sounds playing now: ${S.synth.voiceCount} of at most ${cfg.cap}` : "");
  }

  // ------------------------------------------------------------ controls
  function changed() {
    if (S) applySettings(S.synth, cfg);
    if (S && playing) S.master.gain.setTargetAtTime(cfg.vol, S.ctx.currentTime, 0.02);
    map = pitchMap(cfg);
    showNow(); scheduleHash();
  }

  function syncUI() {
    const b = document.getElementById("sonify");
    if (!b) return;
    b.textContent = loading ? "Loading…" : playing ? "Stop" : "Play";
    for (const el of document.querySelectorAll("#vsound [data-key], #bar [data-key]")) {
      const key = el.dataset.key, i = el.dataset.i;
      const v = i === undefined ? cfg[key] : cfg[key][+i];
      if (el.type === "checkbox") el.checked = !!v;
      else el.value = key === "speed" ? String(SPEEDS.reduce((a, s) => Math.abs(s[0] - v) < Math.abs(a - v) ? s[0] : a, SPEEDS[0][0])) : String(v);
    }
    showNow();
  }

  function setup() {
    cfg.on = Array(nTracks()).fill(true);
    cfg.prog = Array(nTracks()).fill(0);
    cfg.notes = VISOND.default_notes;
    cfg.len = VISOND.note_ms;
    readSettings(pendingHash);

    const btn = document.getElementById("sonify");
    btn.title = "Play the midimatrix: the picture scrolls under a line and each spike plays a note (S or space)";
    btn.addEventListener("click", () => { btn.blur(); toggle(); });
    const gear = document.createElement("button");
    gear.textContent = "Sound settings";
    btn.after(gear);
    const panel = document.createElement("div");
    panel.id = "vsound";
    document.body.appendChild(panel);
    gear.addEventListener("click", () => {
      gear.blur();
      panel.style.display = panel.style.display === "block" ? "none" : "block";
    });
    panel.style.display = "block";       // open when the page opens (Matt, 2026-12-03); the button closes and opens it

    const row = (label, ...els) => {
      const r = document.createElement("div"); r.className = "vrow";
      const l = document.createElement("span"); l.textContent = label; r.appendChild(l);
      els.forEach((e) => r.appendChild(e)); panel.appendChild(r); return r;
    };
    const head2 = (text) => { const h = document.createElement("b"); h.textContent = text; panel.appendChild(h); };
    const bind = (el, key, i, read) => {
      el.dataset.key = key; if (i !== undefined) el.dataset.i = i;
      el.addEventListener(el.type === "range" ? "input" : "change", () => {
        const v = read(el);
        if (v !== null) { if (i === undefined) cfg[key] = v; else cfg[key][i] = v; }
        if (el.type !== "range") el.blur();
        changed(); syncUI();
      });
      return el;
    };
    const select = (entries, key, i, read) => {
      const s = document.createElement("select");
      for (const [v, t] of entries) { const o = document.createElement("option"); o.value = v; o.textContent = t; s.appendChild(o); }
      return bind(s, key, i, read);
    };
    const number = (key, lo, hi, step) => {
      const n = document.createElement("input"); n.type = "number"; n.min = lo; n.max = hi; n.step = step;
      return bind(n, key, undefined, (e) => { const x = parseFloat(e.value); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : null; });
    };
    const range = (key, lo, hi, step) => {
      const n = document.createElement("input"); n.type = "range"; n.min = lo; n.max = hi; n.step = step;
      return bind(n, key, undefined, (e) => +e.value);
    };
    const box = (key, i) => {
      const c = document.createElement("input"); c.type = "checkbox";
      return bind(c, key, i, (e) => e.checked);
    };
    const instruments = VISOND.soundfont.presets.map(([p, n]) => [p, n]);

    // Speed: in the bar next to Play, where it is in reach while playing. It takes effect at once.
    const speed = document.createElement("label");
    speed.title = "How fast the picture scrolls and the notes play, compared with real time. Changes at once, while playing.";
    speed.append("Speed ", select(SPEEDS, "speed", undefined, (e) => +e.value));
    gear.after(speed);

    head2("Playing");
    row("Volume", range("vol", 0, 1.5, 0.05));
    head2("Pitch");
    row("Scale", select(Object.keys(VISOND.ladders).map((s) => [s, s]), "scale", undefined, (e) => e.value));
    row("Key", select(ROOTS.map((r) => [r, r]), "root", undefined, (e) => e.value));
    row("Notes", number("notes", 1, VISOND.n_units, 1));
    row("Lowest note", select(Array.from({ length: 85 }, (_, i) => [i + 12, noteName(i + 12)]), "low", undefined, (e) => +e.value));
    const now = document.createElement("div"); now.id = "vnow"; panel.appendChild(now);
    head2("Spikes");
    for (let i = 0; i < nTracks(); i++)
      row(`Track ${i + 1} (${VISOND.tracks[i].units} units)`, box("on", i), select(instruments, "prog", i, (e) => +e.value));
    if (VISOND.sniff) {
      head2("Sniffs");
      row("Instrument", box("sniffOn"), select(instruments, "sniffProg", undefined, (e) => +e.value));
      row("Lowest note", select(Array.from({ length: 85 }, (_, i) => [i + 12, noteName(i + 12)]), "sniffLow", undefined, (e) => +e.value));
    }
    head2("Notes and ringing");
    row("Note length (ms of recording)", number("len", 1, 2000, 1));
    row("Ring (64 = instrument's own)", range("ring", 0, 127, 1));
    row("A new note cuts the same note", box("retrig"));
    row("Most sounds at once", number("cap", 16, 2000, 1));
    row("Reverb", box("reverb"));

    document.addEventListener("visibilitychange", () => { if (document.hidden) stop(); });
    map = pitchMap(cfg);
    syncUI();
  }

  // ------------------------------------------------------------ the address
  const KEYS = ["speed", "vol", "scale", "root", "notes", "low", "len", "ring", "retrig", "cap",
                "reverb", "sniffOn", "sniffProg", "sniffLow"];
  let pendingHash = null;
  function toHash(p) {
    for (const k of KEYS) p.set("v" + k, typeof cfg[k] === "boolean" ? +cfg[k] : cfg[k]);
    p.set("von", cfg.on.map((x) => +x).join(""));
    p.set("vprog", cfg.prog.join("."));
  }
  function fromHash(p) { pendingHash = p; }     // read in setup(), once the session's defaults are set
  function readSettings(p) {
    if (!p) return;
    const num = (k, lo, hi) => { const x = parseFloat(p.get("v" + k)); if (x >= lo && x <= hi) cfg[k] = x; };
    num("speed", 0.01, 10); num("vol", 0, 1.5); num("notes", 1, VISOND.n_units); num("low", 12, 96);
    num("len", 1, 2000); num("ring", 0, 127); num("cap", 16, 2000); num("sniffProg", 0, 127);
    num("sniffLow", 12, 96);
    if (Object.hasOwn(VISOND.ladders, p.get("vscale") || "")) cfg.scale = p.get("vscale");
    if (ROOTS.includes(p.get("vroot"))) cfg.root = p.get("vroot");
    for (const k of ["retrig", "reverb", "sniffOn"]) if (p.has("v" + k)) cfg[k] = p.get("v" + k) === "1";
    const on = p.get("von") || "";
    if (on.length === cfg.on.length) cfg.on = [...on].map((c) => c === "1");
    const pr = (p.get("vprog") || "").split(".").map(Number);
    if (pr.length === cfg.prog.length && pr.every((x) => x >= 0 && x < 128)) cfg.prog = pr;
  }

  // ------------------------------------------------------------ self-test (?sonifytest=1)
  // Plays nothing aloud: audio is rendered into memory.
  async function test() {
    const checks = [], ok = (name, pass, detail = "") => checks.push({ name, pass: !!pass, detail: String(detail) });
    const n = VISOND.n_units;
    let sorted = true;
    for (let i = 1; i < ticks.length; i++) if (ticks[i] < ticks[i - 1]) sorted = false;
    ok("spikes are in time order", sorted, ticks.length);
    ok("a track for every row", VISOND.row_track.length === n && N === n, `${N} rows`);

    for (const c of VISOND.checks) {
      const m = pitchMap({ ...cfg, scale: c.scale, root: c.root, notes: c.notes, low: c.low });
      ok(`pitches equal visond.py's: ${c.scale}, ${c.root}, ${c.notes} notes from ${c.low}`,
         !m.moved && !m.fewer && c.pitch_by_row.every((p, r) => m.pitch[r] === p));
    }
    {
      let bad = 0, tried = 0;
      for (const scale of Object.keys(VISOND.ladders)) for (const notes of [1, 7, 15, n]) for (const low of [12, 48, 96]) {
        const m = pitchMap({ ...cfg, scale, root: "A", notes, low });
        tried++;
        if (m.pitch.length !== n || [...m.pitch].some((p) => !(p >= 0 && p <= 127))) bad++;
        for (let r = 1; r < n; r++) if (m.pitch[r] > m.pitch[r - 1]) { bad++; break; }
      }
      ok("every scale and note count: pitches 0 to 127, never rising down the picture", bad === 0, `${bad} of ${tried} bad`);
    }

    const sim = (name, t0, span, W, speed, stalls) => {
      const a = makeAnchor(t0, t0 + span, W, t0 + span / 2, 0, speed, TE * FS);
      const seen = new Map(), bad = [];
      let i = lowerBound(ticks, Math.ceil(a.tH * FS)), first = i, t = 0;
      const until = Math.min(a.tH + 4, TE - 0.5), stopAt = audioTime(a, until);
      for (let s = 0; t < stopAt; s++) {
        t += stalls && s % 97 === 50 ? 0.1 : 1 / 60;
        const j = due(a, t, ticks, i, 1 / FS);
        for (let q = i; q < j; q++) {
          const at = audioTime(a, ticks[q] / FS);
          if (seen.has(q)) bad.push("twice");
          if (at < t - 1e-9 && q !== first) bad.push(`late by ${t - at}`);
          const p = position(a, at);
          if (Math.abs(Math.floor(p.P + 1e-6) - Math.floor((ticks[q] - a.T0a) / a.dT + 1e-6)) > 0) bad.push("line elsewhere");
          seen.set(q, at);
        }
        i = j;
      }
      const last = lowerBound(ticks, Math.ceil(until * FS));
      let missing = 0;
      for (let q = first; q < last; q++) if (!seen.has(q)) missing++;
      ok(`timing: ${name}`, !bad.length && !missing && seen.size >= last - first && last > first,
         `${seen.size} notes, ${missing} missing` + (bad.length ? "; " + bad.slice(0, 3).join(", ") : ""));
    };
    sim("3 s window at 1/3 speed", TS + 20, 3, 700, 1 / 3, false);
    sim("the same with stalled frames", TS + 20, 3, 700, 1 / 3, true);
    sim("whole session at real time", TS, TE - TS, 700, 1, false);

    // an instrument file given in parts: joined in order it is the file, and a wrong part is refused
    {
      const bytes = Uint8Array.from({ length: 100003 }, (_, i) => (i * 7919 + (i >> 5)) & 255);
      const hex = async (u8) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", u8)), (x) => x.toString(16).padStart(2, "0")).join("");
      const cuts = [0, 40000, 70001, 100003], urls = [];
      for (let i = 0; i < 3; i++) urls.push(URL.createObjectURL(new Blob([bytes.slice(cuts[i], cuts[i + 1])])));
      const sf = { name: "made-up", parts: urls, bytes: bytes.length, sha256: await hex(bytes) };
      const fails = async (s) => { try { await loadSoundFont(s); return false; } catch (e) { return true; } };
      let same = false;
      try { same = (await hex(new Uint8Array(await loadSoundFont(sf)))) === sf.sha256; } catch (e) { same = false; }
      ok("instrument in parts: the parts join to the original bytes", same);
      const wrong = await fails({ ...sf, sha256: "0".repeat(64) }), short = await fails({ ...sf, bytes: bytes.length + 1 });
      const swapped = await fails({ ...sf, parts: [urls[1], urls[0], urls[2]] }), gone = await fails({ ...sf, parts: [urls[0], "no-such-part"] });
      ok("instrument in parts: a wrong fingerprint, wrong length, swapped parts or a missing part is refused", wrong && short && swapped && gone,
         `fingerprint ${wrong}, length ${short}, swapped ${swapped}, missing ${gone}`);
      urls.forEach((u) => URL.revokeObjectURL(u));
    }

    // the instrument, rendered into memory
    const sr = 44100;
    const render_ = async (seconds, c, notes, after) => {
      const oc = new OfflineAudioContext(2, Math.round(seconds * sr), sr);
      const synth = await buildSynth(oc);
      synth.connect(oc.destination);
      applySettings(synth, c);
      if (after) after(synth);
      for (const [ch, pitch, at, len] of notes) note(synth, ch, pitch, 100, at, len);
      await synth.getSnapshot();                  // everything sent has reached the instrument
      return (await oc.startRendering()).getChannelData(0);
    };
    try {
      // one render: three timed notes; then the same note struck 30 times, 40 ms apart, on a
      // channel that does not cut it (3.0 s on) and on one that does (6.0 s on)
      const dry = { ...cfg, reverb: false, retrig: false, ring: 64, cap: 350, prog: cfg.prog.map(() => 0), sniffProg: 118 };
      const at = [0.5, 1.3, 2.1];
      const struck = (ch, t0) => Array.from({ length: 30 }, (_, i) => [ch, 64, t0 + 0.04 * i, 0.01]);
      const x = await render_(7.6, dry,
        [[0, 60, at[0], 0.01], [0, 72, at[1], 0.01], [sniffChannel(), 48, at[2], 0.01], ...struck(0, 3.0), ...struck(1, 6.0)],
        (synth) => synth.midiChannels[1].setSystemParameter("monophonicRetrigger", true));
      const peak = (a, b) => { let m = 0; for (let i = Math.round(a * sr); i < Math.round(b * sr); i++) m = Math.max(m, Math.abs(x[i])); return m; };
      ok("instrument: silent before the first note", peak(0, 0.499) < 1e-4, peak(0, 0.499).toExponential(1));
      const onset = (t, thr) => { for (let i = Math.round((t - 0.001) * sr); i < x.length; i++) if (Math.abs(x[i]) > thr) return i / sr; return Infinity; };
      const d0 = onset(at[0], 1e-3) - at[0];
      ok("instrument: the first piano note starts on time", d0 > -0.001 && d0 < 0.02, `${(1000 * d0).toFixed(1)} ms after`);
      for (const [name, t] of [["second piano note", at[1]], ["drum note", at[2]]]) {
        const before = peak(t - 0.03, t - 0.001), after = peak(t, t + 0.03);
        ok(`instrument: the ${name} is heard from its time on`, after > 2 * before && after > 1e-3,
           `${before.toExponential(1)} before, ${after.toExponential(1)} after`);
      }
      const rms = (a, b) => { let s = 0, m = 0; for (let i = Math.round(a * sr); i < Math.round(b * sr); i++, m++) s += x[i] * x[i]; return Math.sqrt(s / m); };
      const off = rms(3.6, 4.1), on = rms(6.6, 7.1);
      ok("instrument: a new note cutting the same note makes repeated notes quieter", on < 0.9 * off && on > 0,
         `${on.toExponential(2)} with, ${off.toExponential(2)} without`);
    } catch (err) {
      ok("instrument: renders", false, err.message);
    }
    const out = { passed: checks.filter((c) => c.pass).length, total: checks.length, checks };
    window.__sonifyTest = out;
    console.log(JSON.stringify(out, null, 1));
    return out;
  }

  // The note a sniff in rate bin `bin` plays under the current settings, for the lane's readout;
  // null when sniffs are switched off.
  const sniffNote = (bin) => (cfg.sniffOn ? noteName(sniffPitch(cfg, bin)) : null);

  return { setup, toggle, start, stop, afterRender, grid, drawHead, status, toHash, fromHash, test, sniffNote,
           get playing() { return playing; }, get shiftCss() { return shiftCss; },
           get headX() { return playing && head ? head.x : null; },
           get headT() { return playing && head ? head.t : null; },      // the playhead's recording time, as last computed
           // the playhead's recording time right now, from the audio clock (not the last frame's); for tests
           get nowT() { return playing && A && S ? dataTime(A, S.ctx.currentTime - Math.max(0, lat)) : null; },
           get debug() { return { cfg, A, next, nextSniff, S, map }; } };
})();

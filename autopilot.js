// PolyTrack autopilot mod — page side.
// Features: autopilot (drive with the #1 run's inputs), learn mode (shows the #1 run's next inputs),
// hand-over at a checkpoint, slow motion, live gap to #1, checkpoint splits, rebindable hotkeys.
// Any run that used autopilot, learn mode or slow motion is "assisted": never uploaded, never saved as a record.
(() => {
  const VER = "__GAME_VERSION__";                       // filled in by patch.js
  const API = "https://vps.kodub.com/__API_PATH__";      // filled in by patch.js, e.g. "v6/"
  const LS = "apmod.";

  // ---------------- settings ----------------
  const ACTIONS = [
    ["drive", "Autopilot on/off", ["KeyO", "KeyP"]],
    ["learn", "Learn mode on/off", ["KeyO", "KeyL"]],
    ["handover", "Hand over at checkpoint (cycle)", ["KeyO", "KeyH"]],
    ["slowmo", "Slow motion (1× / 0.5× / 0.25×)", ["KeyO", "KeyS"]],
    ["gap", "Show/hide live gap", ["KeyO", "KeyG"]],
    ["splits", "Show/hide splits", ["KeyO", "KeyT"]],
    ["settings", "Open this menu", ["KeyO", "KeyM"]],
  ];
  const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(LS + k)); return v ?? d; } catch { return d; } };
  const save = (k, v) => localStorage.setItem(LS + k, JSON.stringify(v));
  let binds = Object.assign(Object.fromEntries(ACTIONS.map(([a, , k]) => [a, k])), load("binds", {}));
  const keyName = (c) => c.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Arrow/, "");
  const comboName = (keys) => "Ctrl+" + keys.map(keyName).join("+");

  // ---------------- state ----------------
  const st = {
    mode: "off",          // off | drive | learn
    handoverCp: null,     // null = drive whole run
    speed: 1,
    showGap: load("showGap", true),
    pinSplits: load("pinSplits", false),
    carId: null, trackId: null, worker: null,
    top: null,            // {nickname, time, frames}
    ref: null,            // {checkpoints, cpFrames, finish} from worker
    run: [],              // [{index, frames, refFrames}]
    finish: null,
  };
  const cache = new Map();
  const hooked = new WeakSet();
  window.__apUsed = false;

  const assisted = () => st.mode !== "off" || st.speed !== 1;
  const markAssist = () => { if (assisted()) window.__apUsed = true; };
  const fmt = (frames) => (frames / 1000).toFixed(3);
  const fmtGap = (s) => (s > 0 ? "+" : s < 0 ? "−" : "±") + Math.abs(s).toFixed(3);

  // ---------------- DOM ----------------
  const css = document.createElement("style");
  css.textContent = `
  .apm{position:fixed;z-index:99999;font:15px/1.35 sans-serif;color:#fff;pointer-events:none}
  .apm-box{background:rgba(0,0,0,.6);border-radius:6px;padding:8px 12px}
  #apm-toast{top:16px;left:50%;transform:translateX(-50%);transition:opacity .3s;max-width:80vw;text-align:center}
  #apm-gap{top:16px;right:16px;text-align:right;min-width:120px}
  #apm-gap b{font-size:26px;display:block;font-variant-numeric:tabular-nums}
  #apm-gap .a{color:#5f5}#apm-gap .b{color:#f66}#apm-gap small{opacity:.75}
  #apm-hint{bottom:90px;left:50%;transform:translateX(-50%);display:grid;grid-template:repeat(2,44px)/repeat(3,44px);gap:4px}
  #apm-hint div{background:rgba(0,0,0,.5);border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:24px;opacity:.35}
  #apm-hint div.on{background:#2a8;opacity:1}
  #apm-splits{top:16px;left:16px}
  #apm-splits table{border-collapse:collapse;font-variant-numeric:tabular-nums}
  #apm-splits td,#apm-splits th{padding:1px 8px;text-align:right}#apm-splits th{opacity:.7;font-weight:normal}
  #apm-splits .a{color:#5f5}#apm-splits .b{color:#f66}
  #apm-menu{inset:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.5);pointer-events:auto}
  #apm-menu .apm-box{min-width:420px;padding:16px 20px}
  #apm-menu h3{margin:0 0 10px}#apm-menu table{width:100%;border-collapse:collapse}
  #apm-menu td{padding:5px 4px}#apm-menu button{font:inherit;padding:3px 10px;cursor:pointer}
  #apm-menu .k{font-family:monospace;background:rgba(255,255,255,.12);padding:2px 6px;border-radius:4px}
  #apm-menu .row{display:flex;justify-content:space-between;margin-top:12px}`;
  const el = (id, cls = "apm apm-box") => { const d = document.createElement("div"); d.id = id; d.className = cls; d.style.display = "none"; return d; };
  const toastEl = el("apm-toast"), gapEl = el("apm-gap"), hintEl = el("apm-hint", "apm"), splitsEl = el("apm-splits"), menuEl = el("apm-menu", "apm");
  hintEl.innerHTML = '<span></span><div data-k="up">↑</div><span></span><div data-k="left">←</div><div data-k="down">↓</div><div data-k="right">→</div>';
  function mount() {
    document.head.appendChild(css);
    for (const e of [toastEl, gapEl, hintEl, splitsEl, menuEl]) document.body.appendChild(e);
  }
  document.body ? mount() : addEventListener("DOMContentLoaded", mount);

  let toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg; toastEl.style.display = ""; toastEl.style.opacity = "1";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastEl.style.opacity = "0"), 3500);
  }

  // ---------------- top run ----------------
  async function getJSON(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  }
  async function getTopRun(trackId) {
    if (cache.has(trackId)) return cache.get(trackId);
    const lb = await getJSON(`${API}leaderboard?version=${VER}&trackId=${trackId}&skip=0&amount=1&onlyVerified=true`);
    const top = lb && Array.isArray(lb.entries) ? lb.entries[0] : null;
    let run = null;
    if (top) {
      const recs = await getJSON(`${API}recordings?version=${VER}&ids=${top.id}`);
      const rec = Array.isArray(recs) ? recs[0] : null;
      if (rec && typeof rec.recording === "string") run = { recording: rec.recording, nickname: top.nickname, frames: top.frames };
    }
    cache.set(trackId, run);
    return run;
  }

  const post = (msg) => st.worker && st.worker.postMessage(msg);
  const sendCfg = () => post({ messageType: "__apCfg", mode: st.mode, handoverCp: st.handoverCp, speed: st.speed, hud: st.showGap || st.mode === "learn" });

  let topFailed = false;
  async function loadRef() {
    const { trackId, carId } = st;
    if (!trackId) return;
    try {
      const run = await getTopRun(trackId);
      if (st.carId !== carId) return;
      st.top = run;
      if (!run) { if (st.mode !== "off") toast("No leaderboard runs for this track"); return; }
      post({ messageType: "__apRef", carId, recording: run.recording });
    } catch (err) {
      if (!topFailed || st.mode !== "off") toast("Couldn't load the #1 run (" + err.message + ")");
      topFailed = true;
    }
  }

  // ---------------- worker messages ----------------
  function onWorker(ev) {
    const d = ev.data;
    if (!d || typeof d.messageType !== "string" || !d.messageType.startsWith("__ap") || d.carId !== st.carId) return;
    if (d.messageType === "__apRefReady") {
      st.ref = d.ok ? d : null;
      if (!d.ok) { toast("Couldn't simulate the #1 run on this track"); return; }
      if (st.mode === "drive") toast(`Autopilot ready: following #1 ${st.top.nickname} (${fmt(st.top.frames)}s). Press a drive key to start.`);
      if (st.mode === "learn") toast(`Learn mode: showing #1 ${st.top.nickname}'s inputs`);
      renderSplits();
    } else if (d.messageType === "__apHud") {
      renderGap(d);
      renderHint(d.hint);
    } else if (d.messageType === "__apEvent") {
      if (d.type === "cp") { st.run.push(d); renderSplits(); }
      else if (d.type === "finish") { st.finish = d; onFinish(); }
      else if (d.type === "handover") toast("Autopilot handed over — you're driving");
    }
  }

  // ---------------- HUD ----------------
  function renderGap(d) {
    if (!st.showGap || !st.top) { gapEl.style.display = "none"; return; }
    gapEl.style.display = "";
    const offLine = d.off > 25;
    gapEl.innerHTML = offLine
      ? `<b>—</b><small>off the #1 line</small>`
      : `<b class="${d.gap <= 0 ? "a" : "b"}">${fmtGap(d.gap)}</b><small>vs #1 ${escapeHtml(st.top.nickname)}</small>`;
  }
  function renderHint(h) {
    if (st.mode !== "learn" || !h) { hintEl.style.display = "none"; return; }
    hintEl.style.display = "";
    for (const div of hintEl.querySelectorAll("div")) div.classList.toggle("on", !!h[div.dataset.k]);
  }
  const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  let splitsTimer = null;
  function renderSplits(forceShow) {
    const best = st.trackId ? load("best." + st.trackId, null) : null;
    const n = Math.max(st.ref ? st.ref.checkpoints : 0, st.run.length, best ? best.cps.length : 0);
    const rows = [];
    for (let i = 0; i <= n; i++) {
      const isFin = i === n;
      const you = isFin ? st.finish?.frames : st.run[i]?.frames;
      const mine = isFin ? best?.finish : best?.cps[i];
      const top = isFin ? st.ref?.finish : st.ref?.cpFrames[i];
      if (you == null && mine == null && top == null) continue;
      const d = you != null && top != null ? (you - top) / 1000 : null;
      rows.push(`<tr><td>${isFin ? "Finish" : "CP " + (i + 1)}</td><td>${you != null ? fmt(you) : "—"}</td><td>${mine != null ? fmt(mine) : "—"}</td><td>${top != null ? fmt(top) : "—"}</td>` +
        `<td class="${d == null ? "" : d <= 0 ? "a" : "b"}">${d == null ? "" : fmtGap(d)}</td></tr>`);
    }
    splitsEl.innerHTML = `<table><tr><th></th><th>You</th><th>Your best</th><th>#1</th><th>Δ #1</th></tr>${rows.join("")}</table>` +
      (window.__apUsed ? `<small style="opacity:.7">assisted run — not saved</small>` : "");
    const visible = rows.length > 0 && (st.pinSplits || forceShow);
    if (forceShow) { clearTimeout(splitsTimer); splitsTimer = setTimeout(() => { splitsTimer = null; if (!st.pinSplits) splitsEl.style.display = "none"; }, 10000); }
    if (visible) splitsEl.style.display = "";
    else if (!st.pinSplits && !splitsTimer) splitsEl.style.display = "none";
  }

  function onFinish() {
    if (!window.__apUsed && st.trackId) {
      const best = load("best." + st.trackId, null);
      if (!best || st.finish.frames < best.finish) save("best." + st.trackId, { finish: st.finish.frames, cps: st.run.map((r) => r.frames) });
    }
    renderSplits(true);
  }

  // ---------------- game hook ----------------
  window.__apOnCreate = (isPlayer, carId, track, worker) => {
    if (!isPlayer) return;
    Object.assign(st, { carId, worker, ref: null, run: [], finish: null });
    try { st.trackId = track.getId(); } catch { st.trackId = null; }
    if (!hooked.has(worker)) { hooked.add(worker); worker.addEventListener("message", onWorker); }
    window.__apUsed = assisted();
    clearTimeout(splitsTimer); splitsTimer = null;
    gapEl.style.display = "none"; hintEl.style.display = "none";
    renderSplits();
    sendCfg();
    loadRef();
  };

  // ---------------- actions ----------------
  const needRace = () => { if (!st.carId && st.carId !== 0) { toast("Start a race first"); return true; } return false; };
  const act = {
    drive() {
      if (needRace()) return;
      st.mode = st.mode === "drive" ? "off" : "drive";
      markAssist(); sendCfg();
      if (st.mode === "drive") toast(st.ref ? `Autopilot ON: following #1 ${st.top.nickname} (${fmt(st.top.frames)}s). Restart the race if you'd already started.` : "Autopilot ON: loading the #1 run…");
      else toast("Autopilot OFF: you're driving (this run won't be saved)");
      if (!st.ref) loadRef();
    },
    learn() {
      if (needRace()) return;
      st.mode = st.mode === "learn" ? "off" : "learn";
      markAssist(); sendCfg();
      toast(st.mode === "learn" ? "Learn mode ON: arrows show the #1 run's next inputs" : "Learn mode OFF");
      if (st.mode !== "learn") hintEl.style.display = "none";
      if (!st.ref) loadRef();
    },
    handover() {
      const n = st.ref ? st.ref.checkpoints : 0;
      if (!n) { toast("Hand-over needs the #1 run loaded on a track with checkpoints"); return; }
      st.handoverCp = st.handoverCp == null ? 1 : st.handoverCp >= n ? null : st.handoverCp + 1;
      sendCfg();
      toast(st.handoverCp == null ? "Autopilot drives the whole run" : `Autopilot hands over after checkpoint ${st.handoverCp} of ${n}`);
    },
    slowmo() {
      st.speed = st.speed === 1 ? 0.5 : st.speed === 0.5 ? 0.25 : 1;
      markAssist(); sendCfg();
      toast(st.speed === 1 ? "Normal speed" : `Slow motion ${st.speed}× (this run won't be saved)`);
    },
    gap() {
      st.showGap = !st.showGap; save("showGap", st.showGap); sendCfg();
      if (!st.showGap) gapEl.style.display = "none";
      toast(st.showGap ? "Live gap ON" : "Live gap OFF");
    },
    splits() {
      st.pinSplits = !st.pinSplits; save("pinSplits", st.pinSplits);
      if (!st.pinSplits) { splitsEl.style.display = "none"; clearTimeout(splitsTimer); splitsTimer = null; }
      renderSplits();
      toast(st.pinSplits ? "Splits pinned" : "Splits hidden (still shown after you finish)");
    },
    settings() { openMenu(); },
  };

  // ---------------- settings menu ----------------
  let capturing = null; // action being rebound
  function openMenu() {
    menuEl.style.display = "";
    const rows = ACTIONS.map(([a, label]) =>
      `<tr><td>${label}</td><td><span class="k">${capturing === a ? "press Ctrl + keys…" : comboName(binds[a])}</span></td>` +
      `<td><button data-a="${a}">Change</button></td></tr>`).join("");
    menuEl.innerHTML = `<div class="apm-box"><h3>Autopilot mod — hotkeys</h3><table>${rows}</table>` +
      `<div class="row"><button data-reset>Reset to defaults</button><button data-close>Close (Esc)</button></div>` +
      `<p style="opacity:.7;margin:10px 0 0;font-size:13px">Hold Ctrl and press one or two keys. Assisted runs are never uploaded or saved.</p></div>`;
  }
  const closeMenu = () => { capturing = null; menuEl.style.display = "none"; };
  menuEl.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) { if (e.target === menuEl) closeMenu(); return; }
    if (b.dataset.a) capturing = b.dataset.a;
    if ("reset" in b.dataset) { binds = Object.fromEntries(ACTIONS.map(([a, , k]) => [a, k])); save("binds", binds); }
    if ("close" in b.dataset) return closeMenu();
    openMenu();
  });
  const menuOpen = () => menuEl.style.display !== "none";

  // ---------------- keyboard ----------------
  const held = new Set();
  const isMod = (c) => /^(Control|Shift|Alt|Meta)/.test(c);
  let capSet = null;
  addEventListener("keydown", (e) => {
    held.add(e.code);
    if (menuOpen()) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.code === "Escape") return closeMenu();
      if (capturing && e.ctrlKey && !isMod(e.code)) capSet = [...held].filter((c) => !isMod(c)).slice(0, 2);
      return;
    }
    if (!e.ctrlKey) return;
    const used = Object.values(binds).some((k) => k.includes(e.code));
    if (!used) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.repeat) return;
    const down = [...held].filter((c) => !isMod(c));
    for (const [a, keys] of Object.entries(binds))
      if (keys.includes(e.code) && keys.length === down.length && keys.every((k) => held.has(k))) { act[a](); break; }
  }, true);
  addEventListener("keyup", (e) => {
    held.delete(e.code);
    if (menuOpen()) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (capturing && capSet && capSet.length) {
        const clash = Object.entries(binds).find(([a, k]) => a !== capturing && k.join() === capSet.join());
        if (clash) toast(`${comboName(capSet)} is already used`);
        else { binds[capturing] = capSet; save("binds", binds); }
        capturing = null; capSet = null; openMenu();
      }
    }
  }, true);
  addEventListener("blur", () => held.clear());
})();

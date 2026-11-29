// PolyTrack autopilot mod (simple version)
//   Ctrl+O+P  autopilot: drives your car with the #1 verified run's inputs for the current track.
//             Physics is deterministic, so a run driven from the start finishes with exactly that time.
//   Ctrl+O+L  your own leaderboard for the current track (saved on this computer, starts empty).
// Runs that used the autopilot are never uploaded and never added to your leaderboard.
(() => {
  const VER = "__GAME_VERSION__";                  // filled in by patch.js
  const API = "https://vps.kodub.com/__API_PATH__"; // filled in by patch.js, e.g. "v6/"
  const LB_SIZE = 10;
  const st = { armed: false, carId: null, trackId: null, worker: null };
  const cache = new Map(); // trackId -> {recording, nickname, frames} | null
  window.__apUsed = false;

  // ---------- UI ----------
  const css = document.createElement("style");
  css.textContent = `
  #apm-toast{position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:99999;background:rgba(0,0,0,.75);color:#fff;
    font:16px sans-serif;padding:10px 16px;border-radius:6px;pointer-events:none;transition:opacity .3s;max-width:80vw;text-align:center;opacity:0}
  #apm-lb{position:fixed;inset:0;z-index:99998;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.55);font:15px sans-serif;color:#fff}
  #apm-lb .box{background:#1b1f2a;border-radius:10px;padding:18px 22px;min-width:360px;box-shadow:0 10px 40px rgba(0,0,0,.5)}
  #apm-lb h3{margin:0 0 4px;font-size:18px}#apm-lb small{opacity:.65}
  #apm-lb table{width:100%;border-collapse:collapse;margin:12px 0;font-variant-numeric:tabular-nums}
  #apm-lb td{padding:5px 6px;border-top:1px solid rgba(255,255,255,.08)}#apm-lb td.r{text-align:right}
  #apm-lb tr.new td{color:#7dffa0}
  #apm-lb .row{display:flex;justify-content:space-between;gap:10px}
  #apm-lb button{font:inherit;padding:6px 12px;border-radius:6px;border:0;cursor:pointer;background:#2e3546;color:#fff}
  #apm-lb button.danger{background:#5a2330}`;
  const toastEl = document.createElement("div"); toastEl.id = "apm-toast";
  const lbEl = document.createElement("div"); lbEl.id = "apm-lb";
  const mount = () => { document.head.appendChild(css); document.body.append(toastEl, lbEl); };
  document.body ? mount() : addEventListener("DOMContentLoaded", mount);

  let toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg; toastEl.style.opacity = "1";
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (toastEl.style.opacity = "0"), 3500);
  }
  const fmt = (frames) => { const ms = Math.round(frames); return `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`; };

  // ---------- your own leaderboard ----------
  const lbKey = (id) => "apmod.lb." + id;
  const getLb = (id) => { try { return JSON.parse(localStorage.getItem(lbKey(id))) || []; } catch { return []; } };
  const setLb = (id, lb) => localStorage.setItem(lbKey(id), JSON.stringify(lb));

  let lastAdded = null;
  function addRun(trackId, frames) {
    const lb = getLb(trackId);
    const entry = { frames, date: Date.now() };
    lb.push(entry);
    lb.sort((a, b) => a.frames - b.frames);
    const top = lb.slice(0, LB_SIZE);
    setLb(trackId, top);
    lastAdded = entry.date;
    const rank = top.findIndex((e) => e.date === entry.date) + 1;
    if (rank === 1) toast(`New best on your leaderboard: ${fmt(frames)}`);
    else if (rank > 0) toast(`${fmt(frames)} — #${rank} on your leaderboard`);
    else toast(`${fmt(frames)} — not in your top ${LB_SIZE}`);
  }

  function showLb() {
    if (!st.trackId) { toast("Start a race first, then press Ctrl+O+L"); return; }
    const lb = getLb(st.trackId);
    const rows = lb.length
      ? lb.map((e, i) => `<tr class="${e.date === lastAdded ? "new" : ""}"><td>#${i + 1}</td><td class="r">${fmt(e.frames)}</td><td class="r">${new Date(e.date).toLocaleDateString()}</td></tr>`).join("")
      : `<tr><td colspan="3" style="opacity:.65;text-align:center;padding:16px">No runs yet. Finish a race to set your first time.</td></tr>`;
    lbEl.innerHTML = `<div class="box"><h3>Your leaderboard</h3><small>This track · saved on this computer · autopilot runs not included</small>
      <table>${rows}</table><div class="row"><button class="danger" data-wipe>Wipe this leaderboard</button><button data-all class="danger">Wipe all tracks</button><button data-close>Close (Esc)</button></div></div>`;
    lbEl.style.display = "flex";
  }
  const hideLb = () => (lbEl.style.display = "none");
  lbEl.addEventListener("click", (e) => {
    if (e.target === lbEl || e.target.closest("[data-close]")) return hideLb();
    if (e.target.closest("[data-wipe]") && confirm("Wipe your leaderboard for this track?")) { setLb(st.trackId, []); showLb(); }
    if (e.target.closest("[data-all]") && confirm("Wipe your leaderboards for every track?")) {
      for (const k of Object.keys(localStorage)) if (k.startsWith("apmod.lb.")) localStorage.removeItem(k);
      showLb();
    }
  });

  // ---------- #1 run ----------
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
  const send = (recording) => st.worker && st.carId != null && st.worker.postMessage({ messageType: "__ap", carId: st.carId, recording });

  async function attach() {
    const { trackId, carId } = st;
    try {
      const run = await getTopRun(trackId);
      if (!st.armed || st.trackId !== trackId || st.carId !== carId) return;
      if (!run) { toast("Autopilot: no leaderboard runs for this track"); return; }
      send(run.recording);
      toast(`Autopilot ON: following #1 ${run.nickname} (${fmt(run.frames)}). Press a drive key to start; restart if you already started.`);
    } catch (err) {
      toast("Autopilot: couldn't load the top run (" + err.message + ")");
    }
  }

  // ---------- game hooks (called by the patched game) ----------
  window.__apOnCreate = (isPlayer, carId, track, worker) => {
    if (!isPlayer) return;
    st.carId = carId; st.worker = worker;
    try { st.trackId = track.getId(); } catch { st.trackId = null; }
    window.__apUsed = st.armed;
    if (st.armed && st.trackId) attach();
  };
  window.__apOnFinish = (carId, frames) => {
    if (carId !== st.carId || !st.trackId || frames == null) return;
    if (window.__apUsed) { toast(`${fmt(frames)} — autopilot run, not added to your leaderboard`); return; }
    addRun(st.trackId, frames);
  };

  function toggle() {
    if (!st.armed) {
      if (!st.trackId) { toast("Autopilot: start a race first, then press Ctrl+O+P"); return; }
      st.armed = true; window.__apUsed = true;
      toast("Autopilot: loading the fastest run…");
      attach();
    } else {
      st.armed = false; send(null);
      toast("Autopilot OFF: you're driving (this run won't be uploaded or saved)");
    }
  }

  // ---------- hotkeys: Ctrl+O+P, Ctrl+O+L ----------
  const held = new Set();
  addEventListener("keydown", (e) => {
    held.add(e.code);
    if (lbEl.style.display === "flex" && e.code === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); return hideLb(); }
    if (e.ctrlKey && (e.code === "KeyO" || e.code === "KeyP" || e.code === "KeyL")) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.repeat || !held.has("KeyO")) return;
      if (e.code === "KeyP" && held.has("KeyP")) toggle();
      if (e.code === "KeyL" && held.has("KeyL")) showLb();
    }
  }, true);
  addEventListener("keyup", (e) => held.delete(e.code), true);
  addEventListener("blur", () => held.clear());
})();

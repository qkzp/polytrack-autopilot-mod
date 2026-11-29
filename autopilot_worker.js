// PolyTrack autopilot mod — simulation worker side.
// Loaded into simulation_worker.bundle.js via importScripts. The patched worker calls:
//   __apW.init(ctx)            once, with the worker's internals
//   __apW.onMessage(data)      for every message; returns true if it was ours
//   __apW.controlsFor(car)     per player frame; returns controls to use, or null for the player's own
//   __apW.after(car, ctl, buf) after each realtime physics step, with the raw car-state buffer
//   __apW.speed                realtime speed multiplier (slow motion)
(() => {
  const REF_ID_BASE = 900000; // car-model ids for background reference sims; far above the game's ids
  const HUD_EVERY = 33;       // frames between HUD posts (~30 Hz)
  const LOOKAHEAD = 120;      // learn mode shows inputs this many frames (ms) ahead of your matched spot

  let ctx = null;
  const refs = new Map(); // player carId -> reference run
  const cfg = { mode: "off", handoverCp: null, hud: true };

  // Raw car-state buffer: [0..3] car id, then frames(3B), speed(f32), flags(1B),
  // [finishFrames(3B) if flags&2], nextCheckpointIndex(u16), position(3×f32), ...
  function parse(buf) {
    const b = new Uint8Array(buf), dv = new DataView(buf);
    let i = 4;
    const frames = b[i] | (b[i + 1] << 8) | (b[i + 2] << 16); i += 3;
    const speed = dv.getFloat32(i, true); i += 4;
    const flags = b[i]; i += 1;
    let finish = null;
    if (flags & 2) { finish = b[i] | (b[i + 1] << 8) | (b[i + 2] << 16); i += 3; }
    const cp = dv.getUint16(i, true); i += 2;
    return { frames, speed, finish, cp, x: dv.getFloat32(i, true), y: dv.getFloat32(i + 4, true), z: dv.getFloat32(i + 8, true) };
  }

  // Drive the reference recording on a hidden car model to learn its position and checkpoint at every frame.
  function simulateRef(car, recording) {
    const rec = ctx.Rec.deserialize(recording);
    if (!rec || !car.__msg) return null;
    const m = car.__msg, id = REF_ID_BASE + car.id;
    ctx.create(id, m.mountainVertices, new ctx.Vec(m.mountainOffset.x, m.mountainOffset.y, m.mountainOffset.z), car.__trk, car.__start);
    const max = ctx.Rec.maxFrames;
    let cap = 1 << 16;
    let pos = new Float32Array(cap * 3), cps = new Uint16Array(cap);
    const cpFrames = [];
    let finish = null, k = 0, lastCp = 0;
    try {
      for (let f = 0; f < max; f++) {
        const s = parse(ctx.step({ id }, rec.getFrame(f)));
        k = f + 1; // state after step f = frame count f+1, same convention as the realtime loop
        if (k >= cap) {
          cap *= 2;
          const p2 = new Float32Array(cap * 3); p2.set(pos); pos = p2;
          const c2 = new Uint16Array(cap); c2.set(cps); cps = c2;
        }
        pos[k * 3] = s.x; pos[k * 3 + 1] = s.y; pos[k * 3 + 2] = s.z; cps[k] = s.cp;
        while (lastCp < s.cp) { cpFrames[lastCp] = k; lastCp++; }
        if (s.finish != null) { finish = s.finish; break; }
      }
    } finally {
      ctx.phys.ccall("deleteCarModel", "void", ["number"], [id]);
    }
    return { rec, pos, cps, n: k, cpFrames, finish };
  }

  // Find the reference frame nearest to the player's position, on the same checkpoint segment.
  function match(car, ref, s) {
    const prev = car.__m || 0;
    const scan = (lo, hi, step) => {
      let best = -1, bd = Infinity;
      for (let k = Math.max(1, lo); k <= Math.min(ref.n, hi); k += step) {
        if (ref.cps[k] !== s.cp) continue;
        const dx = ref.pos[k * 3] - s.x, dy = ref.pos[k * 3 + 1] - s.y, dz = ref.pos[k * 3 + 2] - s.z;
        const d = dx * dx + dy * dy + dz * dz;
        if (d < bd) { bd = d; best = k; }
      }
      return [best, bd];
    };
    let [best, bd] = scan(prev - 400, prev + 2500, 2);
    if (best < 0 || bd > 400) [best, bd] = scan(1, ref.n, 4); // after a respawn or big detour: search everything
    if (best < 0) return null;
    car.__m = best;
    return { frame: best, dist: Math.sqrt(bd) };
  }

  self.__apW = {
    speed: 1,
    init(c) { ctx = c; },

    onMessage(d) {
      if (!d || typeof d.messageType !== "string" || !d.messageType.startsWith("__ap")) return false;
      if (d.messageType === "__apRef") {
        const car = ctx.cars.find((c) => c.id == d.carId);
        if (!car) return true;
        if (!d.recording) { refs.delete(car.id); return true; }
        let ref = null;
        try { ref = simulateRef(car, d.recording); } catch (err) { ref = null; }
        if (ref) refs.set(car.id, ref);
        postMessage({ messageType: "__apRefReady", carId: car.id, ok: !!ref,
          checkpoints: ref ? ref.cpFrames.length : 0, cpFrames: ref ? ref.cpFrames : [], finish: ref ? ref.finish : null });
      } else if (d.messageType === "__apCfg") {
        if ("mode" in d) cfg.mode = d.mode;
        if ("handoverCp" in d) cfg.handoverCp = d.handoverCp;
        if ("hud" in d) cfg.hud = d.hud;
        if ("speed" in d) this.speed = d.speed;
      }
      return true;
    },

    controlsFor(car) {
      if (cfg.mode !== "drive") return null;
      const ref = refs.get(car.id);
      if (!ref) return null;
      if (cfg.handoverCp != null && (car.__cp || 0) >= cfg.handoverCp) {
        if (!car.__handed) { car.__handed = true; car.userControls.buffer.length = 0; postMessage({ messageType: "__apEvent", carId: car.id, type: "handover", cp: car.__cp }); }
        return null;
      }
      return ref.rec.getFrame(car.frames);
    },

    after(car, ctl, buf) {
      if (car.userControls == null) return; // ghosts and replays
      const s = parse(buf);
      if (car.__lf != null && s.frames < car.__lf) { car.__cp = 0; car.__fin = false; car.__m = 0; car.__handed = false; } // restarted in place
      car.__lf = s.frames;
      const prevCp = car.__cp || 0;
      const ref = refs.get(car.id);
      if (s.cp > prevCp) {
        for (let c = prevCp; c < s.cp; c++)
          postMessage({ messageType: "__apEvent", carId: car.id, type: "cp", index: c, frames: s.frames, refFrames: ref ? ref.cpFrames[c] ?? null : null });
      }
      car.__cp = s.cp;
      if (s.finish != null && !car.__fin) {
        car.__fin = true;
        postMessage({ messageType: "__apEvent", carId: car.id, type: "finish", frames: s.finish, refFrames: ref ? ref.finish : null });
      }
      if (!ref || !cfg.hud || s.frames % HUD_EVERY !== 0 || s.finish != null) return;
      const m = match(car, ref, s);
      if (!m) return;
      const hint = cfg.mode === "learn" ? ref.rec.getFrame(Math.min(ref.n, m.frame + LOOKAHEAD)) : null;
      postMessage({ messageType: "__apHud", carId: car.id, frames: s.frames, gap: (s.frames - m.frame) / 1000, off: m.dist, hint });
    },
  };
})();

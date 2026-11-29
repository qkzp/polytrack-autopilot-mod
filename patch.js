// Applies the autopilot mod (simple version) to an extracted, UNMODIFIED PolyTrack app folder.
// usage: node patch.js <appDir>
// Exits non-zero with a clear message if the game code no longer matches what the mod expects.
const fs = require("fs");
const path = require("path");
const dir = process.argv[2];
if (!dir) { console.error("usage: node patch.js <appDir>"); process.exit(2); }

const read = (f) => fs.readFileSync(path.join(dir, f), "utf8");
function fail(msg) { console.error("PATCH FAILED: " + msg); process.exit(1); }

const main0 = read("main.bundle.js");
if (main0.includes("__apOnCreate")) fail("this game copy is already patched. Patch the original app.asar instead.");
const ver = (main0.match(/version=(\d+\.\d+\.\d+)&/) || [])[1];
const apiPath = (main0.match(/\.set\(this,"(v\d+\/)"\)/) || [])[1];
if (!ver || !apiPath) fail("couldn't find the game version or leaderboard API path in main.bundle.js.");
console.log(`game version ${ver}, api ${apiPath}`);

function patch(file, pairs) {
  let src = read(file);
  for (const [why, from, to] of pairs) {
    const n = src.split(from).length - 1;
    if (n !== 1) fail(`${file}: the code for "${why}" changed (found ${n} matches, expected 1). The game update needs a new version of this mod.`);
    src = src.replace(from, () => to);
  }
  fs.writeFileSync(path.join(dir, file), src);
  console.log("patched", file);
}

patch("main.bundle.js", [
  ["car creation hook",
    'return(0,r.gn)(this,h,"f").postMessage(m),{id:g,carState:',
    'return(0,r.gn)(this,h,"f").postMessage(m),window.__apOnCreate&&window.__apOnCreate(null==s,g,i,(0,r.gn)(this,h,"f")),{id:g,carState:'],
  ["finish hook (for your own leaderboard)",
    'if(null!=(0,l.gn)(this,te,"f").finishFrames&&null==n.finishFrames){',
    'if(null!=(0,l.gn)(this,te,"f").finishFrames&&null==n.finishFrames){window.__apOnFinish&&window.__apOnFinish((0,l.gn)(this,ee,"f"),(0,l.gn)(this,te,"f").finishFrames);'],
  ["block leaderboard upload of autopilot runs",
    'submitLeaderboard(e,t,n,i,r,a,s,o){return new Promise(((l,c)=>{if(this.determinismState!=Mo.Ok)',
    'submitLeaderboard(e,t,n,i,r,a,s,o){return new Promise(((l,c)=>{if(window.__apUsed)c(new Error("Autopilot run - not submitted"));else if(this.determinismState!=Mo.Ok)'],
  ["block saving autopilot runs as records",
    'if(null==n||t.lessThan(n)){(0,R.gn)(this,Aa,"f").isFirstSession()',
    'if(!window.__apUsed&&(null==n||t.lessThan(n))){(0,R.gn)(this,Aa,"f").isFirstSession()'],
]);

patch("simulation_worker.bundle.js", [
  ["autopilot message",
    "$o.length=0,onmessage=r;",
    '$o.length=0,onmessage=function(m){const d=m.data;if(d&&"__ap"===d.messageType){for(const c of e)if(c.id==d.carId){c.__ap=d.recording?Qa.deserialize(d.recording):null;c.userControls&&(c.userControls.buffer.length=0)}return}r(m)};'],
  ["autopilot controls",
    "if(t.hasStarted&&t.frames<Qa.maxFrames&&!t.isPaused)if(null!=t.userControls){",
    "if(t.hasStarted&&t.frames<Qa.maxFrames&&!t.isPaused)if(null!=t.userControls&&null!=t.__ap){i.push({car:t,controls:t.__ap.getFrame(t.frames)}),t.frames++}else if(null!=t.userControls){"],
]);

patch("index.html", [
  ["load page mod",
    '<script defer="defer" src="main.bundle.js"></script>',
    '<script defer="defer" src="autopilot.js"></script><script defer="defer" src="main.bundle.js"></script>'],
]);

const page = fs.readFileSync(path.join(__dirname, "autopilot.js"), "utf8")
  .replace("__GAME_VERSION__", ver).replace("__API_PATH__", apiPath);
fs.writeFileSync(path.join(dir, "autopilot.js"), page);
console.log("copied autopilot.js");
console.log("OK");

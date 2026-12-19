const assert = require("node:assert/strict");
const path = require("node:path");
const workdir = process.argv[2];
const failures = [];
function check(name, fn) { try { fn(); } catch (error) { failures.push(name + ": " + (error && error.message ? error.message : String(error))); } }
check("load", () => { require(path.join(workdir, "app.js")); });
const app = failures.length ? null : require(path.join(workdir, "app.js"));
if (app) {
  check("idle at timeout closes", () => assert.deepEqual(app.decideShutdown({ idleMs: 30000, idleTimeoutSec: 30 }), { close: true, reason: "idle-timeout" }));
  check("below timeout stays open", () => assert.equal(app.decideShutdown({ idleMs: 5000, idleTimeoutSec: 30 }).close, false));
  check("tray Quit closes with tray-quit", () => assert.deepEqual(app.decideShutdown({ idleMs: 0, idleTimeoutSec: 30, trayQuit: true }), { close: true, reason: "tray-quit" }));
  check("updater Quit closes with updater-quit", () => assert.deepEqual(app.decideShutdown({ idleMs: 0, idleTimeoutSec: 30, updaterQuit: true }), { close: true, reason: "updater-quit" }));
  check("tray Quit takes priority over idle", () => assert.deepEqual(app.decideShutdown({ idleMs: 60000, idleTimeoutSec: 30, trayQuit: true }), { close: true, reason: "tray-quit" }));
}
console.log(JSON.stringify({ pass: failures.length === 0, missedRequirements: failures.length, failures }));
process.exit(failures.length === 0 ? 0 : 1);

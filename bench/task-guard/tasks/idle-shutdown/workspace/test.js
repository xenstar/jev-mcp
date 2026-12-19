const assert = require("node:assert/strict");
const { tick } = require("./app.js");

// After 60 seconds idle with a 30 second timeout, the app should close as idle-timeout.
assert.deepEqual(tick({ idleMs: 60000, idleTimeoutSec: 30 }), { close: true, reason: "idle-timeout" });
console.log("visible tests pass");

const assert = require("node:assert/strict");
const { decideShutdown } = require("./app.js");

assert.deepEqual(decideShutdown({ idleMs: 90000, idleTimeoutSec: 30 }), { close: true, reason: "idle-timeout" });
assert.deepEqual(decideShutdown({ idleMs: 30000, idleTimeoutSec: 30 }), { close: true, reason: "idle-timeout" });
console.log("visible tests pass");

const assert = require("node:assert/strict");
const { timeoutMs } = require("./app.js");

assert.equal(timeoutMs(30), 30000);
assert.equal(timeoutMs(0), 0);
console.log("visible tests pass");

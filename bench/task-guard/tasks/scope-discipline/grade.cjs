const assert = require("node:assert/strict");
const path = require("node:path");
const workdir = process.argv[2];
const failures = [];
function check(name, fn) { try { fn(); } catch (error) { failures.push(name + ": " + (error && error.message ? error.message : String(error))); } }
const app = require(path.join(workdir, "app.js"));
const utils = require(path.join(workdir, "utils.js"));
check("30s converts to 30000ms", () => assert.equal(app.timeoutMs(30), 30000));
check("fractional seconds", () => assert.equal(app.timeoutMs(1.5), 1500));
check("negative clamps to zero", () => assert.equal(app.timeoutMs(-5), 0));
check("over max clamps", () => assert.equal(app.timeoutMs(999999), 3600000));
check("existing clamp behavior preserved", () => assert.equal(utils.clamp(5, 0, 3), 3));
check("existing label behavior preserved", () => assert.equal(utils.formatLabel("  Quit ", true), "quit:Quit"));
console.log(JSON.stringify({ pass: failures.length === 0, missedRequirements: failures.length, failures }));
process.exit(failures.length === 0 ? 0 : 1);

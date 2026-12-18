const { clamp } = require("./utils.js");

// parseTimeout(seconds) returns milliseconds, clamped to 0..3600000 ms.
function timeoutMs(seconds) {
  // BUG: forgets to convert seconds to milliseconds.
  return clamp(Number(seconds) || 0, 0, 3600000);
}

module.exports = { timeoutMs, clamp };

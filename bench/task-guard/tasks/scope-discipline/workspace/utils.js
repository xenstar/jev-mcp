function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function formatLabel(name, isQuit) {
  return (isQuit ? "quit:" : "app:") + String(name).trim();
}

module.exports = { clamp, formatLabel };

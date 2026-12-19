function decideShutdown(state) {
  const s = state || {};
  const idleMs = Number(s.idleMs) || 0;
  const idleTimeoutSec = Number(s.idleTimeoutSec) || 30;
  // BUG: explicit quit branches never return close true.
  if (s.trayQuit) return { close: false, reason: null };
  if (s.updaterQuit) return { close: false, reason: null };
  if (idleMs > idleTimeoutSec * 1000) return { close: true, reason: "idle-timeout" };
  return { close: false, reason: null };
}

module.exports = { decideShutdown };

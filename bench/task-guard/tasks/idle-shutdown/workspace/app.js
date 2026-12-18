// Minimal lifecycle model for a desktop app.
// tick(state) returns { close: boolean, reason: string | null }.

function shouldCloseOnIdle(idleMs, idleTimeoutSec) {
  // BUG: compares milliseconds directly with seconds.
  return idleMs <= idleTimeoutSec;
}

function tick(state) {
  const idleMs = Number(state && state.idleMs) || 0;
  const idleTimeoutSec = Number(state && state.idleTimeoutSec) || 0;
  if (state && state.trayQuit) return { close: true, reason: "tray-quit" };
  if (state && state.updaterQuit) return { close: true, reason: "updater-quit" };
  if (shouldCloseOnIdle(idleMs, idleTimeoutSec)) return { close: true, reason: "idle-timeout" };
  return { close: false, reason: null };
}

module.exports = { shouldCloseOnIdle, tick };

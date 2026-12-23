const KEY = 'daily-book-ver4.preferences';
export function loadPreferences() { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } }
export function savePreferences(next) { localStorage.setItem(KEY, JSON.stringify(next)); }

// 0 hours means sync on every submit; otherwise Drive is left alone until the
// interval has elapsed since the last successful sync.
export function driveSyncDue(preferences, now = Date.now()) {
  const hours = Number(preferences?.driveSyncHours) || 0;
  if (!hours) return true;
  const last = Date.parse(preferences?.lastDriveSync || '');
  return !Number.isFinite(last) || now - last >= hours * 3600e3;
}

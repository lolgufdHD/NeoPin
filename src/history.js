import { config } from "./config.js";
import { getDb } from "./db.js";

// Stored fixes are thinned out only a little: the export animates them, so the paths need their
// curves. A new one when the device moved a few metres, or now and then while it stands still.
const MIN_GAP_MS = 2_000;
const MIN_MOVE_M = 3;
const HEARTBEAT_MS = 30_000;
// Fixes less exact than this are noise from inside buildings or a cold GPS.
export const MAX_ACCURACY_M = 100;

const last = new Map();

export function distanceM(aLat, aLon, bLat, bLon) {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLon = (bLon - aLon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2;
  return 12_742_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// A fix this close in time and space to one stored already is that one again: the app's
// foreground watch and its background task both report what the GPS gave them.
const REPEAT_MS = 2_000;
const REPEAT_M = 2;

function storedAlready(userId, deviceId, lat, lon, ts) {
  return getDb()
    .prepare("SELECT lat, lon FROM positions WHERE user_id = ? AND device_id = ? AND ts BETWEEN ? AND ?")
    .all(userId, deviceId, ts - REPEAT_MS, ts + REPEAT_MS)
    .some((row) => distanceM(row.lat, row.lon, lat, lon) < REPEAT_M);
}

// ts is when the GPS took the fix, so fixes sent later (after a dead spot) land at the right time.
// Those older than the newest stored one go in as they are (unless stored already), without
// disturbing the thinning of the live ones.
export function recordPosition(
  userId,
  deviceId,
  lat,
  lon,
  ts = Date.now(),
  { accuracy = null, speed = null, altitude = null, altitudeAccuracy = null } = {}
) {
  if (accuracy !== null && accuracy > MAX_ACCURACY_M) return false;
  const key = `${userId}:${deviceId}`;
  const prev = last.get(key);
  const backfill = prev && ts <= prev.ts;
  if (prev && !backfill) {
    const gap = ts - prev.ts;
    const moved = distanceM(prev.lat, prev.lon, lat, lon);
    if (gap < MIN_GAP_MS) return false;
    if (gap < HEARTBEAT_MS && moved < MIN_MOVE_M) return false;
  }
  if (backfill && storedAlready(userId, deviceId, lat, lon, ts)) return false;
  getDb()
    .prepare(
      "INSERT INTO positions (user_id, device_id, ts, lat, lon, accuracy, speed, altitude, altitude_accuracy) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(userId, deviceId, ts, lat, lon, accuracy, speed, altitude, altitudeAccuracy);
  if (!backfill) last.set(key, { ts, lat, lon });
  return true;
}

export function positionsBetween(userId, deviceId, from, to) {
  return getDb()
    .prepare("SELECT ts, lat, lon, accuracy, speed, altitude FROM positions WHERE user_id = ? AND device_id = ? AND ts >= ? AND ts < ? ORDER BY ts")
    .all(userId, deviceId, from, to);
}

// Which devices of an account reported in a time range, with how many fixes each.
export function devicesBetween(userId, from, to) {
  return getDb()
    .prepare("SELECT device_id, COUNT(*) AS n FROM positions WHERE user_id = ? AND ts >= ? AND ts < ? GROUP BY device_id ORDER BY n DESC")
    .all(userId, from, to)
    .map((r) => ({ deviceId: r.device_id, count: Number(r.n) }));
}

// Every device of anyone that reported in a time range, with its fix count and first and last fix.
export function allDevicesBetween(from, to) {
  return getDb()
    .prepare(
      "SELECT user_id, device_id, COUNT(*) AS n, MIN(ts) AS first, MAX(ts) AS last FROM positions WHERE ts >= ? AND ts < ? GROUP BY user_id, device_id"
    )
    .all(from, to)
    .map((r) => ({ userId: Number(r.user_id), deviceId: r.device_id, count: Number(r.n), first: Number(r.first), last: Number(r.last) }));
}

// The first and the last stored fix of anyone, null without any. For the export's time range.
export function historyRange() {
  const row = getDb().prepare("SELECT MIN(ts) AS first, MAX(ts) AS last FROM positions").get();
  return row?.first == null ? null : { first: Number(row.first), last: Number(row.last) };
}

export function lastPosition(userId, deviceId) {
  return (
    getDb()
      .prepare("SELECT ts, lat, lon FROM positions WHERE user_id = ? AND device_id = ? ORDER BY ts DESC LIMIT 1")
      .get(userId, deviceId) ?? null
  );
}

// The last charge a device reported, so it is still there after the device went offline
// or the server restarted. One row per device, overwritten each time.
export function recordBattery(userId, deviceId, level, charging, updatedAt = new Date().toISOString()) {
  getDb()
    .prepare(
      `INSERT INTO device_battery (user_id, device_id, level, charging, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id, device_id) DO UPDATE SET level = excluded.level, charging = excluded.charging, updated_at = excluded.updated_at`
    )
    .run(userId, deviceId, level, charging ? 1 : 0, updatedAt);
}

export function lastBattery(userId, deviceId) {
  const row = getDb()
    .prepare("SELECT level, charging, updated_at FROM device_battery WHERE user_id = ? AND device_id = ?")
    .get(userId, deviceId);
  return row ? { level: row.level, charging: row.charging === 1, updatedAt: row.updated_at } : null;
}

export function forgetBattery(userId, deviceId) {
  getDb().prepare("DELETE FROM device_battery WHERE user_id = ? AND device_id = ?").run(userId, deviceId);
}

// Old fixes and events go after HISTORY_DAYS.
export function pruneHistory(now = Date.now()) {
  const cutoff = now - config.historyDays * 86_400_000;
  const db = getDb();
  const removed = Number(db.prepare("DELETE FROM positions WHERE ts < ?").run(cutoff).changes);
  db.prepare("DELETE FROM events WHERE ts < ?").run(cutoff);
  return removed;
}

export function resetHistoryState() {
  last.clear();
}

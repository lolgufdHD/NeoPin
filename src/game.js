import { getDb } from "./db.js";
import { getUser, listUsers } from "./accounts.js";
import { distanceM } from "./history.js";

// The shoot itself: who hunts whom, when someone was caught, how close a hunter came, and what the
// crew sent to the phones. Everything lands in the events table, which the dashboard shows as a
// log and the export turns into markers.

export const EVENT_TYPES = ["caught", "released", "proximity", "message"];

const nameOf = (id) => (id == null ? null : (getUser(id)?.display_name ?? null));

export function eventView(row) {
  return {
    id: Number(row.id),
    ts: Number(row.ts),
    type: row.type,
    userId: row.user_id ?? null,
    userName: nameOf(row.user_id),
    otherId: row.other_id ?? null,
    otherName: nameOf(row.other_id),
    distanceM: row.distance_m == null ? null : Math.round(row.distance_m),
    text: row.text ?? null,
    createdBy: nameOf(row.created_by),
  };
}

export function addEvent({ type, userId = null, otherId = null, distanceM: distance = null, text = null, createdBy = null, ts = Date.now() }) {
  const result = getDb()
    .prepare("INSERT INTO events (ts, type, user_id, other_id, distance_m, text, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(ts, type, userId, otherId, distance, text, createdBy);
  return eventView(getDb().prepare("SELECT * FROM events WHERE id = ?").get(Number(result.lastInsertRowid)));
}

// Newest first, at most `limit`.
export function listEvents({ from = 0, to = Number.MAX_SAFE_INTEGER, limit = 200 } = {}) {
  return getDb()
    .prepare("SELECT * FROM events WHERE ts >= ? AND ts < ? ORDER BY ts DESC, id DESC LIMIT ?")
    .all(from, to, limit)
    .map(eventView);
}

export function clearEvents() {
  getDb().prepare("DELETE FROM events").run();
}

// Settings of the shoot, kept in meta. proximityM: a hunter this close to a free hunted person
// sets off the warning in the dashboard.
const DEFAULTS = { proximityM: 200 };
export const PROXIMITY_MIN_M = 10;
export const PROXIMITY_MAX_M = 5000;

export function gameSettings() {
  const row = getDb().prepare("SELECT value FROM meta WHERE key = 'game_settings'").get();
  let stored = {};
  try {
    stored = row ? JSON.parse(row.value) : {};
  } catch {
    stored = {};
  }
  return { ...DEFAULTS, ...stored };
}

export function saveGameSettings(changes) {
  const next = { ...gameSettings(), ...changes };
  getDb()
    .prepare("INSERT INTO meta (key, value) VALUES ('game_settings', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify(next));
  return next;
}

// Positions older than this do not count: a phone that went quiet must not keep a warning up,
// nor set one off with where it was minutes ago.
export const PROXIMITY_MAX_AGE_MS = 2 * 60_000;
// A warning ends once the two are this much further apart than the threshold, so a pair that
// walks along the line does not warn every few seconds.
const HYSTERESIS = 1.25;
const HYSTERESIS_MIN_M = 20;

// Watches every hunter against every free hunted person. `positionOf(userId)` gives the live
// position ({ latitude, longitude, at }) or null. onEnter and onLeave hear about a pair coming
// within the threshold and leaving it again; check() answers whether the set of pairs changed.
export function createProximityWatch({ positionOf, onEnter = () => {}, onLeave = () => {} }) {
  // "hunterId:huntedId" -> { hunterId, huntedId, distanceM, closestM, since }
  const pairs = new Map();

  function check(now = Date.now()) {
    const { proximityM } = gameSettings();
    const leaveM = Math.max(proximityM * HYSTERESIS, proximityM + HYSTERESIS_MIN_M);
    const users = listUsers();
    const fresh = (id) => {
      const p = positionOf(id);
      return p && now - p.at <= PROXIMITY_MAX_AGE_MS ? p : null;
    };
    const hunters = users.filter((u) => u.role === "hunter" && u.is_admin !== 1).map((u) => ({ id: u.id, at: fresh(u.id) }));
    const hunted = users
      .filter((u) => u.role === "hunted" && u.is_admin !== 1 && u.caught_at == null)
      .map((u) => ({ id: u.id, at: fresh(u.id) }));
    let changed = false;
    const seen = new Set();

    for (const h of hunters) {
      for (const p of hunted) {
        const key = `${h.id}:${p.id}`;
        if (!h.at || !p.at) continue;
        const distance = distanceM(h.at.latitude, h.at.longitude, p.at.latitude, p.at.longitude);
        const pair = pairs.get(key);
        if (pair) {
          seen.add(key);
          if (distance > leaveM) {
            pairs.delete(key);
            seen.delete(key);
            changed = true;
            onLeave(pair, distance);
            continue;
          }
          if (Math.round(distance) !== Math.round(pair.distanceM)) changed = true;
          pair.distanceM = distance;
          pair.closestM = Math.min(pair.closestM, distance);
        } else if (distance <= proximityM) {
          const entry = { hunterId: h.id, huntedId: p.id, distanceM: distance, closestM: distance, since: now };
          pairs.set(key, entry);
          seen.add(key);
          changed = true;
          onEnter(entry);
        }
      }
    }
    // Pairs whose person was caught, changed role, went quiet or is gone end quietly.
    for (const [key, pair] of pairs) {
      if (seen.has(key)) continue;
      pairs.delete(key);
      changed = true;
      onLeave(pair, null);
    }
    return changed;
  }

  return {
    check,
    pairs: () =>
      [...pairs.values()]
        .sort((a, b) => a.distanceM - b.distanceM)
        .map((p) => ({ hunterId: p.hunterId, huntedId: p.huntedId, distanceM: Math.round(p.distanceM), since: p.since })),
    reset: () => pairs.clear(),
  };
}

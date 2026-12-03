import { getUser, inferDeviceType, isCrew, linkedDevices, listUsers, publicUser } from "./accounts.js";
import { forgetBattery, lastBattery, lastPosition, recordBattery } from "./history.js";
import { config } from "./config.js";

// In-memory device registry. A device belongs to one account and is known by that
// account and its name, so two people may both own an "iPhone". A record outlives
// its socket, so a reconnecting device keeps its last position and shows as online again.

const devices = new Map();

const keyOf = (userId, deviceId) => `${userId}:${deviceId}`;

export function getDevice(userId, deviceId) {
  return devices.get(keyOf(userId, deviceId));
}

export function allDevices(userId) {
  const all = Array.from(devices.values());
  return userId === undefined ? all : all.filter((d) => d.userId === userId);
}

export function onlineDevices(userId) {
  return allDevices(userId).filter((d) => d.status === "online" && d.socket);
}

// Online while the socket is open, and after it closed for two report periods: a phone
// whose foreground service is gone (its notification swiped away on Android) still
// reports through short visits of its background task, and is not offline in between.
export function statusOf(device, now = Date.now()) {
  if (!device) return "offline";
  if (device.socket) return "online";
  if (!device.lastPing) return "offline";
  const { minMs, slackMs, defaultIntervalMs } = config.onlineGrace;
  const grace = Math.max(minMs, 2 * (device.intervalMs ?? defaultIntervalMs) + slackMs);
  return now - Date.parse(device.lastPing) <= grace ? "online" : "offline";
}

// Registers a socket for a device and returns the socket it replaces, if any.
// intervalMs is how often the app means to report.
export function attachSocket(userId, deviceId, socket, deviceType, intervalMs) {
  const key = keyOf(userId, deviceId);
  let device = devices.get(key);
  if (!device) {
    device = { id: deviceId, userId, socket: null, position: null, lastPing: null, status: "offline", deviceType: null };
    devices.set(key, device);
  }
  const previous = device.socket;
  device.socket = socket;
  device.status = "online";
  if (deviceType) device.deviceType = deviceType;
  if (intervalMs) device.intervalMs = intervalMs;
  return previous && previous !== socket ? previous : null;
}

// Marks a device offline, but only if the closing socket is still the active one.
export function detachSocket(userId, deviceId, socket) {
  const device = devices.get(keyOf(userId, deviceId));
  if (!device || device.socket !== socket) return false;
  device.socket = null;
  device.status = "offline";
  return true;
}

// A position as the clients get it. accuracy (m) is how exact the GPS said it is, null unknown.
export function placed(position) {
  if (!position) return null;
  return { latitude: position.latitude, longitude: position.longitude, accuracy: position.accuracy ?? null };
}

// A live position. A device the server has not heard of over its socket (a push wake-up that
// reported through a short visit) is created on the way, so its position still counts.
export function updatePosition(userId, deviceId, latitude, longitude, accuracy = null, at = Date.now()) {
  const key = keyOf(userId, deviceId);
  let device = devices.get(key);
  if (!device) {
    device = { id: deviceId, userId, socket: null, position: null, lastPing: null, status: "offline", deviceType: null };
    devices.set(key, device);
  }
  device.position = { latitude, longitude, accuracy };
  device.positionAt = at;
  device.lastPing = new Date().toISOString();
  return device;
}

// A report that changed nothing is written down again after this long, so the stored
// time still says when the phone was last heard from.
const BATTERY_REWRITE_MS = 5 * 60_000;

// The charge the app last reported, 0 to 100. Also stored, so a device that went offline
// keeps its last reading through a server restart. A phone on the move reports every few
// seconds; the database only sees changes and a rewrite every few minutes.
export function updateBattery(userId, deviceId, level, charging) {
  const device = devices.get(keyOf(userId, deviceId));
  if (!device) return null;
  const now = Date.now();
  const previous = device.battery;
  device.battery = { level, charging, updatedAt: new Date(now).toISOString() };
  const changed = !previous || previous.level !== level || previous.charging !== charging;
  if (changed || now - (device.batteryStoredAt ?? 0) >= BATTERY_REWRITE_MS) {
    recordBattery(userId, deviceId, level, charging, device.battery.updatedAt);
    device.batteryStoredAt = now;
  }
  return device;
}

// The crew sees every device, a hunter or hunted person only their own. The picture, the name
// and the role belong to the account that owns the device, so all devices of one person look
// alike. The list is built from the linked devices in the database, so it survives a server
// restart: a device that has not connected yet shows as offline with its last stored position.
export function serializeDevices(viewer) {
  const rows = new Map();
  const seesAll = !viewer || isCrew(viewer);
  const ownerOf = (owner) => ({
    username: owner.username,
    displayName: owner.displayName,
    role: owner.role,
    caughtAt: owner.caughtAt,
  });

  for (const user of listUsers()) {
    if (!seesAll && user.id !== viewer.id) continue;
    const owner = publicUser(user);
    for (const link of linkedDevices(user.id)) {
      const live = devices.get(keyOf(user.id, link.deviceId));
      const stored = live?.position ? null : lastPosition(user.id, link.deviceId);
      rows.set(keyOf(user.id, link.deviceId), {
        deviceId: link.deviceId,
        userId: user.id,
        owner: ownerOf(owner),
        position: live?.position ? placed(live.position) : stored ? placed({ latitude: stored.lat, longitude: stored.lon }) : null,
        lastPing: live?.lastPing ?? (stored ? new Date(stored.ts).toISOString() : null),
        status: statusOf(live),
        // The last reading stays with an offline device, the clients show it as old.
        battery: live?.battery ?? lastBattery(user.id, link.deviceId),
        avatarUrl: owner.avatarUrl,
        deviceType: live?.deviceType ?? link.deviceType ?? "phone",
        // Picked to stand for the person. The clients still prefer an online device.
        primary: owner.primaryDeviceId === link.deviceId,
      });
    }
  }

  // Connected devices without a stored login (should not happen, but never hide a live one).
  for (const d of allDevices()) {
    if (d.status !== "online" || rows.has(keyOf(d.userId, d.id)) || (!seesAll && d.userId !== viewer.id)) continue;
    const owner = publicUser(getUser(d.userId));
    if (!owner) continue;
    rows.set(keyOf(d.userId, d.id), {
      deviceId: d.id,
      userId: d.userId,
      owner: ownerOf(owner),
      position: placed(d.position),
      lastPing: d.lastPing,
      status: statusOf(d),
      battery: d.battery ?? null,
      avatarUrl: owner.avatarUrl,
      deviceType: d.deviceType ?? inferDeviceType(d.id),
      primary: owner.primaryDeviceId === d.id,
    });
  }
  return [...rows.values()];
}

// Where a person is right now, as far as the server knows: the freshest live position among
// their devices, the one they picked first when two are equally fresh. Null without any.
export function livePositionOf(userId) {
  const primary = getUser(userId)?.primary_device_id ?? null;
  let best = null;
  for (const d of allDevices(userId)) {
    if (!d.position || !d.positionAt) continue;
    if (!best || d.positionAt > best.positionAt || (d.positionAt === best.positionAt && d.id === primary)) best = d;
  }
  return best ? { ...best.position, at: best.positionAt, deviceId: best.id } : null;
}

export function timeAgo(timestamp) {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(timestamp).getTime()) / 1000));
  const units = [
    [31536000, "year"],
    [2592000, "month"],
    [86400, "day"],
    [3600, "hour"],
    [60, "minute"],
  ];
  for (const [size, name] of units) {
    if (seconds >= size) {
      const value = Math.floor(seconds / size);
      return `${value} ${name}${value === 1 ? "" : "s"} ago`;
    }
  }
  return `${seconds} seconds ago`;
}

export function removeDevice(userId, deviceId) {
  devices.delete(keyOf(userId, deviceId));
  forgetBattery(userId, deviceId);
}

export function resetDevices() {
  devices.clear();
}

import fs from "fs/promises";
import crypto from "crypto";
import { createReadStream } from "fs";
import path from "path";
import chalk from "chalk";
import { inkan, problem, rateLimit, reply, serveStatic, t } from "@inkanjs/inkan";
import { secureHeaders } from "@inkanjs/secure-headers";
import { config, rootDir } from "./config.js";
import {
  ROLES,
  avatarFor,
  clearAvatar,
  createUser,
  deleteUser,
  getUser,
  isCrew,
  isPlayer,
  issueToken,
  linkedDevices,
  listUsers,
  publicUser,
  resetCaught,
  revokeToken,
  setAvatar,
  setCaught,
  setPassword,
  setPrimaryDevice,
  setRole,
  unlinkDevice,
  updateUser,
  userForToken,
  verifyLogin,
} from "./accounts.js";
import {
  allDevices,
  attachSocket,
  detachSocket,
  getDevice,
  livePositionOf,
  onlineDevices,
  placed,
  removeDevice,
  serializeDevices,
  statusOf,
  updateBattery,
  updatePosition,
} from "./devices.js";
import { historyRange, recordPosition } from "./history.js";
import { fcmEnabled, sendData, sendWakeUp } from "./fcm.js";
import { PUSH_PLATFORMS, deletePushToken, pushTokenOf, pushTokensOf, setPushToken } from "./push.js";
import { createAttemptLimiter } from "./rateLimit.js";
import { sessionPlugin, sessionUserId, signIn } from "./sessions.js";
import {
  PROXIMITY_MAX_M,
  PROXIMITY_MIN_M,
  addEvent,
  clearEvents,
  createProximityWatch,
  gameSettings,
  listEvents,
  saveGameSettings,
} from "./game.js";
import { EXPORT_FORMATS, buildExport, exportFileName, renderExport, timelineDevices, timelineTracks } from "./export.js";
import { RESTORE_MAX_BYTES, backupFile, downloadableBackup, listBackups, stageRestore } from "./backups.js";

const CLOSE_POLICY = 4000;
const CLOSE_REPLACED = 4001;
const BROADCAST_THROTTLE_MS = 500;
// The app sends a 128 px JPEG of a few KiB. The cap matches the socket's maxMessage.
const AVATAR_MAX_BYTES = 16 * 1024;
const AVATAR_TYPES = ["image/jpeg", "image/png", "image/webp"];
// Alerts the server keeps track of (who got them, who read them), newest last.
const ALERTS_KEPT = 200;
const publicDir = path.join(rootDir, "public");

const Position = t.object({
  latitude: t.number().min(-90).max(90),
  longitude: t.number().min(-180).max(180),
});

const PlacedPosition = Position.extend({ accuracy: t.number().nullable() });

const DeviceType = t.enum(["phone", "tablet", "desktop"]);
const Role = t.enum(ROLES);

// What the app reports about its battery: the charge in percent and whether it is plugged in.
const Battery = t.object({
  level: t.int().min(0).max(100),
  charging: t.boolean(),
});

const Device = t.object({
  deviceId: t.string(),
  userId: t.number(),
  owner: t.object({ username: t.string(), displayName: t.string(), role: Role, caughtAt: t.number().nullable() }),
  position: PlacedPosition.nullable(),
  lastPing: t.string().nullable(),
  status: t.enum(["online", "offline"]),
  battery: Battery.extend({ updatedAt: t.string() }).nullable(),
  avatarUrl: t.string().nullable(),
  deviceType: DeviceType,
  primary: t.boolean(),
});

const User = t.object({
  id: t.number(),
  username: t.string(),
  displayName: t.string(),
  isAdmin: t.boolean(),
  mustChangePassword: t.boolean(),
  avatarUrl: t.string().nullable(),
  primaryDeviceId: t.string().nullable(),
  role: Role,
  caughtAt: t.number().nullable(),
});

const LinkedDevice = t.object({
  deviceId: t.string(),
  linkedAt: t.string(),
  deviceType: DeviceType,
  primary: t.boolean(),
  status: t.enum(["online", "offline"]),
  lastPing: t.string().nullable(),
  position: PlacedPosition.nullable(),
  push: t.boolean(),
});

const AlertStatus = t.object({
  id: t.string(),
  total: t.number(),
  received: t.number(),
  seen: t.number(),
  // Names of the people whose phone has not confirmed it yet.
  pending: t.array(t.string()),
});

const Event = t.object({
  id: t.number(),
  ts: t.number(),
  type: t.string(),
  userId: t.number().nullable(),
  userName: t.string().nullable(),
  otherId: t.number().nullable(),
  otherName: t.string().nullable(),
  distanceM: t.number().nullable(),
  text: t.string().nullable(),
  createdBy: t.string().nullable(),
  alert: AlertStatus.nullable().optional(),
});

const Pair = t.object({ hunterId: t.number(), huntedId: t.number(), distanceM: t.number(), since: t.number() });
const GameSettings = t.object({ proximityM: t.int().min(PROXIMITY_MIN_M).max(PROXIMITY_MAX_M) });

const Message = t.object({ message: t.string() });
const Backup = t.object({ name: t.string(), size: t.number(), createdAt: t.string() });

const bare = (type) => t.object({ type: t.literal(type) });

// What the GPS knows about a fix besides where it is: when it was taken (ms since the
// epoch), how exact it is (m) and how fast the phone moved (m/s, -1 when unknown).
const FixDetails = {
  recordedAt: t.int().min(0).optional(),
  accuracy: t.number().min(0).max(100_000).optional(),
  speed: t.number().min(-1).max(200).optional(),
  altitude: t.number().min(-1000).max(20_000).optional(),
  altitudeAccuracy: t.number().min(0).max(10_000).optional(),
};

// The phone's time of a fix, unless its clock is off: then the server's.
function fixTime(recordedAt, now = Date.now()) {
  if (!recordedAt || recordedAt > now + 60_000 || recordedAt < now - 7 * 86_400_000) return now;
  return Math.min(recordedAt, now);
}

const fixExtras = (fix) => ({
  accuracy: fix.accuracy ?? null,
  speed: fix.speed >= 0 ? fix.speed : null,
  altitude: fix.altitude ?? null,
  altitudeAccuracy: fix.altitudeAccuracy ?? null,
});

const AlertState = t.enum(["received", "seen"]);

// Everything a client may send over the socket. Anything else closes it with 1007.
const ClientMessage = t.discriminated("type", {
  authenticate: t.object({
    type: t.literal("authenticate"),
    deviceId: t.string().min(1).max(64).optional(),
    token: t.string().max(256).optional(),
    deviceType: DeviceType.optional(),
    // How often the app means to report, in ms.
    interval: t.int().min(1000).max(60 * 60 * 1000).optional(),
    viewer: t.boolean().optional(),
  }),
  // The battery rides along with a position; on its own it comes when only the charge changed.
  updatePosition: Position.extend({ type: t.literal("updatePosition"), battery: Battery.optional(), ...FixDetails }),
  // Fixes the app collected while it had no connection, oldest first. At most 100 per message.
  positionBatch: t.object({ type: t.literal("positionBatch"), points: t.array(Position.extend(FixDetails)).max(100) }),
  updateBattery: Battery.extend({ type: t.literal("updateBattery") }),
  locationError: t.object({ type: t.literal("locationError"), message: t.string().max(500).optional() }),
  // The phone got an alert (it is on the screen), or the person closed it.
  alertAck: t.object({ type: t.literal("alertAck"), id: t.string().max(64), state: AlertState }),
  ping: bare("ping"),
  pong: bare("pong"),
  getData: bare("getData"),
  pingDevices: bare("pingDevices"),
});

// The declared type has to match the first bytes, so nothing but a picture is served back.
function looksLike(type, data) {
  const ascii = (from, to) => data.subarray(from, to).toString("latin1");
  if (type === "image/jpeg") return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  if (type === "image/png") return ascii(1, 4) === "PNG";
  if (type === "image/webp") return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
  return false;
}

function decodeHeader(value) {
  if (typeof value !== "string") return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function send(socket, payload) {
  if (socket?.readyState === 1) socket.send(payload).catch(() => {});
}

// Native apps send no Origin, the dashboard sends its own. A viewer cookie coming
// from any other page is refused.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const ROLE_NAMES = { hunter: "Jäger", hunted: "Gejagt", crew: "Crew" };

export function createApp({ gracefulShutdown = true } = {}) {
  // Dashboard sockets, each with the account it belongs to.
  const viewers = new Map();
  const authFailures = createAttemptLimiter(config.deviceAuthLimit);
  let broadcastTimer = null;

  const toViewers = (payload) => {
    for (const viewer of viewers.keys()) send(viewer, payload);
  };

  // Who waits for a device to report a position, by "userId:deviceId".
  const positionWaiters = new Map();
  const reported = (userId, deviceId) => {
    const key = `${userId}:${deviceId}`;
    for (const resolve of positionWaiters.get(key) ?? []) resolve(true);
    positionWaiters.delete(key);
  };
  // `done` resolves true when the device reports within the time, false when the time runs out
  // or `cancel` is called. Register before waking the device, so a fast answer is not missed.
  function waitForPosition(userId, deviceId, ms) {
    const key = `${userId}:${deviceId}`;
    let finish;
    const done = new Promise((resolve) => {
      const waiters = positionWaiters.get(key) ?? new Set();
      positionWaiters.set(key, waiters);
      finish = (value) => {
        clearTimeout(timer);
        waiters.delete(finish);
        if (waiters.size === 0 && positionWaiters.get(key) === waiters) positionWaiters.delete(key);
        resolve(value);
      };
      const timer = setTimeout(() => finish(false), ms);
      waiters.add(finish);
    });
    return { done, cancel: () => finish(false) };
  }

  // The device list goes to every dashboard, at most twice a second. Phones only hear about
  // themselves ("me"), they show no map.
  function broadcastDevices() {
    if (broadcastTimer) return;
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null;
      if (viewers.size === 0) return;
      toViewers({ type: "dataResponse", devices: serializeDevices(null) });
    }, BROADCAST_THROTTLE_MS);
  }

  // A phone shows its own role and whether its person was caught.
  function sendMe(userId) {
    const me = publicUser(getUser(userId));
    if (!me) return;
    for (const device of onlineDevices(userId)) send(device.socket, { type: "me", me });
  }

  // Proximity: a hunter close to a free hunted person. Every new pair is an event with a warning
  // in the dashboard; the lines on the map follow the pairs.
  const proximity = createProximityWatch({
    positionOf: livePositionOf,
    onEnter(pair) {
      const event = addEvent({ type: "proximity", userId: pair.huntedId, otherId: pair.hunterId, distanceM: pair.distanceM });
      console.log(chalk.yellow(`[!] Nähe: ${event.otherName} ist ${event.distanceM} m von ${event.userName} entfernt.`));
      toViewers({ type: "event", event, alert: true });
    },
  });
  let lastPairs = "";
  function checkProximity() {
    proximity.check();
    const pairs = proximity.pairs();
    const signature = JSON.stringify(pairs.map((p) => [p.hunterId, p.huntedId, p.distanceM]));
    if (signature === lastPairs) return;
    lastPairs = signature;
    toViewers({ type: "proximity", pairs });
  }

  // Alerts to the phones: over the socket where one is open and as a high-priority data push to
  // every Android phone, so they also reach a phone whose app Android put to sleep. The app shows
  // each id once and confirms it (alertAck), which the dashboard shows next to the event.
  const alerts = new Map();
  const alertOfEvent = new Map();

  function alertStatus(record) {
    const pending = [...record.targets].filter((id) => !record.received.has(id)).map((id) => getUser(id)?.display_name ?? `#${id}`);
    return { id: record.id, total: record.targets.size, received: record.received.size, seen: record.seen.size, pending };
  }

  function withAlert(event) {
    const record = alerts.get(alertOfEvent.get(event.id));
    return record ? { ...event, alert: alertStatus(record) } : event;
  }

  function sendAlert(record, userId) {
    const message = { type: "alert", id: record.id, kind: record.kind, title: record.title, body: record.body, at: record.at };
    for (const device of onlineDevices(userId)) send(device.socket, message);
    if (!fcmEnabled()) return;
    for (const target of pushTokensOf(userId)) {
      if (target.platform !== "android") continue;
      sendData(target, { ...message, t: "alert" }, { ttlS: config.alertTtlS }).catch(() => {});
    }
  }

  // Sends one alert to each of these accounts. `custom(userId)` may give someone a text of their own
  // ("Du wurdest gefasst" for the one who was caught). Returns the record.
  function deliverAlert(userIds, { kind, title, body, eventId = null, custom = null }) {
    const record = {
      id: crypto.randomUUID(),
      kind,
      title,
      body,
      at: Date.now(),
      eventId,
      targets: new Set(userIds),
      received: new Set(),
      seen: new Set(),
    };
    alerts.set(record.id, record);
    if (eventId !== null) alertOfEvent.set(eventId, record.id);
    while (alerts.size > ALERTS_KEPT) {
      const [oldest] = alerts.keys();
      const gone = alerts.get(oldest);
      alerts.delete(oldest);
      if (gone.eventId !== null) alertOfEvent.delete(gone.eventId);
    }
    for (const userId of record.targets) {
      const own = custom?.(userId);
      sendAlert(own ? { ...record, ...own } : record, userId);
    }
    return record;
  }

  function acknowledge(userId, id, state) {
    const record = alerts.get(id);
    if (!record || !record.targets.has(userId)) return false;
    const before = `${record.received.size}:${record.seen.size}`;
    record.received.add(userId);
    if (state === "seen") record.seen.add(userId);
    if (before !== `${record.received.size}:${record.seen.size}`) {
      toViewers({ type: "alertStatus", eventId: record.eventId, alert: alertStatus(record) });
    }
    return true;
  }

  // A phone that comes back gets the alerts it missed, as long as they are worth it.
  function replayAlerts(userId, socket) {
    const now = Date.now();
    for (const record of alerts.values()) {
      if (!record.targets.has(userId) || record.received.has(userId) || now - record.at > config.alertTtlS * 1000) continue;
      send(socket, { type: "alert", id: record.id, kind: record.kind, title: record.title, body: record.body, at: record.at });
    }
  }

  // Who an alert goes to: everybody with a phone, the players, one side, the crew or one person.
  function recipients(target, userId) {
    const withDevice = listUsers().filter((u) => linkedDevices(u.id).length > 0);
    if (target === "user") return withDevice.filter((u) => u.id === userId).map((u) => u.id);
    if (target === "all") return withDevice.map((u) => u.id);
    if (target === "players") return withDevice.filter(isPlayer).map((u) => u.id);
    if (target === "crew") return withDevice.filter(isCrew).map((u) => u.id);
    const role = target === "hunters" ? "hunter" : "hunted";
    return withDevice.filter((u) => isPlayer(u) && u.role === role).map((u) => u.id);
  }

  // A device without a socket stays online for two of its report periods (see statusOf).
  // Nothing happens when that time runs out, so this looks now and then and tells everyone.
  let lastStatuses = "";
  const sweep = setInterval(() => {
    const statuses = allDevices()
      .map((d) => `${d.userId}:${d.id}:${statusOf(d)}`)
      .join("|");
    if (statuses !== lastStatuses) {
      lastStatuses = statuses;
      broadcastDevices();
    }
    // Positions that grew old end their warnings.
    checkProximity();
  }, Math.min(config.statusSweepMs, 10_000));
  sweep.unref?.();

  // Phones of hunters and hunted that went quiet are woken with a silent push: the app reports
  // its position from the background, even after Android closed it.
  const lastWakes = new Map();
  const wakeSweep = setInterval(() => {
    if (!config.wakeOfflineMs || !fcmEnabled()) return;
    const now = Date.now();
    for (const user of listUsers()) {
      if (!isPlayer(user)) continue;
      for (const target of pushTokensOf(user.id)) {
        if (target.platform !== "android") continue;
        const device = getDevice(user.id, target.deviceId);
        if (device?.socket) continue;
        const heard = device?.lastPing ? Date.parse(device.lastPing) : 0;
        const key = `${user.id}:${target.deviceId}`;
        if (now - heard < config.wakeOfflineMs || now - (lastWakes.get(key) ?? 0) < config.wakeOfflineMs) continue;
        lastWakes.set(key, now);
        sendWakeUp(target, { from: "Regie" }).catch(() => {});
      }
    }
  }, 15_000);
  wakeSweep.unref?.();

  // Asks devices for a fresh fix and resolves once they answered or the wait is over.
  // `only` narrows it to one device, `except` leaves the asking device out.
  function requestLocation({ only = null, except = null } = {}) {
    const targets = onlineDevices().filter(
      (d) =>
        !(except && d.userId === except.userId && d.id === except.deviceId) &&
        (!only || (d.id === only.deviceId && (only.userId === undefined || d.userId === only.userId)))
    );
    const waits = targets.map(
      (device) =>
        new Promise((resolve) => {
          const socket = device.socket;
          const onMessage = (msg) => {
            if (msg.type === "updatePosition") done();
          };
          const done = () => {
            clearTimeout(timer);
            socket.off("message", onMessage);
            resolve();
          };
          const timer = setTimeout(done, config.locationWaitMs);
          socket.on("message", onMessage);
          send(socket, { type: "requestLocation", from: except?.deviceId });
        })
    );
    return Promise.all(waits).then(() => targets.length);
  }

  // The dashboard is signed in with its session cookie, the app with the device
  // token it got at login: the device name in X-Device-Id and the token as a
  // bearer. Both are percent-encoded, because names like "Luis’ iPhone" are no
  // valid header values as they are. Wrong tokens count against the per-IP limit.
  function deviceAuth(ctx) {
    if (authFailures.blocked(ctx.ip)) throw problem(429, "too-many-attempts", "Zu viele Versuche");
    const deviceId = decodeHeader(ctx.headers["x-device-id"]);
    const auth = ctx.headers.authorization;
    const token = typeof auth === "string" && auth.startsWith("Bearer ") ? decodeHeader(auth.slice(7)) : null;
    const user = deviceId && token ? userForToken(token, deviceId) : null;
    if (!user) {
      if (token !== null) authFailures.fail(ctx.ip);
      throw problem(401, "unauthorized", "Bitte zuerst anmelden");
    }
    return { user, deviceId, token };
  }

  function currentUser(ctx) {
    const id = sessionUserId(ctx.session);
    const user = id === null ? null : getUser(id);
    if (user) return { user, deviceId: null, token: null };
    if (ctx.headers.authorization) return deviceAuth(ctx);
    throw problem(401, "unauthorized", "Bitte zuerst anmelden");
  }

  function requireAdmin(ctx) {
    const { user } = currentUser(ctx);
    if (!user.is_admin) throw problem(403, "forbidden", "Nur der Admin kann das");
    return user;
  }

  // The crew runs the shoot from the dashboard; hunters and hunted only send.
  function requireCrew(ctx) {
    const { user } = currentUser(ctx);
    if (!isCrew(user)) throw problem(403, "forbidden", "Nur für die Crew");
    return user;
  }

  // Shared by "edit my profile" and the admin editing someone else.
  const ProfileBody = t.object({
    username: t.string().max(64).optional(),
    displayName: t.string().max(64).optional(),
  });
  function applyProfile(userId, body) {
    try {
      const updated = updateUser(userId, body);
      broadcastDevices();
      return publicUser(updated);
    } catch (error) {
      if (error.code === "taken") throw problem(409, "username-taken", error.message);
      if (error.code === "invalid") throw problem(400, "invalid-account", error.message);
      throw error;
    }
  }

  function linkedDevicesOf(userId) {
    const primary = getUser(userId)?.primary_device_id ?? null;
    return linkedDevices(userId).map((link) => {
      const live = getDevice(userId, link.deviceId);
      return {
        ...link,
        primary: link.deviceId === primary,
        deviceType: live?.deviceType ?? link.deviceType,
        status: statusOf(live),
        lastPing: live?.lastPing ?? null,
        position: placed(live?.position),
        push: pushTokenOf(userId, link.deviceId) !== null,
      };
    });
  }

  // Someone's role or caught state changed: the phones, the map and the warnings follow.
  function playerChanged(userId) {
    sendMe(userId);
    broadcastDevices();
    checkProximity();
  }

  const app = inkan({
    title: "NeoPin Server",
    version: config.version,
    log: false,
    trustProxy: config.trustProxy,
    gracefulShutdown,
  });

  app.register(
    secureHeaders({
      csp: {
        directives: {
          // MapLibre GL comes from unpkg and starts its tile worker from a blob URL.
          "script-src": ["'self'", "https://unpkg.com"],
          "worker-src": ["'self'", "blob:"],
          "child-src": ["blob:"],
          // MapLibre positions its markers and controls with inline styles. Scripts stay strict.
          "style-src": ["'self'", "'unsafe-inline'", "https://unpkg.com"],
          "img-src": ["'self'", "data:", "blob:"],
          // Style, vector tiles, glyphs and sprites all come from OpenFreeMap; the 3D map's
          // terrain tiles from AWS Open Data, only while 3D is on.
          "connect-src": ["'self'", "https://tiles.openfreemap.org", "https://s3.amazonaws.com/elevation-tiles-prod/"],
        },
      },
      // The tile host may see which site loads its tiles, nothing more.
      referrerPolicy: "strict-origin-when-cross-origin",
    })
  );
  app.register(sessionPlugin());

  // The two pages get their own routes, so "/" can send anyone without a session to the login.
  // The page names its scripts and styles with this build's version, so a cache between here and
  // the browser (a proxy, a CDN, an eager browser) can never pair a new page with old styles.
  const assetVersion = (config.commit ?? Date.now().toString(36)).slice(0, 12);
  const versioned = (html) =>
    html.replace(/(["'])(\/assets\/(?:scripts|styles)\/[^"'?#]+\.(?:js|css))\1/g, `$1$2?v=${assetVersion}$1`);
  const page = async (name) =>
    reply(200, Buffer.from(versioned(await fs.readFile(path.join(publicDir, name), "utf8"))), {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-cache",
    });

  const signedIn = (ctx) => {
    const id = sessionUserId(ctx.session);
    return id !== null && isCrew(getUser(id));
  };

  app.get("/", (ctx) => (signedIn(ctx) ? page("index.html") : ctx.redirect("/login")));
  app.get("/index.html", (ctx) => ctx.redirect("/"));
  app.get("/login", () => page("login.html"));
  app.get("/login.html", (ctx) => ctx.redirect("/login"));
  app.register(serveStatic({ dir: path.join(publicDir, "assets"), prefix: "/assets", immutable: () => false }));

  // What the login screens need before anyone is signed in, and which build runs.
  app.get(
    "/api/status",
    {
      response: {
        200: t.object({
          version: t.string(),
          commit: t.string().nullable(),
          builtAt: t.string().nullable(),
          // Whether push notifications are set up, so clients can say what is missing.
          push: t.boolean(),
        }),
      },
    },
    () => ({ version: config.version, commit: config.commit, builtAt: config.builtAt, push: fcmEnabled() })
  );

  // Everything that takes a password shares one limit per IP.
  app.register((scope) => {
    scope.register(rateLimit({ max: config.loginRateLimit.max, window: config.loginRateLimit.windowMs }));

    // Dashboard login: sets the session cookie. Hunters and hunted have no business there.
    scope.post(
      "/login",
      {
        body: t.object({ username: t.string().max(64), password: t.string().max(256) }),
        response: { 200: t.object({ message: t.string(), user: User }), 401: t.problem(), 403: t.problem(), 429: t.problem() },
      },
      (ctx) => {
        const user = verifyLogin(ctx.body.username, ctx.body.password);
        if (!user) throw problem(401, "invalid-credentials", "Benutzername oder Passwort falsch");
        if (!isCrew(user)) throw problem(403, "player-account", "Dieses Konto ist für die App, nicht für das Dashboard");
        signIn(ctx.session, user.id);
        return { message: "Angemeldet", user: publicUser(user) };
      }
    );

    // App login: answers with the token the device uses from now on.
    scope.post(
      "/api/auth/login",
      {
        body: t.object({
          username: t.string().max(64),
          password: t.string().max(256),
          deviceId: t.string().min(1).max(64),
          deviceType: DeviceType.optional(),
        }),
        response: { 200: t.object({ token: t.string(), user: User }), 401: t.problem(), 429: t.problem() },
      },
      (ctx) => {
        const user = verifyLogin(ctx.body.username, ctx.body.password);
        if (!user) throw problem(401, "invalid-credentials", "Benutzername oder Passwort falsch");
        const token = issueToken(user.id, ctx.body.deviceId, ctx.body.deviceType);
        console.log(chalk.cyan(`[i] ${chalk.whiteBright(user.username)} (${ROLE_NAMES[publicUser(user).role]}) hat sich auf ${chalk.whiteBright(ctx.body.deviceId)} angemeldet.`));
        broadcastDevices();
        return { token, user: publicUser(user) };
      }
    );

    // Changing the password asks for the current one, so a stolen session or token is not enough.
    scope.post(
      "/api/me/password",
      {
        body: t.object({ currentPassword: t.string().max(256), newPassword: t.string().max(256) }),
        response: {
          200: t.object({ message: t.string(), token: t.string().optional() }),
          400: t.problem(),
          401: t.problem(),
          429: t.problem(),
        },
      },
      (ctx) => {
        const { user, deviceId } = currentUser(ctx);
        if (!verifyLogin(user.username, ctx.body.currentPassword)) {
          throw problem(401, "invalid-credentials", "Das aktuelle Passwort ist falsch");
        }
        if (ctx.body.newPassword.length < 8) throw problem(400, "weak-password", "Das Passwort braucht mindestens 8 Zeichen");
        setPassword(user.id, ctx.body.newPassword);
        console.log(chalk.cyan(`[i] ${chalk.whiteBright(user.username)} hat das Passwort geändert.`));
        // Every other device has to log in again. The one asking keeps working with a fresh token.
        for (const device of onlineDevices(user.id)) {
          if (device.id !== deviceId) device.socket.close(CLOSE_POLICY, "Password changed");
        }
        return { message: "Passwort geändert", ...(deviceId ? { token: issueToken(user.id, deviceId) } : {}) };
      }
    );
  });

  app.get("/logout", (ctx) => {
    ctx.session.destroy();
    return ctx.redirect("/login");
  });

  app.register(
    (api) => {
      api.get("/me", { response: { 200: User, 401: t.problem() } }, (ctx) => publicUser(currentUser(ctx).user));

      // Every device that is linked to the account, connected or not.
      api.get("/devices", { response: { 200: t.array(LinkedDevice), 401: t.problem() } }, (ctx) =>
        linkedDevicesOf(currentUser(ctx).user.id)
      );

      api.delete(
        "/devices/:deviceId",
        { response: { 204: t.empty(), 401: t.problem(), 404: t.problem() } },
        (ctx) => {
          const { user } = currentUser(ctx);
          if (!unlinkDevice(user.id, ctx.params.deviceId)) throw problem(404, "unknown-device", "Dieses Gerät ist nicht verknüpft");
          deletePushToken(user.id, ctx.params.deviceId);
          getDevice(user.id, ctx.params.deviceId)?.socket?.close(CLOSE_POLICY, "Device removed");
          removeDevice(user.id, ctx.params.deviceId);
          broadcastDevices();
          return reply(204);
        }
      );

      // The device that stands for an account in the lists, or null for the automatic choice.
      const PrimaryBody = t.object({ deviceId: t.string().min(1).max(64).nullable() });
      const primaryResponse = { 200: User, 401: t.problem(), 403: t.problem(), 404: t.problem() };
      const applyPrimary = (userId, deviceId) => {
        if (deviceId !== null && !linkedDevices(userId).some((d) => d.deviceId === deviceId)) {
          throw problem(404, "unknown-device", "Dieses Gerät ist nicht verknüpft");
        }
        setPrimaryDevice(userId, deviceId);
        broadcastDevices();
        return publicUser(getUser(userId));
      };

      api.put("/me/primary-device", { body: PrimaryBody, response: primaryResponse }, (ctx) =>
        applyPrimary(currentUser(ctx).user.id, ctx.body.deviceId)
      );

      api.put("/users/:id/primary-device", { body: PrimaryBody, response: primaryResponse }, (ctx) => {
        requireCrew(ctx);
        const id = Number(ctx.params.id);
        if (!getUser(id)) throw problem(404, "unknown-user", "Dieses Konto gibt es nicht");
        return applyPrimary(id, ctx.body.deviceId);
      });

      // Every account with its role, for the crew. Creating, changing and removing is the admin's.
      api.get(
        "/users",
        { response: { 200: t.array(User.extend({ devices: t.number() })), 401: t.problem(), 403: t.problem() } },
        (ctx) => {
          requireCrew(ctx);
          return listUsers().map((u) => ({ ...publicUser(u), devices: linkedDevices(u.id).length }));
        }
      );

      api.get(
        "/users/:id/devices",
        { response: { 200: t.array(LinkedDevice), 401: t.problem(), 403: t.problem(), 404: t.problem() } },
        (ctx) => {
          requireCrew(ctx);
          const id = Number(ctx.params.id);
          if (!getUser(id)) throw problem(404, "unknown-user", "Dieses Konto gibt es nicht");
          return linkedDevicesOf(id);
        }
      );

      api.post(
        "/users",
        {
          body: t.object({
            username: t.string().max(64),
            password: t.string().max(256),
            displayName: t.string().max(64).optional(),
            role: Role.optional(),
          }),
          response: { 201: User, 400: t.problem(), 401: t.problem(), 403: t.problem(), 409: t.problem() },
        },
        (ctx) => {
          requireAdmin(ctx);
          try {
            const user = createUser(ctx.body);
            console.log(chalk.cyan(`[i] Konto ${chalk.whiteBright(user.username)} (${ROLE_NAMES[publicUser(user).role]}) angelegt.`));
            broadcastDevices();
            return reply(201, publicUser(user));
          } catch (error) {
            if (error.code === "taken") throw problem(409, "username-taken", error.message);
            if (error.code === "invalid") throw problem(400, "invalid-account", error.message);
            throw error;
          }
        }
      );

      // The admin edits any account: name, username, role and, for someone locked out, a new password.
      api.patch(
        "/users/:id",
        {
          body: ProfileBody.extend({ password: t.string().max(256).optional(), role: Role.optional() }),
          response: { 200: User, 400: t.problem(), 401: t.problem(), 403: t.problem(), 404: t.problem(), 409: t.problem() },
        },
        (ctx) => {
          const admin = requireAdmin(ctx);
          const id = Number(ctx.params.id);
          if (!getUser(id)) throw problem(404, "unknown-user", "Dieses Konto gibt es nicht");
          const { password, role, ...profile } = ctx.body;
          if (password !== undefined && password.length < 8) throw problem(400, "weak-password", "Das Passwort braucht mindestens 8 Zeichen");
          if (role !== undefined && id === admin.id && role !== "crew") throw problem(400, "own-account", "Der Admin bleibt in der Crew");
          let updated = applyProfile(id, profile);
          if (role !== undefined) {
            updated = publicUser(setRole(id, role));
            playerChanged(id);
          }
          if (password !== undefined) {
            setPassword(id, password);
            disconnectAccount(id, "Password changed");
          }
          return updated;
        }
      );

      api.delete(
        "/users/:id",
        { response: { 204: t.empty(), 400: t.problem(), 401: t.problem(), 403: t.problem(), 404: t.problem() } },
        (ctx) => {
          const admin = requireAdmin(ctx);
          const target = getUser(Number(ctx.params.id));
          if (!target) throw problem(404, "unknown-user", "Dieses Konto gibt es nicht");
          if (target.id === admin.id) throw problem(400, "own-account", "Der Admin kann sich nicht selbst entfernen");
          disconnectAccount(target.id, "Account removed");
          for (const device of allDevices(target.id)) removeDevice(target.id, device.id);
          deleteUser(target.id);
          broadcastDevices();
          checkProximity();
          return reply(204);
        }
      );

      api.patch(
        "/me",
        {
          body: ProfileBody,
          response: { 200: User, 400: t.problem(), 401: t.problem(), 409: t.problem() },
        },
        (ctx) => applyProfile(currentUser(ctx).user.id, ctx.body)
      );

      // "Gefasst": the hunted person is out of the game. Everyone with a phone hears about it with
      // a big alert, the caught person with one of their own. `notify: false` only marks it.
      api.put(
        "/players/:id/caught",
        {
          body: t.object({ caught: t.boolean(), notify: t.boolean().optional() }),
          response: { 200: t.object({ user: User, event: Event.nullable() }), 400: t.problem(), 401: t.problem(), 403: t.problem(), 404: t.problem() },
        },
        (ctx) => {
          const crew = requireCrew(ctx);
          const id = Number(ctx.params.id);
          const target = getUser(id);
          if (!target) throw problem(404, "unknown-user", "Dieses Konto gibt es nicht");
          if (!isPlayer(target) || target.role !== "hunted") throw problem(400, "not-hunted", "Nur Gejagte können gefasst werden");
          const { caught, notify = true } = ctx.body;
          const wasCaught = target.caught_at != null;
          const updated = setCaught(id, caught ? (target.caught_at ?? Date.now()) : null);
          const name = target.display_name;
          let event = null;
          if (caught !== wasCaught) {
            event = addEvent({ type: caught ? "caught" : "released", userId: id, createdBy: crew.id });
            console.log(chalk.magenta(`[!] ${name} ${caught ? "wurde gefasst" : "ist wieder frei"}.`));
            if (notify) {
              deliverAlert(recipients("all"), {
                kind: caught ? "caught" : "released",
                title: caught ? "Gefasst!" : "Wieder im Spiel",
                body: caught ? `${name} wurde gefasst` : `${name} ist wieder im Spiel`,
                eventId: event.id,
                custom: (userId) =>
                  userId === id
                    ? { title: caught ? "Du wurdest gefasst" : "Du bist wieder im Spiel", body: caught ? "Die Regie hat dich als gefasst markiert." : "Die Regie hat dich wieder freigegeben." }
                    : null,
              });
            }
            event = withAlert(event);
            toViewers({ type: "event", event, alert: false });
          }
          playerChanged(id);
          // No event when nothing changed (already caught, already free).
          return { user: publicUser(updated), event };
        }
      );

      // A new take: everybody free again. The log stays; DELETE /events empties it.
      api.post("/game/reset", { response: { 204: t.empty(), 401: t.problem(), 403: t.problem() } }, (ctx) => {
        const crew = requireCrew(ctx);
        resetCaught();
        console.log(chalk.magenta(`[!] ${crew.username} hat eine neue Runde gestartet.`));
        for (const user of listUsers()) sendMe(user.id);
        proximity.reset();
        lastPairs = "";
        broadcastDevices();
        checkProximity();
        return reply(204);
      });

      // A message from the crew: a big alert on the phones it goes to.
      api.post(
        "/messages",
        {
          body: t.object({
            target: t.enum(["all", "players", "hunters", "hunted", "crew", "user"]),
            userId: t.int().optional(),
            title: t.string().max(80).optional(),
            text: t.string().min(1).max(500),
          }),
          response: { 201: t.object({ event: Event }), 400: t.problem(), 401: t.problem(), 403: t.problem(), 404: t.problem() },
        },
        (ctx) => {
          const crew = requireCrew(ctx);
          const { target, userId, text } = ctx.body;
          const body = text.trim();
          if (!body) throw problem(400, "empty", "Die Nachricht ist leer");
          if (target === "user" && !getUser(userId ?? -1)) throw problem(404, "unknown-user", "Dieses Konto gibt es nicht");
          const to = recipients(target, userId);
          if (to.length === 0) throw problem(400, "no-recipients", "Niemand mit Handy in dieser Auswahl");
          const title = ctx.body.title?.trim() || "Nachricht der Regie";
          const label = { all: "an alle", players: "an alle Spieler", hunters: "an die Jäger", hunted: "an die Gejagten", crew: "an die Crew" }[target];
          const event = addEvent({
            type: "message",
            userId: target === "user" ? userId : null,
            text: label ? `${body} (${label})` : body,
            createdBy: crew.id,
          });
          deliverAlert(to, { kind: "message", title, body, eventId: event.id });
          const view = withAlert(event);
          toViewers({ type: "event", event: view, alert: false });
          return reply(201, { event: view });
        }
      );

      // The phone confirms an alert: on its screen ("received") or closed by the person ("seen").
      api.post(
        "/alerts/:id/ack",
        { body: t.object({ state: AlertState }), response: { 204: t.empty(), 401: t.problem(), 404: t.problem(), 429: t.problem() } },
        (ctx) => {
          const { user } = deviceAuth(ctx);
          if (!acknowledge(user.id, ctx.params.id, ctx.body.state)) throw problem(404, "unknown-alert", "Diese Meldung gibt es nicht");
          return reply(204);
        }
      );

      api.get(
        "/events",
        { query: t.object({ limit: t.number().min(1).max(1000).optional() }), response: { 200: t.array(Event), 401: t.problem(), 403: t.problem() } },
        (ctx) => {
          requireCrew(ctx);
          return listEvents({ limit: ctx.query.limit ?? 200 }).map(withAlert);
        }
      );

      api.delete("/events", { response: { 204: t.empty(), 401: t.problem(), 403: t.problem() } }, (ctx) => {
        requireAdmin(ctx);
        clearEvents();
        alertOfEvent.clear();
        toViewers({ type: "eventsCleared" });
        return reply(204);
      });

      const GameState = t.object({ settings: GameSettings, pairs: t.array(Pair) });
      api.get("/game", { response: { 200: GameState, 401: t.problem(), 403: t.problem() } }, (ctx) => {
        requireCrew(ctx);
        return { settings: gameSettings(), pairs: proximity.pairs() };
      });

      api.put(
        "/game/settings",
        { body: GameSettings, response: { 200: GameSettings, 400: t.problem(), 401: t.problem(), 403: t.problem() } },
        (ctx) => {
          requireCrew(ctx);
          const settings = saveGameSettings(ctx.body);
          // A new threshold starts the pairs afresh, so the warnings match it.
          proximity.reset();
          lastPairs = "";
          checkProximity();
          toViewers({ type: "settings", settings });
          return settings;
        }
      );

      // The tracks for After Effects and friends. from/to in ms; users is a comma list of ids
      // (all players when left out); interval thins the fixes out (s); scale is the time factor of
      // the AE script (seconds of real time per second of the comp).
      api.get(
        "/export",
        {
          query: t.object({
            format: t.enum(EXPORT_FORMATS),
            from: t.number().min(0),
            to: t.number().min(0),
            users: t.string().max(4000).optional(),
            interval: t.number().min(0).max(600).optional(),
            scale: t.number().min(0.01).max(3600).optional(),
            // The background map the dashboard rendered for the AE script: its file name in the
            // ZIP, light or dark, and the corners of the image.
            mapFile: t.string().max(120).optional(),
            mapTheme: t.enum(["light", "dark"]).optional(),
            mapWest: t.number().min(-180).max(180).optional(),
            mapEast: t.number().min(-180).max(180).optional(),
            mapNorth: t.number().min(-90).max(90).optional(),
            mapSouth: t.number().min(-90).max(90).optional(),
          }),
          response: { 400: t.problem(), 401: t.problem(), 403: t.problem() },
        },
        (ctx) => {
          const crew = requireCrew(ctx);
          const { format, from, to } = ctx.query;
          if (to <= from) throw problem(400, "bad-range", "Das Ende muss nach dem Anfang liegen");
          const ids = ctx.query.users
            ? [...new Set(ctx.query.users.split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0))]
            : listUsers().filter(isPlayer).map((u) => u.id);
          const data = buildExport({ userIds: ids, from, to, intervalMs: (ctx.query.interval ?? 0) * 1000 });
          const q = ctx.query;
          let map = null;
          if (q.mapFile !== undefined) {
            if (!/^[\w.-]+\.png$/.test(q.mapFile)) throw problem(400, "bad-map", "Ungültiger Name für das Kartenbild");
            const corners = [q.mapWest, q.mapEast, q.mapNorth, q.mapSouth];
            if (corners.some((c) => c === undefined) || q.mapEast <= q.mapWest || q.mapNorth <= q.mapSouth) {
              throw problem(400, "bad-map", "Die Ecken des Kartenbilds fehlen oder passen nicht");
            }
            map = {
              file: q.mapFile,
              dark: q.mapTheme === "dark",
              west: q.mapWest,
              east: q.mapEast,
              north: q.mapNorth,
              south: q.mapSouth,
              credit: "© OpenStreetMap-Mitwirkende · OpenFreeMap",
            };
          }
          const file = renderExport(data, format, { timeScale: q.scale ?? 1, map });
          console.log(chalk.cyan(`[i] ${chalk.whiteBright(crew.username)} hat ${format.toUpperCase()} exportiert (${data.people.length} Personen).`));
          return reply(200, Buffer.from(file.body, "utf8"), {
            "content-type": file.type,
            "content-disposition": `attachment; filename="${exportFileName(data, format)}"`,
            "cache-control": "no-store",
          });
        }
      );

      // From when to when there are positions at all, for the export dialog.
      api.get(
        "/export/range",
        { response: { 200: t.object({ first: t.number().nullable(), last: t.number().nullable() }), 401: t.problem(), 403: t.problem() } },
        (ctx) => {
          requireCrew(ctx);
          const range = historyRange();
          return { first: range?.first ?? null, last: range?.last ?? null };
        }
      );

      // The time view: which devices reported between from and to (ms), for its picker.
      const TimelineRange = t.object({ from: t.number().min(0), to: t.number().min(0) });
      api.get(
        "/timeline/devices",
        {
          query: TimelineRange,
          response: {
            200: t.array(
              t.object({
                userId: t.number(),
                deviceId: t.string(),
                name: t.string(),
                username: t.string(),
                role: Role,
                roleLabel: t.string(),
                caughtAt: t.number().nullable(),
                color: t.string(),
                count: t.number(),
                first: t.number(),
                last: t.number(),
              })
            ),
            400: t.problem(),
            401: t.problem(),
            403: t.problem(),
          },
        },
        (ctx) => {
          requireCrew(ctx);
          const { from, to } = ctx.query;
          if (to <= from) throw problem(400, "bad-range", "Das Ende muss nach dem Anfang liegen");
          return timelineDevices(from, to);
        }
      );

      // ...and the paths of the chosen ones. A POST, device names may hold any character.
      api.post(
        "/timeline",
        {
          body: t.object({
            from: t.number().min(0),
            to: t.number().min(0),
            devices: t.array(t.object({ userId: t.number(), deviceId: t.string().min(1).max(200) })).max(100),
          }),
          response: {
            200: t.array(t.object({ userId: t.number(), deviceId: t.string(), points: t.array(t.array(t.number().nullable())) })),
            400: t.problem(),
            401: t.problem(),
            403: t.problem(),
          },
        },
        (ctx) => {
          requireCrew(ctx);
          const { from, to, devices } = ctx.body;
          if (to <= from) throw problem(400, "bad-range", "Das Ende muss nach dem Anfang liegen");
          return timelineTracks(devices, from, to);
        }
      );

      api.post(
        "/auth/logout",
        { response: { 200: Message, 401: t.problem() } },
        (ctx) => {
          const { token } = deviceAuth(ctx);
          revokeToken(token);
          broadcastDevices();
          return { message: "Abgemeldet" };
        }
      );

      // The FCM registration token of the app, so the server can wake the phone and alert it.
      api.put(
        "/push-token",
        {
          body: t.object({ token: t.string().min(1).max(4096), platform: t.enum(PUSH_PLATFORMS) }),
          response: { 204: t.empty(), 401: t.problem(), 429: t.problem() },
        },
        (ctx) => {
          const { user, deviceId } = deviceAuth(ctx);
          setPushToken(user.id, deviceId, ctx.body.token, ctx.body.platform);
          return reply(204);
        }
      );

      api.delete("/push-token", { response: { 204: t.empty(), 401: t.problem(), 429: t.problem() } }, (ctx) => {
        const { user, deviceId } = deviceAuth(ctx);
        deletePushToken(user.id, deviceId);
        return reply(204);
      });

      api.get("/getData", { response: { 200: t.array(Device), 401: t.problem() } }, (ctx) =>
        serializeDevices(currentUser(ctx).user)
      );

      api.post(
        "/sendPing",
        {
          body: t.object({ deviceId: t.string().max(64).optional(), userId: t.number().optional() }).optional(),
          response: {
            200: t.object({ message: t.string(), devices: t.array(Device) }),
            202: Message,
            401: t.problem(),
            403: t.problem(),
            404: t.problem(),
            502: t.problem(),
          },
        },
        async (ctx) => {
          const user = requireCrew(ctx);
          const { deviceId, userId } = ctx.body ?? {};
          const reachable = onlineDevices();
          const only = deviceId ? { deviceId, userId } : null;
          const connected = only && reachable.some((d) => d.id === deviceId && (userId === undefined || d.userId === userId));
          // No socket: wake the phone with a push and wait for its background task to report.
          const wake = only && !connected && userId !== undefined && fcmEnabled() ? pushTokenOf(userId, deviceId) : null;
          if (wake) {
            const answer = waitForPosition(wake.userId, deviceId, config.pushWaitMs);
            const outcome = await sendWakeUp(wake, { from: user.display_name });
            if (outcome === "failed") {
              answer.cancel();
              throw problem(502, "push-failed", `${deviceId} konnte nicht geweckt werden, der Push-Dienst hat abgelehnt`);
            }
            if (await answer.done) {
              broadcastDevices();
              return { message: `Position von ${deviceId} angefragt`, devices: serializeDevices(user) };
            }
            return reply(202, { message: "Position angefragt, das Gerät hat noch nicht geantwortet" });
          }
          if (reachable.length === 0) return reply(202, { message: "Keine Geräte verbunden" });
          if (only && !connected) throw problem(404, "device-not-connected", `${deviceId} ist nicht verbunden`);
          const asked = await requestLocation({ only });
          broadcastDevices();
          return {
            message: deviceId ? `Position von ${deviceId} angefragt` : `Position von ${asked} Geräten angefragt`,
            devices: serializeDevices(user),
          };
        }
      );
    },
    {},
    { prefix: "/api" }
  );

  // Profile pictures belong to the account. Set from the app or the dashboard.
  app.register((avatars) => {
    avatars.register(rateLimit({ max: config.avatarRateLimit.max, window: config.avatarRateLimit.windowMs }));

    avatars.put(
      "/api/avatar",
      {
        body: t.binary().max(AVATAR_MAX_BYTES).accept(...AVATAR_TYPES),
        response: {
          200: t.object({ avatarUrl: t.string() }),
          400: t.problem(),
          401: t.problem(),
          413: t.problem(),
          415: t.problem(),
          429: t.problem(),
        },
      },
      (ctx) => {
        const { user } = currentUser(ctx);
        const type = String(ctx.headers["content-type"]).split(";")[0].trim().toLowerCase();
        if (!looksLike(type, ctx.body)) throw problem(400, "not-an-image", `Das ist kein ${type}`);
        const updated = setAvatar(user.id, Buffer.from(ctx.body), type);
        broadcastDevices();
        return { avatarUrl: publicUser(updated).avatarUrl };
      }
    );

    avatars.delete(
      "/api/avatar",
      { response: { 204: t.empty(), 401: t.problem(), 429: t.problem() } },
      (ctx) => {
        const { user } = currentUser(ctx);
        clearAvatar(user.id);
        broadcastDevices();
        return reply(204);
      }
    );

    avatars.get("/avatars/:userId", (ctx) => {
      const { user } = currentUser(ctx);
      const wanted = Number(ctx.params.userId);
      const avatar = isCrew(user) || wanted === user.id ? avatarFor(wanted) : null;
      if (!avatar) throw problem(404, "no-avatar", "Kein Profilbild");
      return reply(200, avatar.data, {
        "content-type": avatar.type,
        // The URL carries the version, a new picture gets a new URL.
        "cache-control": "private, max-age=31536000, immutable",
      });
    });
  });

  // Backups, for the admin (see backups.js). Every download is a fresh, consistent copy.
  const attachment = (name, size) => ({
    "content-type": "application/octet-stream",
    "content-disposition": `attachment; filename="${name}"`,
    "content-length": String(size),
    "cache-control": "no-store",
  });

  app.get("/api/admin/backup", { response: { 401: t.problem(), 403: t.problem() } }, async (ctx) => {
    const admin = requireAdmin(ctx);
    const backup = await downloadableBackup();
    console.log(chalk.cyan(`[i] ${chalk.whiteBright(admin.username)} hat ein Backup heruntergeladen.`));
    return reply(200, backup.chunks, attachment(backup.name, backup.size));
  });

  app.get("/api/admin/backups", { response: { 200: t.array(Backup), 401: t.problem(), 403: t.problem() } }, (ctx) => {
    requireAdmin(ctx);
    return listBackups();
  });

  app.get("/api/admin/backups/:name", { response: { 401: t.problem(), 403: t.problem(), 404: t.problem() } }, async (ctx) => {
    requireAdmin(ctx);
    const file = backupFile(ctx.params.name);
    if (!file) throw problem(404, "unknown-backup", "Dieses Backup gibt es nicht");
    const { size } = await fs.stat(file);
    return reply(200, createReadStream(file), attachment(ctx.params.name, size));
  });

  // The upload is checked and kept next to the database; the next start swaps it in.
  app.post(
    "/api/admin/restore",
    {
      body: t.stream().max(RESTORE_MAX_BYTES).accept("application/octet-stream"),
      response: { 202: Message, 400: t.problem(), 401: t.problem(), 403: t.problem(), 413: t.problem(), 415: t.problem() },
    },
    async (ctx) => {
      const admin = requireAdmin(ctx);
      try {
        await stageRestore(ctx.body);
      } catch (error) {
        if (error.code === "invalid-backup") throw problem(400, "invalid-backup", error.message);
        throw error;
      }
      console.log(chalk.yellow(`[!] ${chalk.whiteBright(admin.username)} hat ein Backup hochgeladen. Es ersetzt die Datenbank beim nächsten Start.`));
      return reply(202, { message: "Server neu starten, um es abzuschließen." });
    }
  );

  app.ws(
    "/",
    { origins: "*", message: ClientMessage, maxMessage: 32 * 1024, heartbeat: config.heartbeatMs },
    (socket, ctx) => {
      let account = null;
      let deviceId = null;
      let role = null;

      const refuse = (reason) => socket.close(CLOSE_POLICY, reason);

      const authenticate = (msg) => {
        if (msg.type !== "authenticate") return refuse("Unauthorized");

        if (msg.viewer) {
          const id = sessionUserId(ctx.session);
          if (id === null || !isCrew(getUser(id)) || !sameOrigin(ctx.req)) return refuse("Unauthorized");
          role = "viewer";
          account = id;
          viewers.set(socket, id);
          send(socket, { successful: true });
          send(socket, { type: "dataResponse", devices: serializeDevices(null) });
          send(socket, { type: "settings", settings: gameSettings() });
          send(socket, { type: "proximity", pairs: proximity.pairs() });
          return;
        }

        if (authFailures.blocked(ctx.ip)) return refuse("Too many attempts");
        const user = msg.deviceId && msg.token ? userForToken(msg.token, msg.deviceId) : null;
        if (!user) {
          authFailures.fail(ctx.ip);
          console.log(chalk.red(`[Failed] Unauthorized connection attempt from ${chalk.whiteBright(msg.deviceId || "Unknown")}`));
          return refuse("Unauthorized");
        }

        deviceId = msg.deviceId;
        account = user.id;
        role = "device";
        const replaced = attachSocket(account, deviceId, socket, msg.deviceType, msg.interval);
        const label = `${chalk.whiteBright(user.username)}/${chalk.whiteBright(deviceId)}`;
        if (replaced) {
          replaced.replaced = true;
          replaced.close(CLOSE_REPLACED, "Replaced by a newer connection");
        } else {
          console.log(chalk.greenBright(`[+] ${label} verbunden.`));
        }
        // What this server understands beyond the basics, and who the phone belongs to.
        send(socket, { successful: true, features: ["positionBatch", "alert"], me: publicUser(user) });
        replayAlerts(account, socket);
        broadcastDevices();
      };

      const handle = async (msg) => {
        switch (msg.type) {
          case "ping":
            send(socket, { type: "pong" });
            break;
          case "getData":
            send(socket, { type: "dataResponse", devices: serializeDevices(getUser(account)) });
            break;
          case "pingDevices":
            if (role !== "viewer") return;
            await requestLocation();
            broadcastDevices();
            break;
          case "updatePosition": {
            if (role !== "device") return;
            const at = fixTime(msg.recordedAt);
            updatePosition(account, deviceId, msg.latitude, msg.longitude, msg.accuracy ?? null, at);
            reported(account, deviceId);
            if (msg.battery) updateBattery(account, deviceId, msg.battery.level, msg.battery.charging);
            recordPosition(account, deviceId, msg.latitude, msg.longitude, at, fixExtras(msg));
            broadcastDevices();
            checkProximity();
            break;
          }
          case "positionBatch": {
            if (role !== "device") return;
            // Only the history: these fixes are older than what the map already shows.
            for (const p of msg.points) recordPosition(account, deviceId, p.latitude, p.longitude, fixTime(p.recordedAt), fixExtras(p));
            break;
          }
          case "updateBattery":
            if (role !== "device") return;
            updateBattery(account, deviceId, msg.level, msg.charging);
            broadcastDevices();
            break;
          case "locationError":
            console.log(chalk.yellow(`[!] ${chalk.whiteBright(deviceId)} hat keine Position: ${msg.message}`));
            break;
          case "alertAck":
            if (role !== "device") return;
            acknowledge(account, msg.id, msg.state);
            break;
        }
      };

      socket.on("message", (msg) => {
        if (!role) return authenticate(msg);
        handle(msg).catch((error) => console.error("Error handling message:", error));
      });

      socket.on("close", () => {
        if (role === "viewer") {
          viewers.delete(socket);
          return;
        }
        if (role === "device" && !socket.replaced && detachSocket(account, deviceId, socket)) {
          console.log(chalk.redBright(`[-] ${chalk.whiteBright(deviceId)} getrennt.`));
          broadcastDevices();
        }
      });
    }
  );

  function disconnectAccount(userId, reason) {
    for (const device of onlineDevices(userId)) device.socket.close(CLOSE_POLICY, reason);
    for (const [viewer, id] of viewers) if (userId === undefined || id === userId) viewer.close(CLOSE_POLICY, reason);
  }

  return {
    app,
    broadcastDevices,
    requestLocation,
    disconnectDevice(userId, id, reason = "Disconnected by server") {
      getDevice(userId, id)?.socket?.close(CLOSE_POLICY, reason);
    },
    // Closes every device socket and dashboard of one account, or of everyone.
    disconnectUser(userId, reason = "Logged out by server") {
      disconnectAccount(userId, reason);
    },
    resetAuthFailures: () => authFailures.reset(),
    stop() {
      clearTimeout(broadcastTimer);
      clearInterval(sweep);
      clearInterval(wakeSweep);
      broadcastTimer = null;
    },
  };
}

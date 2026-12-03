import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const envPath = path.join(rootDir, ".env");
const DEFAULT_PORT = 3012;

if (!fs.existsSync(envPath)) {
  fs.writeFileSync(envPath, `PORT=${DEFAULT_PORT}\n`, "utf8");
  console.log(".env file created with default values.");
}

dotenv.config({ path: envPath, quiet: true });

const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));

// The commit this server runs. The Docker image gets it as NEOPIN_COMMIT at build time,
// a checkout reads it from .git. Null when neither is there.
function gitCommit() {
  try {
    let gitDir = path.join(rootDir, ".git");
    // In a worktree .git is a file that points at the real one, branches live in its common dir.
    if (fs.statSync(gitDir).isFile()) {
      gitDir = path.resolve(rootDir, fs.readFileSync(gitDir, "utf8").replace(/^gitdir:\s*/, "").trim());
    }
    const commonFile = path.join(gitDir, "commondir");
    const commonDir = fs.existsSync(commonFile) ? path.resolve(gitDir, fs.readFileSync(commonFile, "utf8").trim()) : gitDir;
    const head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    if (!head.startsWith("ref: ")) return head;
    const ref = head.slice(5);
    for (const dir of [gitDir, commonDir]) {
      const loose = path.join(dir, ref);
      if (fs.existsSync(loose)) return fs.readFileSync(loose, "utf8").trim();
    }
    const packed = fs.readFileSync(path.join(commonDir, "packed-refs"), "utf8");
    return packed.split("\n").find((line) => line.endsWith(` ${ref}`))?.split(" ")[0] ?? null;
  } catch {
    return null;
  }
}

// "off", empty and unset all mean: not configured.
const envOrNull = (name) => {
  const value = (process.env[name] ?? "").trim();
  return value && value.toLowerCase() !== "off" ? value : null;
};

const envOff = (name) => ["off", "false", "no", "0"].includes((process.env[name] ?? "").trim().toLowerCase());

export const config = {
  version: pkg.version,
  commit: (process.env.NEOPIN_COMMIT || gitCommit() || "").slice(0, 40) || null,
  // When the Docker image was built, an ISO date. Null outside of Docker.
  builtAt: process.env.NEOPIN_BUILT_AT || null,
  port: Number(process.env.PORT) || DEFAULT_PORT,
  // Accounts, profile pictures, the location history and the events live in this SQLite file.
  dbPath: path.resolve(rootDir, process.env.DATABASE_PATH || "data/neopin.db"),
  // The admin that is created on the first start. A missing password is generated.
  adminUsername: process.env.ADMIN_USERNAME || "admin",
  adminPassword: process.env.ADMIN_PASSWORD || null,
  // Location history and events older than this are deleted at startup.
  historyDays: Number(process.env.HISTORY_DAYS) || 365,
  // Push notifications through Firebase Cloud Messaging: the service account key of the Firebase
  // project, as a file or inline JSON. Without either, push is off.
  fcmServiceAccountFile: envOrNull("FCM_SERVICE_ACCOUNT_FILE"),
  fcmServiceAccountJson: envOrNull("FCM_SERVICE_ACCOUNT_JSON"),
  // Overrides for tests: null takes them from the service account and Google's address.
  fcmUrl: null,
  fcmTokenUrl: null,
  // How long asking an offline device for its location waits for the answer.
  pushWaitMs: Number(process.env.PUSH_WAIT_MS) || 20 * 1000,
  // A hunter's or hunted person's phone that has not reported for this long is woken with a
  // silent push (at most once per this time), so it sends its position even when Android stopped
  // the app. "off" turns it off.
  wakeOfflineMs: envOff("WAKE_OFFLINE_MS") ? null : Math.max(15_000, Number(process.env.WAKE_OFFLINE_MS) || 60 * 1000),
  // How long an alert ("XY wurde gefasst", a message) is worth delivering to a phone that is
  // unreachable right now, in seconds.
  alertTtlS: Number(process.env.ALERT_TTL_S) || 10 * 60,
  // A copy of the database every night at 03:30 (server time) in backups/ next to it, the newest
  // BACKUP_KEEP stay. "off" turns it off; the download in the dashboard works either way.
  backups: !envOff("BACKUPS"),
  backupKeep: Math.max(1, Number(process.env.BACKUP_KEEP) || 7),
  // Only behind a reverse proxy: take the client IP and https from X-Forwarded-*.
  trustProxy: process.env.TRUST_PROXY === "true",
  // Send the dashboard cookie over HTTPS only. Turn on once the server sits behind TLS.
  secureCookies: process.env.SECURE_COOKIES === "true",
  // Sessions live in memory, so a fresh secret per start costs nothing.
  sessionSecret: crypto.randomBytes(32).toString("base64url"),
  // A shoot day is long: the dashboard stays signed in for 16 hours.
  sessionTtlMs: 16 * 60 * 60 * 1000,
  heartbeatMs: 30 * 1000,
  locationWaitMs: 2 * 1000,
  loginRateLimit: { windowMs: 60 * 1000, max: 5 },
  // Wrong logins over the socket and HTTP routes with a device token, per IP.
  deviceAuthLimit: { windowMs: 60 * 1000, max: 10 },
  // Profile picture uploads and downloads per IP.
  avatarRateLimit: { windowMs: 60 * 1000, max: 120 },
  // A device without an open socket still counts as online until two of its report
  // periods passed, plus some slack, and never shorter than minMs. Apps that do not
  // say how often they report are taken to report every defaultIntervalMs.
  onlineGrace: { minMs: 2 * 60 * 1000, slackMs: 60 * 1000, defaultIntervalMs: 2 * 60 * 1000 },
  // How often the server looks whether such a device has run out of time.
  statusSweepMs: 30 * 1000,
};

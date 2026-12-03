import fs from "fs";
import path from "path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.js";

let db = null;
// The file the open database lives in, ":memory:" in tests. Backups copy it.
let dbFile = null;

// role: "hunter" (Jäger), "hunted" (Gejagt) or "crew" (Regie, Kamera, alle anderen). Only crew
// accounts and the admin open the dashboard; hunters and hunted only send from their phones.
// caught_at: when a hunted person was caught (ms), NULL while still free.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    avatar_b64 TEXT,
    avatar_type TEXT,
    avatar_version TEXT,
    is_admin INTEGER NOT NULL DEFAULT 0,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    primary_device_id TEXT,
    role TEXT NOT NULL DEFAULT 'crew',
    caught_at INTEGER,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tokens (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    device_type TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS tokens_user ON tokens(user_id);
  CREATE TABLE IF NOT EXISTS positions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    ts INTEGER NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    accuracy REAL,
    speed REAL,
    altitude REAL,
    altitude_accuracy REAL
  );
  CREATE INDEX IF NOT EXISTS positions_lookup ON positions(user_id, device_id, ts);
  CREATE INDEX IF NOT EXISTS positions_time ON positions(ts);
  CREATE TABLE IF NOT EXISTS device_battery (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    level REAL NOT NULL,
    charging INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, device_id)
  );
  CREATE TABLE IF NOT EXISTS push_tokens (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    token TEXT NOT NULL,
    platform TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, device_id)
  );
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  -- What happened during a shoot, for the log in the dashboard and as markers in the export.
  -- type: caught, released, proximity, message. user_id is the person it is about (the hunted
  -- one for proximity), other_id the hunter for proximity, distance_m how close they came.
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    type TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    other_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    distance_m REAL,
    text TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
  );
  CREATE INDEX IF NOT EXISTS events_time ON events(ts);
`;

const columnsOf = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

// ":memory:" gives tests a clean database. Anything else is a file path.
export function initDb(file = config.dbPath) {
  closeDb();
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  dbFile = file;
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(SCHEMA);
  // Databases of the original NeoPin: the columns this version added. Tables of features that
  // are gone (timeline, transit, places, ...) stay untouched and unused.
  const users = columnsOf("users");
  if (!users.includes("is_admin")) {
    db.exec("ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0");
    db.exec("UPDATE users SET is_admin = 1 WHERE id = (SELECT MIN(id) FROM users)");
  }
  if (!users.includes("must_change_password")) db.exec("ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0");
  if (!users.includes("primary_device_id")) db.exec("ALTER TABLE users ADD COLUMN primary_device_id TEXT");
  if (!users.includes("role")) db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'crew'");
  if (!users.includes("caught_at")) db.exec("ALTER TABLE users ADD COLUMN caught_at INTEGER");
  if (!columnsOf("tokens").includes("device_type")) db.exec("ALTER TABLE tokens ADD COLUMN device_type TEXT");
  const positions = columnsOf("positions");
  for (const column of ["accuracy", "speed", "altitude", "altitude_accuracy"]) {
    if (!positions.includes(column)) db.exec(`ALTER TABLE positions ADD COLUMN ${column} REAL`);
  }
  return db;
}

export function getDb() {
  return db ?? initDb();
}

export function currentDbFile() {
  getDb();
  return dbFile;
}

export function closeDb() {
  db?.close();
  db = null;
  dbFile = null;
}

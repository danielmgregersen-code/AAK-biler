// Database: SQLite via Node's indbyggede node:sqlite (ingen eksterne pakker).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
fs.mkdirSync(DATA_DIR, { recursive: true });
export const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'aak-biler.db');

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

// Kategorier i "lister" (svarer til DimValg-arket).
export const CATEGORIES = {
  model: 'Bilmodeller',
  vaerksted: 'Forhandlere / værksteder',
  drivmiddel: 'Drivmidler',
  adresse: 'Adresser / afdelinger',
};
export const DAEK = ['Vinter', 'Sommer'];

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pin_hash TEXT,
  role TEXT NOT NULL DEFAULT 'ansvarlig' CHECK (role IN ('ansvarlig','admin')),
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS options (
  id INTEGER PRIMARY KEY,
  category TEXT NOT NULL,
  value TEXT NOT NULL,
  extra TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE (category, value)
);
CREATE TABLE IF NOT EXISTS cars (
  id INTEGER PRIMARY KEY,
  regnr TEXT NOT NULL UNIQUE COLLATE NOCASE,
  model TEXT,
  drivmiddel TEXT,
  vaerksted TEXT,
  adresse TEXT,
  user_id INTEGER REFERENCES users(id),
  daek TEXT,
  service_km INTEGER,
  service_dato TEXT,
  service_bestilt TEXT,
  skade_bestilt INTEGER NOT NULL DEFAULT 0,
  skade_note TEXT,
  note TEXT,
  vask_interval INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS washes (
  id INTEGER PRIMARY KEY,
  car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
  dato TEXT NOT NULL,
  km INTEGER,
  udstyr_ok INTEGER,
  sort_mappe_ok INTEGER,
  vildtfloejte_ok INTEGER,
  udstyr_note TEXT,
  skadetjek_ok INTEGER,
  silhuet_ok INTEGER,
  ny_skade INTEGER,
  ny_skade_note TEXT,
  skade_udbedret TEXT,
  note TEXT,
  user_id INTEGER REFERENCES users(id),
  imported INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS washes_car_dato ON washes(car_id, dato);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  car_id INTEGER REFERENCES cars(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id),
  at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  field TEXT NOT NULL,
  old TEXT,
  new TEXT,
  source TEXT
);
CREATE INDEX IF NOT EXISTS events_car ON events(car_id);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
`);

// Små migreringer til eksisterende databaser
const carCols = db.prepare('PRAGMA table_info(cars)').all().map((c) => c.name);
if (!carCols.includes('vask_interval')) db.exec('ALTER TABLE cars ADD COLUMN vask_interval INTEGER NOT NULL DEFAULT 1');

export const DEFAULT_SETTINGS = {
  service_varsel_km: '1500', // varsl når der er færre km end dette til service
  service_varsel_dage: '30', // varsl når der er færre dage end dette til service
  km_spring_advarsel: '5000', // advar ved indtastning hvis km stiger mere end dette siden sidst
};
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
  db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)').run(k, v);
}

export function getSettings() {
  const out = {};
  for (const r of db.prepare('SELECT key, value FROM settings').all()) out[r.key] = r.value;
  return out;
}

export function tx(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

/** Tilføjer beregnede felter (seneste vask, tjek, servicestatus) til en liste af biler. */
export function enrichCars(cars, { now = today() } = {}) {
  if (!cars.length) return cars;
  const s = getSettings();
  const warnKm = Number(s.service_varsel_km) || 1500;
  const warnDays = Number(s.service_varsel_dage) || 30;
  const month = now.slice(0, 7);

  const ids = cars.map((c) => c.id);
  const ph = ids.map(() => '?').join(',');
  const washes = db
    .prepare(`SELECT car_id, dato, km, udstyr_ok, sort_mappe_ok, vildtfloejte_ok, skadetjek_ok, silhuet_ok, udstyr_note, ny_skade, ny_skade_note
              FROM washes WHERE car_id IN (${ph}) ORDER BY dato, id`)
    .all(...ids);
  const byCar = new Map();
  for (const w of washes) {
    if (!byCar.has(w.car_id)) byCar.set(w.car_id, []);
    byCar.get(w.car_id).push(w);
  }

  for (const c of cars) {
    const ws = byCar.get(c.id) || [];
    const last = ws[ws.length - 1];
    c.seneste_vask = last?.dato || null;
    let km = null;
    for (const w of ws) if (w.km != null) km = w.km;
    c.seneste_km = km;
    c.vasket_denne_maaned = ws.some((w) => w.dato.startsWith(month));
    // Vask er "i orden", hvis bilen er vasket inden for sit interval (1 = hver måned, 2 = hver 2. måned ...)
    const idx = (d) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1;
    const interval = Math.max(1, c.vask_interval || 1);
    c.vask_ok = !!last && idx(now) - idx(last.dato) < interval;
    c.seneste_udstyrstjek = [...ws].reverse().find((w) => w.udstyr_ok && w.sort_mappe_ok && w.vildtfloejte_ok)?.dato || null;
    c.seneste_skadetjek = [...ws].reverse().find((w) => w.skadetjek_ok && w.silhuet_ok)?.dato || null;
    // Bemærkninger fra seneste vask (manglende udstyr, nye skader)
    const notes = [];
    if (last?.udstyr_note) notes.push('Udstyr: ' + last.udstyr_note);
    if (last?.ny_skade) notes.push('Ny skade' + (last.ny_skade_note ? ': ' + last.ny_skade_note : ''));
    c.bemaerkninger = notes;

    // Servicestatus
    let status = 'ok';
    const reasons = [];
    if (c.service_km == null && !c.service_dato) status = 'ukendt';
    if (c.service_km != null && km != null) {
      const left = c.service_km - km;
      c.km_til_service = left;
      if (left <= 0) { status = 'forfalden'; reasons.push(`${fmtNum(-left)} km over`); }
      else if (left <= warnKm) { status = 'snart'; reasons.push(`${fmtNum(left)} km tilbage`); }
    }
    if (c.service_dato) {
      const d = daysBetween(now, c.service_dato);
      c.dage_til_service = d;
      if (d < 0) { status = 'forfalden'; reasons.push(`dato overskredet`); }
      else if (d <= warnDays && status !== 'forfalden') { status = 'snart'; reasons.push(`${d} dage tilbage`); }
    }
    c.service_status = status;
    c.service_aarsag = reasons.join(', ');
    c.service_bestilt_passeret = !!(c.service_bestilt && c.service_bestilt < now);
  }
  return cars;
}

export function fmtNum(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function logEvent(carId, userId, field, oldV, newV, source) {
  const o = oldV == null ? null : String(oldV);
  const n = newV == null ? null : String(newV);
  if (o === n) return;
  db.prepare('INSERT INTO events(car_id, user_id, field, old, new, source) VALUES (?,?,?,?,?,?)').run(carId, userId, field, o, n, source);
}

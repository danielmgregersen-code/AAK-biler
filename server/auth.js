// Login med navn + PIN-kode. PIN gemmes som scrypt-hash; sessioner i databasen.
import crypto from 'node:crypto';
import { db } from './db.js';

const SESSION_DAYS = 30;

export function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

export function checkPin(pin, stored) {
  if (!stored) return false;
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(String(pin), salt, 32);
  const ref = Buffer.from(hash, 'hex');
  return ref.length === test.length && crypto.timingSafeEqual(ref, test);
}

export function validPin(pin) {
  return /^\d{4,8}$/.test(String(pin || ''));
}

export function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = Date.now() + SESSION_DAYS * 86400000;
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
  db.prepare('INSERT INTO sessions(token, user_id, expires) VALUES (?,?,?)').run(token, userId, expires);
  return { token, maxAge: SESSION_DAYS * 86400 };
}

export function destroySession(token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

export function userFromToken(token) {
  if (!token) return null;
  return (
    db
      .prepare(
        `SELECT u.id, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token = ? AND s.expires > ? AND u.active = 1`
      )
      .get(token, Date.now()) || null
  );
}

// Simpel beskyttelse mod at gætte PIN: max 8 forkerte forsøg pr. bruger pr. 15 min.
const attempts = new Map();
export function tooManyAttempts(key) {
  const now = Date.now();
  const list = (attempts.get(key) || []).filter((t) => now - t < 15 * 60000);
  attempts.set(key, list);
  return list.length >= 8;
}
export function registerFailed(key) {
  const list = attempts.get(key) || [];
  list.push(Date.now());
  attempts.set(key, list);
}
export function clearAttempts(key) {
  attempts.delete(key);
}

/** Sørger for at der altid findes mindst én administrator. */
export function ensureAdmin() {
  const n = db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active = 1").get().n;
  if (n > 0) return null;
  const pin = process.env.ADMIN_PIN && validPin(process.env.ADMIN_PIN) ? process.env.ADMIN_PIN : '0000';
  const existing = db.prepare("SELECT id FROM users WHERE name = 'Administrator'").get();
  if (existing) db.prepare("UPDATE users SET role='admin', active=1, pin_hash=? WHERE id=?").run(hashPin(pin), existing.id);
  else db.prepare("INSERT INTO users(name, pin_hash, role) VALUES ('Administrator', ?, 'admin')").run(hashPin(pin));
  return pin;
}

// REST-API. Alle svar er JSON (bortset fra CSV-eksport).
import { db, tx, CATEGORIES, DAEK, enrichCars, getSettings, logEvent, today, DEFAULT_SETTINGS } from './db.js';
import {
  checkPin, createSession, destroySession, hashPin, validPin,
  tooManyAttempts, registerFailed, clearAttempts,
} from './auth.js';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (msg) => { throw new HttpError(400, msg); };

const routes = [];
const route = (method, pattern, opts, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
  routes.push({ method, re, keys, handler, ...opts });
};

export function findRoute(method, pathname) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = pathname.match(r.re);
    if (m) {
      const params = {};
      r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
      return { ...r, params };
    }
  }
  return null;
}

// ---------- Hjælpere til validering ----------
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const optDate = (v, name) => {
  if (v === null || v === '' || v === undefined) return null;
  if (!isDate(v)) bad(`Ugyldig dato i "${name}"`);
  return v;
};
const optInt = (v, name) => {
  if (v === null || v === '' || v === undefined) return null;
  const n = Number(String(v).replace(/[.\s]/g, ''));
  if (!Number.isInteger(n) || n < 0 || n > 2000000) bad(`Ugyldigt tal i "${name}"`);
  return n;
};
const bool = (v) => (v === null || v === undefined ? null : v ? 1 : 0);
const str = (v, max = 500) => (v === null || v === undefined ? null : String(v).trim().slice(0, max) || null);
const normRegnr = (v) => String(v || '').toUpperCase().replace(/\s+/g, '');

function getCar(id) {
  const car = db.prepare('SELECT c.*, u.name AS ansvarlig FROM cars c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ?').get(Number(id));
  if (!car) throw new HttpError(404, 'Bilen findes ikke');
  return car;
}

const CAR_SELECT = 'SELECT c.*, u.name AS ansvarlig FROM cars c LEFT JOIN users u ON u.id = c.user_id';

function updateCarFields(car, changes, userId, source) {
  const allowed = ['regnr', 'model', 'drivmiddel', 'vaerksted', 'adresse', 'user_id', 'daek', 'service_km', 'service_dato',
    'service_bestilt', 'skade_bestilt', 'skade_note', 'note', 'vask_interval', 'active'];
  const sets = [];
  const vals = [];
  for (const k of allowed) {
    if (!(k in changes)) continue;
    const v = changes[k];
    if (String(car[k] ?? '') === String(v ?? '')) continue;
    sets.push(`${k} = ?`);
    vals.push(v);
    let oldV = car[k], newV = v;
    if (k === 'user_id') {
      const name = (id) => (id ? db.prepare('SELECT name FROM users WHERE id=?').get(id)?.name : null);
      oldV = name(oldV); newV = name(newV);
    }
    logEvent(car.id, userId, k, oldV, newV, source);
  }
  if (!sets.length) return false;
  sets.push("updated_at = datetime('now','localtime')");
  db.prepare(`UPDATE cars SET ${sets.join(', ')} WHERE id = ?`).run(...vals, car.id);
  return true;
}

// Felter som den bilansvarlige selv må rette (resten styres centralt).
function parseAnsvarligFelter(b) {
  const out = {};
  if ('daek' in b) {
    if (b.daek !== null && !DAEK.includes(b.daek)) bad('Ugyldig dæktype');
    out.daek = b.daek;
  }
  if ('service_km' in b) out.service_km = optInt(b.service_km, 'Næste service km');
  if ('service_dato' in b) out.service_dato = optDate(b.service_dato, 'Næste service dato');
  if ('service_bestilt' in b) out.service_bestilt = optDate(b.service_bestilt, 'Bestilt service/syn');
  if ('skade_bestilt' in b) out.skade_bestilt = b.skade_bestilt ? 1 : 0;
  if ('skade_note' in b) out.skade_note = str(b.skade_note);
  if (out.skade_bestilt === 0) out.skade_note = null;
  return out;
}

// ---------- Login ----------
route('GET', '/api/login-navne', { public: true }, () =>
  db.prepare('SELECT id, name FROM users WHERE active = 1 ORDER BY name').all()
);

route('POST', '/api/login', { public: true }, ({ body, res }) => {
  const id = Number(body.user_id);
  const key = 'u' + id;
  if (tooManyAttempts(key)) throw new HttpError(429, 'For mange forkerte forsøg. Vent 15 minutter og prøv igen.');
  const u = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(id);
  if (!u || !checkPin(body.pin, u.pin_hash)) {
    registerFailed(key);
    throw new HttpError(401, 'Forkert PIN-kode');
  }
  clearAttempts(key);
  const s = createSession(u.id);
  res.setCookie('sid', s.token, s.maxAge);
  return { id: u.id, name: u.name, role: u.role };
});

route('POST', '/api/logout', { public: true }, ({ token, res }) => {
  destroySession(token);
  res.setCookie('sid', '', 0);
  return { ok: true };
});

route('GET', '/api/mig', {}, ({ user }) => user);

route('POST', '/api/mig/pin', {}, ({ user, body }) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(user.id);
  if (!checkPin(body.gammel, u.pin_hash)) bad('Den nuværende PIN-kode er forkert');
  if (!validPin(body.ny)) bad('Den nye PIN-kode skal være 4-8 cifre');
  db.prepare('UPDATE users SET pin_hash=? WHERE id=?').run(hashPin(body.ny), user.id);
  return { ok: true };
});

// ---------- Fælles data ----------
route('GET', '/api/lister', {}, () => {
  const opts = db.prepare('SELECT id, category, value, extra, sort, active FROM options ORDER BY category, sort, value').all();
  const lister = {};
  for (const c of Object.keys(CATEGORIES)) lister[c] = opts.filter((o) => o.category === c);
  const s = getSettings();
  return { lister, kategorier: CATEGORIES, daek: DAEK, indstillinger: s, idag: today() };
});

// ---------- Bilansvarlig ----------
route('GET', '/api/biler', {}, ({ user, query }) => {
  const alle = query.get('alle') === '1';
  const cars = alle
    ? db.prepare(`${CAR_SELECT} WHERE c.active = 1 ORDER BY c.adresse, c.regnr`).all()
    : db.prepare(`${CAR_SELECT} WHERE c.active = 1 AND c.user_id = ? ORDER BY c.adresse, c.regnr`).all(user.id);
  return enrichCars(cars);
});

route('GET', '/api/biler/:id', {}, ({ params }) => {
  const car = enrichCars([getCar(params.id)])[0];
  car.vaske = db
    .prepare(`SELECT w.*, u.name AS bruger FROM washes w LEFT JOIN users u ON u.id = w.user_id
              WHERE w.car_id = ? ORDER BY w.dato DESC, w.id DESC LIMIT 40`)
    .all(car.id);
  car.haendelser = db
    .prepare(`SELECT e.*, u.name AS bruger FROM events e LEFT JOIN users u ON u.id = e.user_id
              WHERE e.car_id = ? ORDER BY e.id DESC LIMIT 40`)
    .all(car.id);
  return car;
});

route('POST', '/api/biler/:id/vask', {}, ({ user, params, body }) => {
  const car = getCar(params.id);
  if (!car.active) bad('Bilen er udfaset');
  const dato = optDate(body.dato, 'Dato');
  if (!dato) bad('Vælg en dato for vasken');
  if (dato > today()) bad('Datoen for vasken kan ikke ligge i fremtiden');
  const km = optInt(body.km, 'Kilometerstand');
  if (km == null) bad('Skriv kilometerstanden');

  const udbedret = body.skade_udbedret ?? null;
  if (udbedret !== null && !['ja', 'nej', 'ved_ikke'].includes(udbedret)) bad('Ugyldigt svar om skade');

  const felter = parseAnsvarligFelter(body.bil || {});
  if (udbedret === 'ja') { felter.skade_bestilt = 0; felter.skade_note = null; }

  return tx(() => {
    const r = db
      .prepare(
        `INSERT INTO washes(car_id, dato, km, udstyr_ok, sort_mappe_ok, vildtfloejte_ok, udstyr_note,
          skadetjek_ok, silhuet_ok, ny_skade, ny_skade_note, skade_udbedret, note, user_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(car.id, dato, km, bool(body.udstyr_ok), bool(body.sort_mappe_ok), bool(body.vildtfloejte_ok), str(body.udstyr_note),
        bool(body.skadetjek_ok), bool(body.silhuet_ok), bool(body.ny_skade), str(body.ny_skade_note), udbedret, str(body.note), user.id);
    updateCarFields(car, felter, user.id, 'vask');
    return { ok: true, id: Number(r.lastInsertRowid) };
  });
});

route('PATCH', '/api/biler/:id', {}, ({ user, params, body }) => {
  const car = getCar(params.id);
  const felter = parseAnsvarligFelter(body);
  updateCarFields(car, felter, user.id, 'ret');
  return { ok: true };
});

route('DELETE', '/api/vask/:id', {}, ({ user, params }) => {
  const w = db.prepare("SELECT *, (julianday('now','localtime') - julianday(created_at)) AS alder FROM washes WHERE id=?").get(Number(params.id));
  if (!w) throw new HttpError(404, 'Registreringen findes ikke');
  if (user.role !== 'admin' && !(w.user_id === user.id && w.alder < 7))
    throw new HttpError(403, 'Du kan kun slette dine egne registreringer de første 7 dage. Kontakt en administrator.');
  db.prepare('DELETE FROM washes WHERE id=?').run(w.id);
  logEvent(w.car_id, user.id, 'vask slettet', `${w.dato} / ${w.km ?? ''} km`, null, 'slet');
  return { ok: true };
});

// ---------- Administration ----------
const admin = { admin: true };

route('GET', '/api/admin/oversigt', admin, ({ query }) => {
  const aar = Number(query.get('aar')) || new Date().getFullYear();
  const cars = enrichCars(db.prepare(`${CAR_SELECT} ORDER BY u.name, c.adresse, c.regnr`).all());
  // Seneste vask pr. måned (som månedskolonnerne i masterarket)
  const rows = db
    .prepare(`SELECT car_id, dato, km FROM washes WHERE dato >= ? AND dato < ? ORDER BY dato, id`)
    .all(`${aar}-01-01`, `${aar + 1}-01-01`);
  const maaneder = {};
  for (const r of rows) {
    const m = Number(r.dato.slice(5, 7));
    (maaneder[r.car_id] ||= {})[m] = { dato: r.dato, km: r.km };
  }
  const aarListe = db.prepare("SELECT DISTINCT substr(dato,1,4) a FROM washes ORDER BY a").all().map((r) => Number(r.a));
  if (!aarListe.includes(new Date().getFullYear())) aarListe.push(new Date().getFullYear());
  const brugere = db.prepare('SELECT id, name, role, active FROM users ORDER BY name').all();
  return { aar, aarListe, biler: cars, maaneder, brugere };
});

function parseAdminCar(b) {
  const c = parseAnsvarligFelter(b);
  if ('regnr' in b) {
    c.regnr = normRegnr(b.regnr);
    if (!/^[A-ZÆØÅ0-9]{2,10}$/.test(c.regnr)) bad('Ugyldigt registreringsnummer');
  }
  for (const k of ['model', 'drivmiddel', 'vaerksted', 'adresse']) if (k in b) c[k] = str(b[k]);
  if ('note' in b) c.note = str(b.note, 2000);
  if ('user_id' in b) {
    c.user_id = b.user_id ? Number(b.user_id) : null;
    if (c.user_id && !db.prepare('SELECT 1 FROM users WHERE id=?').get(c.user_id)) bad('Ukendt bilansvarlig');
  }
  if ('active' in b) c.active = b.active ? 1 : 0;
  if ('vask_interval' in b) {
    c.vask_interval = Number(b.vask_interval);
    if (![1, 2, 3, 6].includes(c.vask_interval)) bad('Ugyldigt vaskeinterval');
  }
  return c;
}

route('POST', '/api/admin/biler', admin, ({ user, body }) => {
  const c = parseAdminCar(body);
  if (!c.regnr) bad('Skriv registreringsnummer');
  if (db.prepare('SELECT 1 FROM cars WHERE regnr = ?').get(c.regnr)) bad(`${c.regnr} findes allerede`);
  const r = db.prepare("INSERT INTO cars(regnr, updated_at) VALUES (?, datetime('now','localtime'))").run(c.regnr);
  const id = Number(r.lastInsertRowid);
  logEvent(id, user.id, 'oprettet', null, c.regnr, 'admin');
  updateCarFields(getCar(id), c, user.id, 'admin');
  return { ok: true, id };
});

route('PUT', '/api/admin/biler/:id', admin, ({ user, params, body }) => {
  const car = getCar(params.id);
  const c = parseAdminCar(body);
  if (c.regnr && c.regnr !== car.regnr && db.prepare('SELECT 1 FROM cars WHERE regnr = ? AND id <> ?').get(c.regnr, car.id))
    bad(`${c.regnr} findes allerede`);
  updateCarFields(car, c, user.id, 'admin');
  return { ok: true };
});

route('GET', '/api/admin/brugere', admin, () =>
  db.prepare(`SELECT u.id, u.name, u.role, u.active, (SELECT COUNT(*) FROM cars c WHERE c.user_id = u.id AND c.active = 1) AS antal_biler
              FROM users u ORDER BY u.active DESC, u.name`).all()
);

function saveUser(body, id) {
  const name = str(body.name, 100);
  if (!name) bad('Skriv et navn');
  const role = body.role === 'admin' ? 'admin' : 'ansvarlig';
  const active = body.active === false ? 0 : 1;
  if (body.pin && !validPin(body.pin)) bad('PIN-koden skal være 4-8 cifre');
  const dup = db.prepare('SELECT id FROM users WHERE name = ? AND id <> ?').get(name, id || 0);
  if (dup) bad('Der findes allerede en bruger med det navn');
  if (id) {
    const cur = db.prepare('SELECT * FROM users WHERE id=?').get(id);
    if (!cur) throw new HttpError(404, 'Brugeren findes ikke');
    if (cur.role === 'admin' && (role !== 'admin' || !active)) {
      const n = db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND active=1 AND id<>?").get(id).n;
      if (n === 0) bad('Der skal være mindst én aktiv administrator');
    }
    db.prepare('UPDATE users SET name=?, role=?, active=? WHERE id=?').run(name, role, active, id);
    if (body.pin) db.prepare('UPDATE users SET pin_hash=? WHERE id=?').run(hashPin(body.pin), id);
    if (!active) db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
    return id;
  }
  if (!body.pin) bad('Giv brugeren en PIN-kode');
  return Number(db.prepare('INSERT INTO users(name, role, active, pin_hash) VALUES (?,?,?,?)').run(name, role, active, hashPin(body.pin)).lastInsertRowid);
}
route('POST', '/api/admin/brugere', admin, ({ body }) => ({ ok: true, id: saveUser(body) }));
route('PUT', '/api/admin/brugere/:id', admin, ({ body, params }) => ({ ok: true, id: saveUser(body, Number(params.id)) }));

route('POST', '/api/admin/lister', admin, ({ body }) => {
  if (!CATEGORIES[body.category]) bad('Ukendt liste');
  const value = str(body.value, 200);
  if (!value) bad('Skriv en værdi');
  if (db.prepare('SELECT 1 FROM options WHERE category=? AND value=?').get(body.category, value)) bad('Værdien findes allerede');
  const sort = db.prepare('SELECT COALESCE(MAX(sort),0)+1 s FROM options WHERE category=?').get(body.category).s;
  db.prepare('INSERT INTO options(category, value, extra, sort) VALUES (?,?,?,?)').run(body.category, value, str(body.extra), sort);
  return { ok: true };
});

route('PUT', '/api/admin/lister/:id', admin, ({ body, params, user }) => {
  const o = db.prepare('SELECT * FROM options WHERE id=?').get(Number(params.id));
  if (!o) throw new HttpError(404, 'Findes ikke');
  const value = 'value' in body ? str(body.value, 200) : o.value;
  if (!value) bad('Skriv en værdi');
  if (value !== o.value && db.prepare('SELECT 1 FROM options WHERE category=? AND value=? AND id<>?').get(o.category, value, o.id))
    bad('Værdien findes allerede');
  const extra = 'extra' in body ? str(body.extra) : o.extra;
  const active = 'active' in body ? (body.active ? 1 : 0) : o.active;
  const sort = 'sort' in body ? Number(body.sort) || 0 : o.sort;
  tx(() => {
    db.prepare('UPDATE options SET value=?, extra=?, active=?, sort=? WHERE id=?').run(value, extra, active, sort, o.id);
    // Omdøbning slår igennem på alle biler, der bruger værdien.
    if (value !== o.value) {
      const col = { model: 'model', vaerksted: 'vaerksted', drivmiddel: 'drivmiddel', adresse: 'adresse' }[o.category];
      const affected = db.prepare(`SELECT id FROM cars WHERE ${col} = ?`).all(o.value);
      db.prepare(`UPDATE cars SET ${col} = ? WHERE ${col} = ?`).run(value, o.value);
      for (const c of affected) logEvent(c.id, user.id, col, o.value, value, 'omdøbt liste');
      if (o.category === 'drivmiddel') db.prepare("UPDATE options SET extra=? WHERE category='model' AND extra=?").run(value, o.value);
    }
  });
  return { ok: true };
});

route('PUT', '/api/admin/indstillinger', admin, ({ body }) => {
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    if (!(k in body)) continue;
    const n = Number(body[k]);
    if (!Number.isFinite(n) || n < 0) bad('Ugyldig værdi');
    db.prepare('UPDATE settings SET value=? WHERE key=?').run(String(Math.round(n)), k);
  }
  return { ok: true };
});

route('GET', '/api/admin/historik', admin, ({ query }) => {
  const limit = Math.min(Number(query.get('limit')) || 200, 1000);
  return db
    .prepare(`SELECT e.*, u.name AS bruger, c.regnr FROM events e LEFT JOIN users u ON u.id=e.user_id
              LEFT JOIN cars c ON c.id = e.car_id ORDER BY e.id DESC LIMIT ?`)
    .all(limit);
});

route('GET', '/api/admin/seneste-vaske', admin, () =>
  db.prepare(`SELECT w.id, w.dato, w.km, w.created_at, w.udstyr_note, w.ny_skade, w.ny_skade_note, w.note, c.regnr, c.id AS car_id, u.name AS bruger
              FROM washes w JOIN cars c ON c.id=w.car_id LEFT JOIN users u ON u.id=w.user_id
              WHERE w.imported = 0 ORDER BY w.created_at DESC, w.id DESC LIMIT 100`).all()
);

const MDR = ['JANUAR', 'FEBRUAR', 'MARTS', 'APRIL', 'MAJ', 'JUNI', 'JULI', 'AUGUST', 'SEPTEMBER', 'OKTOBER', 'NOVEMBER', 'DECEMBER'];
route('GET', '/api/admin/eksport.csv', admin, ({ query, res }) => {
  const aar = Number(query.get('aar')) || new Date().getFullYear();
  const cars = enrichCars(db.prepare(`${CAR_SELECT} WHERE c.active = 1 ORDER BY u.name, c.adresse, c.regnr`).all());
  const rows = db.prepare('SELECT car_id, dato, km FROM washes WHERE dato >= ? AND dato < ? ORDER BY dato, id').all(`${aar}-01-01`, `${aar + 1}-01-01`);
  const mdr = {};
  for (const r of rows) (mdr[r.car_id] ||= {})[Number(r.dato.slice(5, 7))] = r;
  const dk = (d) => (d ? `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}` : '');
  const head = ['Navn', 'Adresse', 'DRIVMIDDEL', 'REG.NR.', 'MODEL', 'NÆSTE SERVICE SENEST VED KM', 'NÆSTE SERVICE SENEST INDEN DATO',
    'VÆRKSTED BESTILT SERVICE/SYN', 'SENESTE TJEK AF UDSTYR / SORT MAPPE / VILDT FLØJTE', 'VÆRKSTED BESTILT SKADE',
    'SENESTE TJEK FOR SKADER UDEN KLISTERMÆRKE + BRUGSSPOR TIL SILHUETTEGNING', 'FORHANDLER / VÆRKSTED', 'DÆK', 'SENESTE KM', 'SERVICESTATUS',
    ...MDR.flatMap((m) => [`${m}-KM`, `${m}-DATO`])];
  const esc = (v) => { const s = v == null ? '' : String(v); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [head.map(esc).join(';')];
  for (const c of cars) {
    lines.push([c.ansvarlig, c.adresse, c.drivmiddel, c.regnr, c.model, c.service_km, dk(c.service_dato), dk(c.service_bestilt),
      dk(c.seneste_udstyrstjek), c.skade_bestilt ? 'Ja' : '', dk(c.seneste_skadetjek), c.vaerksted, c.daek, c.seneste_km, c.service_status,
      ...MDR.flatMap((_, i) => { const w = mdr[c.id]?.[i + 1]; return [w?.km ?? '', dk(w?.dato)]; })].map(esc).join(';'));
  }
  res.raw(200, '\uFEFF' + lines.join('\r\n'), {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="AAK-biler-${aar}.csv"`,
  });
});

route('GET', '/api/admin/backup.json', admin, ({ res }) => {
  const data = {
    eksporteret: new Date().toISOString(),
    users: db.prepare('SELECT id, name, role, active FROM users').all(),
    options: db.prepare('SELECT * FROM options').all(),
    cars: db.prepare('SELECT * FROM cars').all(),
    washes: db.prepare('SELECT * FROM washes').all(),
    events: db.prepare('SELECT * FROM events').all(),
    settings: db.prepare('SELECT * FROM settings').all(),
  };
  res.raw(200, JSON.stringify(data, null, 1), {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="AAK-biler-backup-${today()}.json"`,
  });
});

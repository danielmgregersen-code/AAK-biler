// Demo-tilstand: efterligner serverens API i browseren, så appen kan prøves uden en server.
// Data er opdigtede og ligger kun i hukommelsen; de nulstilles, når siden genindlæses.
import { beregnStatus, localToday } from './shared/status.js';
import { lavDemoData } from './shared/demodata.js';

window.DEMO = true;
const today = localToday;
const nowStamp = () => new Date().toLocaleString('sv-SE').slice(0, 19);
const DAEK = ['Vinter', 'Sommer'];
const KATEGORIER = { model: 'Bilmodeller', vaerksted: 'Forhandlere / værksteder', drivmiddel: 'Drivmidler', adresse: 'Adresser / afdelinger' };

// ---------- Opbyg data ----------
const db = { users: [], options: [], cars: [], washes: [], events: [], settings: { service_varsel_km: '1500', service_varsel_dage: '30', km_spring_advarsel: '5000' } };
let nextId = 1;
const id = () => nextId++;
const pins = new Map();
{
  const data = lavDemoData(today());
  for (const [cat, vals] of Object.entries(data.lister)) {
    vals.forEach((v, i) => db.options.push({ id: id(), category: cat, value: v.value ?? v, extra: v.extra ?? null, sort: i + 1, active: 1 }));
  }
  const addUser = (name, role, pin) => { const u = { id: id(), name, role, active: 1 }; db.users.push(u); pins.set(u.id, pin); return u; };
  addUser('Administrator', 'admin', '0000');
  for (const b of data.brugere) addUser(b.name, 'ansvarlig', '1234');
  for (const c of data.biler) {
    const u = db.users.find((x) => x.name === c.ansvarlig);
    const car = { id: id(), regnr: c.regnr, model: c.model, drivmiddel: c.drivmiddel, vaerksted: c.vaerksted, adresse: c.adresse, user_id: u?.id ?? null,
      daek: c.daek, service_km: c.service_km, service_dato: c.service_dato, service_bestilt: c.service_bestilt, skade_bestilt: c.skade_bestilt ? 1 : 0,
      skade_note: c.skade_note, note: null, vask_interval: c.vask_interval || 1, active: 1, updated_at: nowStamp() };
    db.cars.push(car);
    for (const w of c.vaske) {
      db.washes.push({ id: id(), car_id: car.id, dato: w.dato, km: w.km, udstyr_ok: w.udstyr_ok ? 1 : 0, sort_mappe_ok: w.udstyr_ok ? 1 : 0,
        vildtfloejte_ok: w.udstyr_ok ? 1 : 0, skadetjek_ok: w.skadetjek_ok ? 1 : 0, silhuet_ok: w.skadetjek_ok ? 1 : 0, udstyr_note: null,
        ny_skade: 0, ny_skade_note: null, skade_udbedret: null, note: null, user_id: car.user_id, imported: 1, created_at: w.dato + ' 12:00:00' });
    }
  }
}
let session = null;

// ---------- Hjælpere ----------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (m) => { throw new HttpError(400, m); };
const userName = (uid) => db.users.find((u) => u.id === uid)?.name ?? null;
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const optDate = (v, n) => (v === null || v === '' || v === undefined ? null : isDate(v) ? v : bad(`Ugyldig dato i "${n}"`));
const optInt = (v, n) => {
  if (v === null || v === '' || v === undefined) return null;
  const x = Number(String(v).replace(/[.\s]/g, ''));
  return Number.isInteger(x) && x >= 0 && x <= 2000000 ? x : bad(`Ugyldigt tal i "${n}"`);
};
const str = (v, max = 500) => (v === null || v === undefined ? null : String(v).trim().slice(0, max) || null);
const bool = (v) => (v === null || v === undefined ? null : v ? 1 : 0);
const sortWashes = (a, b) => (a.dato < b.dato ? -1 : a.dato > b.dato ? 1 : a.id - b.id);

function enrich(cars) {
  const now = today();
  return cars.map((c) => beregnStatus({ ...c, ansvarlig: userName(c.user_id) }, db.washes.filter((w) => w.car_id === c.id).sort(sortWashes), db.settings, now));
}
function getCar(cid) {
  const c = db.cars.find((x) => x.id === Number(cid));
  if (!c) throw new HttpError(404, 'Bilen findes ikke');
  return c;
}
function logEvent(car_id, user_id, field, oldV, newV, source) {
  const o = oldV == null ? null : String(oldV), n = newV == null ? null : String(newV);
  if (o !== n) db.events.push({ id: id(), car_id, user_id, at: nowStamp(), field, old: o, new: n, source });
}
function updateCar(car, changes, uid, source) {
  for (const [k, v] of Object.entries(changes)) {
    if (String(car[k] ?? '') === String(v ?? '')) continue;
    logEvent(car.id, uid, k, k === 'user_id' ? userName(car[k]) : car[k], k === 'user_id' ? userName(v) : v, source);
    car[k] = v;
    car.updated_at = nowStamp();
  }
}
function ansvarligFelter(b) {
  const out = {};
  if ('daek' in b) { if (b.daek !== null && !DAEK.includes(b.daek)) bad('Ugyldig dæktype'); out.daek = b.daek; }
  if ('service_km' in b) out.service_km = optInt(b.service_km, 'Næste service km');
  if ('service_dato' in b) out.service_dato = optDate(b.service_dato, 'Næste service dato');
  if ('service_bestilt' in b) out.service_bestilt = optDate(b.service_bestilt, 'Bestilt service/syn');
  if ('skade_bestilt' in b) out.skade_bestilt = b.skade_bestilt ? 1 : 0;
  if ('skade_note' in b) out.skade_note = str(b.skade_note);
  if (out.skade_bestilt === 0) out.skade_note = null;
  return out;
}
function adminFelter(b) {
  const c = ansvarligFelter(b);
  if ('regnr' in b) { c.regnr = String(b.regnr || '').toUpperCase().replace(/\s+/g, ''); if (!/^[A-ZÆØÅ0-9]{2,10}$/.test(c.regnr)) bad('Ugyldigt registreringsnummer'); }
  for (const k of ['model', 'drivmiddel', 'vaerksted', 'adresse']) if (k in b) c[k] = str(b[k]);
  if ('note' in b) c.note = str(b.note, 2000);
  if ('user_id' in b) c.user_id = b.user_id ? Number(b.user_id) : null;
  if ('active' in b) c.active = b.active ? 1 : 0;
  if ('vask_interval' in b) { c.vask_interval = Number(b.vask_interval); if (![1, 2, 3, 6].includes(c.vask_interval)) bad('Ugyldigt vaskeinterval'); }
  return c;
}
function saveUser(b, uid) {
  const name = str(b.name, 100);
  if (!name) bad('Skriv et navn');
  if (b.pin && !/^\d{4,8}$/.test(b.pin)) bad('PIN-koden skal være 4-8 cifre');
  if (db.users.some((u) => u.name.toLowerCase() === name.toLowerCase() && u.id !== uid)) bad('Der findes allerede en bruger med det navn');
  const role = b.role === 'admin' ? 'admin' : 'ansvarlig', active = b.active === false ? 0 : 1;
  if (uid) {
    const u = db.users.find((x) => x.id === uid);
    if (u.role === 'admin' && (role !== 'admin' || !active) && !db.users.some((x) => x.role === 'admin' && x.active && x.id !== uid)) bad('Der skal være mindst én aktiv administrator');
    Object.assign(u, { name, role, active });
    if (b.pin) pins.set(uid, b.pin);
    return uid;
  }
  if (!b.pin) bad('Giv brugeren en PIN-kode');
  const u = { id: id(), name, role, active };
  db.users.push(u);
  pins.set(u.id, b.pin);
  return u.id;
}

// ---------- Ruter ----------
const routes = [];
const r = (method, pattern, opts, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:\w+/g, '([^/]+)') + '$'), fn, ...opts });

r('GET', '/login-navne', { public: true }, () => db.users.filter((u) => u.active).sort((a, b) => a.name.localeCompare(b.name, 'da')).map(({ id, name }) => ({ id, name })));
r('POST', '/login', { public: true }, (_, b) => {
  const u = db.users.find((x) => x.id === Number(b.user_id) && x.active);
  if (!u || pins.get(u.id) !== String(b.pin)) throw new HttpError(401, 'Forkert PIN-kode');
  session = u.id;
  return { id: u.id, name: u.name, role: u.role };
});
r('POST', '/logout', { public: true }, () => { session = null; return { ok: true }; });
r('GET', '/mig', {}, (u) => u);
r('POST', '/mig/pin', {}, (u, b) => {
  if (pins.get(u.id) !== String(b.gammel)) bad('Den nuværende PIN-kode er forkert');
  if (!/^\d{4,8}$/.test(b.ny || '')) bad('Den nye PIN-kode skal være 4-8 cifre');
  pins.set(u.id, b.ny);
  return { ok: true };
});
r('GET', '/lister', {}, () => {
  const lister = {};
  for (const k of Object.keys(KATEGORIER)) lister[k] = db.options.filter((o) => o.category === k).sort((a, b) => a.sort - b.sort || a.value.localeCompare(b.value)).map((o) => ({ ...o }));
  return { lister, kategorier: KATEGORIER, daek: DAEK, indstillinger: { ...db.settings }, idag: today() };
});
r('GET', '/biler', {}, (u, _, q) => {
  const cars = db.cars.filter((c) => c.active && (q.get('alle') === '1' || c.user_id === u.id));
  return enrich(cars).sort((a, b) => (a.adresse || '').localeCompare(b.adresse || '', 'da') || a.regnr.localeCompare(b.regnr));
});
r('GET', '/biler/:id', {}, (_, __, ___, [cid]) => {
  const c = enrich([getCar(cid)])[0];
  c.vaske = db.washes.filter((w) => w.car_id === c.id).sort(sortWashes).reverse().slice(0, 40).map((w) => ({ ...w, bruger: userName(w.user_id) }));
  c.haendelser = db.events.filter((e) => e.car_id === c.id).reverse().slice(0, 40).map((e) => ({ ...e, bruger: userName(e.user_id) }));
  return c;
});
r('POST', '/biler/:id/vask', {}, (u, b, _, [cid]) => {
  const car = getCar(cid);
  const dato = optDate(b.dato, 'Dato');
  if (!dato) bad('Vælg en dato for vasken');
  if (dato > today()) bad('Datoen for vasken kan ikke ligge i fremtiden');
  const km = optInt(b.km, 'Kilometerstand');
  if (km == null) bad('Skriv kilometerstanden');
  const felter = ansvarligFelter(b.bil || {});
  if (b.skade_udbedret === 'ja') { felter.skade_bestilt = 0; felter.skade_note = null; }
  const w = { id: id(), car_id: car.id, dato, km, udstyr_ok: bool(b.udstyr_ok), sort_mappe_ok: bool(b.sort_mappe_ok), vildtfloejte_ok: bool(b.vildtfloejte_ok),
    udstyr_note: str(b.udstyr_note), skadetjek_ok: bool(b.skadetjek_ok), silhuet_ok: bool(b.silhuet_ok), ny_skade: bool(b.ny_skade),
    ny_skade_note: str(b.ny_skade_note), skade_udbedret: b.skade_udbedret ?? null, note: str(b.note), user_id: u.id, imported: 0, created_at: nowStamp() };
  db.washes.push(w);
  updateCar(car, felter, u.id, 'vask');
  return { ok: true, id: w.id };
});
r('PATCH', '/biler/:id', {}, (u, b, _, [cid]) => { updateCar(getCar(cid), ansvarligFelter(b), u.id, 'ret'); return { ok: true }; });
r('DELETE', '/vask/:id', {}, (u, _, __, [wid]) => {
  const i = db.washes.findIndex((w) => w.id === Number(wid));
  if (i < 0) throw new HttpError(404, 'Registreringen findes ikke');
  const w = db.washes[i];
  if (u.role !== 'admin' && w.user_id !== u.id) throw new HttpError(403, 'Du kan kun slette dine egne registreringer.');
  db.washes.splice(i, 1);
  logEvent(w.car_id, u.id, 'vask slettet', `${w.dato} / ${w.km ?? ''} km`, null, 'slet');
  return { ok: true };
});

r('GET', '/admin/oversigt', { admin: true }, (_, __, q) => {
  const aar = Number(q.get('aar')) || new Date().getFullYear();
  const maaneder = {};
  for (const w of [...db.washes].sort(sortWashes)) {
    if (!w.dato.startsWith(String(aar))) continue;
    (maaneder[w.car_id] ||= {})[Number(w.dato.slice(5, 7))] = { dato: w.dato, km: w.km };
  }
  const aarListe = [...new Set(db.washes.map((w) => Number(w.dato.slice(0, 4))).concat(new Date().getFullYear()))].sort();
  const biler = enrich(db.cars).sort((a, b) => (a.ansvarlig || '').localeCompare(b.ansvarlig || '', 'da') || (a.adresse || '').localeCompare(b.adresse || '', 'da') || a.regnr.localeCompare(b.regnr));
  return { aar, aarListe, biler, maaneder, brugere: db.users.map(({ id, name, role, active }) => ({ id, name, role, active })) };
});
r('POST', '/admin/biler', { admin: true }, (u, b) => {
  const c = adminFelter(b);
  if (!c.regnr) bad('Skriv registreringsnummer');
  if (db.cars.some((x) => x.regnr === c.regnr)) bad(`${c.regnr} findes allerede`);
  const car = { id: id(), regnr: c.regnr, skade_bestilt: 0, vask_interval: 1, active: 1, updated_at: nowStamp() };
  db.cars.push(car);
  logEvent(car.id, u.id, 'oprettet', null, c.regnr, 'admin');
  updateCar(car, c, u.id, 'admin');
  return { ok: true, id: car.id };
});
r('PUT', '/admin/biler/:id', { admin: true }, (u, b, _, [cid]) => {
  const car = getCar(cid), c = adminFelter(b);
  if (c.regnr && c.regnr !== car.regnr && db.cars.some((x) => x.regnr === c.regnr)) bad(`${c.regnr} findes allerede`);
  updateCar(car, c, u.id, 'admin');
  return { ok: true };
});
r('GET', '/admin/brugere', { admin: true }, () => db.users.map((u) => ({ ...u, antal_biler: db.cars.filter((c) => c.user_id === u.id && c.active).length }))
  .sort((a, b) => b.active - a.active || a.name.localeCompare(b.name, 'da')));
r('POST', '/admin/brugere', { admin: true }, (_, b) => ({ ok: true, id: saveUser(b) }));
r('PUT', '/admin/brugere/:id', { admin: true }, (_, b, __, [uid]) => ({ ok: true, id: saveUser(b, Number(uid)) }));
r('POST', '/admin/lister', { admin: true }, (_, b) => {
  if (!KATEGORIER[b.category]) bad('Ukendt liste');
  const value = str(b.value, 200);
  if (!value) bad('Skriv en værdi');
  const list = db.options.filter((o) => o.category === b.category);
  if (list.some((o) => o.value === value)) bad('Værdien findes allerede');
  db.options.push({ id: id(), category: b.category, value, extra: str(b.extra), sort: Math.max(0, ...list.map((o) => o.sort)) + 1, active: 1 });
  return { ok: true };
});
r('PUT', '/admin/lister/:id', { admin: true }, (u, b, _, [oid]) => {
  const o = db.options.find((x) => x.id === Number(oid));
  if (!o) throw new HttpError(404, 'Findes ikke');
  const value = 'value' in b ? str(b.value, 200) : o.value;
  if (!value) bad('Skriv en værdi');
  if (value !== o.value && db.options.some((x) => x.category === o.category && x.value === value)) bad('Værdien findes allerede');
  if (value !== o.value) {
    for (const c of db.cars.filter((c) => c[o.category] === o.value)) { logEvent(c.id, u.id, o.category, o.value, value, 'omdøbt liste'); c[o.category] = value; }
    if (o.category === 'drivmiddel') db.options.filter((m) => m.category === 'model' && m.extra === o.value).forEach((m) => (m.extra = value));
  }
  Object.assign(o, { value, extra: 'extra' in b ? str(b.extra) : o.extra, active: 'active' in b ? (b.active ? 1 : 0) : o.active, sort: 'sort' in b ? Number(b.sort) || 0 : o.sort });
  return { ok: true };
});
r('PUT', '/admin/indstillinger', { admin: true }, (_, b) => {
  for (const k of Object.keys(db.settings)) if (k in b) {
    const n = Number(b[k]);
    if (!Number.isFinite(n) || n < 0) bad('Ugyldig værdi');
    db.settings[k] = String(Math.round(n));
  }
  return { ok: true };
});
r('GET', '/admin/historik', { admin: true }, () => db.events.slice().reverse().slice(0, 300)
  .map((e) => ({ ...e, bruger: userName(e.user_id), regnr: db.cars.find((c) => c.id === e.car_id)?.regnr })));
r('GET', '/admin/seneste-vaske', { admin: true }, () => db.washes.filter((w) => !w.imported).sort((a, b) => b.id - a.id).slice(0, 100)
  .map((w) => ({ ...w, regnr: db.cars.find((c) => c.id === w.car_id)?.regnr, bruger: userName(w.user_id) })));

// ---------- Udskift fetch for /api/... ----------
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  const i = url.pathname.indexOf('/api/');
  if (i < 0 || typeof input !== 'string' || !input.startsWith('/api/')) return realFetch(input, init);
  const path = url.pathname.slice(i + 4);
  const method = (init.method || 'GET').toUpperCase();
  const json = (status, data) => new Response(JSON.stringify(data ?? null), { status, headers: { 'Content-Type': 'application/json' } });
  await new Promise((res) => setTimeout(res, 60)); // lille forsinkelse, som på en rigtig server
  try {
    for (const rt of routes) {
      if (rt.method !== method) continue;
      const m = path.match(rt.re);
      if (!m) continue;
      const user = db.users.find((u) => u.id === session && u.active) || null;
      if (!rt.public && !user) throw new HttpError(401, 'Du er ikke logget ind');
      if (rt.admin && user.role !== 'admin') throw new HttpError(403, 'Kun for administratorer');
      const body = init.body ? JSON.parse(init.body) : {};
      const out = rt.fn(user && { id: user.id, name: user.name, role: user.role }, body, url.searchParams, m.slice(1).map(decodeURIComponent));
      return json(200, JSON.parse(JSON.stringify(out ?? null)));
    }
    throw new HttpError(404, 'Ukendt adresse');
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { fejl: e.message });
    console.error(e);
    return json(500, { fejl: 'Der skete en fejl' });
  }
};

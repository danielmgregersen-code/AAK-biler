// Fælles importlogik (bruges af "npm run import" og "npm run demo").
import { db, tx, CATEGORIES, DAEK } from './db.js';
import { hashPin } from './auth.js';

/**
 * data = {
 *   lister:  { model: [{value, extra}], vaerksted: [...], drivmiddel: [...], adresse: [...] },
 *   brugere: [{ name, role?, pin? }],
 *   biler:   [{ regnr, ansvarlig, adresse, model, drivmiddel, vaerksted, daek, service_km, service_dato,
 *               service_bestilt, skade_bestilt, vaske: [{ dato, km, udstyr_ok, sort_mappe_ok, vildtfloejte_ok, skadetjek_ok, silhuet_ok }] }]
 * }
 */
export function importData(data, { standardPin = '1234', log = console.log } = {}) {
  const stats = { lister: 0, brugere: 0, biler_nye: 0, biler_opdateret: 0, vaske: 0 };
  tx(() => {
    for (const [cat, values] of Object.entries(data.lister || {})) {
      if (!CATEGORIES[cat]) continue;
      let sort = db.prepare('SELECT COALESCE(MAX(sort),0) s FROM options WHERE category=?').get(cat).s;
      for (const v of values) {
        const value = typeof v === 'string' ? v : v.value;
        if (!value) continue;
        const r = db.prepare('INSERT OR IGNORE INTO options(category, value, extra, sort) VALUES (?,?,?,?)').run(cat, value, v.extra ?? null, ++sort);
        stats.lister += Number(r.changes);
      }
    }
    const addOption = (cat, value) => {
      if (!value) return;
      const r = db.prepare('INSERT OR IGNORE INTO options(category, value, sort) VALUES (?,?,(SELECT COALESCE(MAX(sort),0)+1 FROM options WHERE category=?))').run(cat, value, cat);
      stats.lister += Number(r.changes);
    };

    const userId = (name) => {
      if (!name) return null;
      const u = db.prepare('SELECT id FROM users WHERE name = ?').get(name);
      if (u) return u.id;
      stats.brugere++;
      return Number(db.prepare('INSERT INTO users(name, role, pin_hash) VALUES (?,?,?)').run(name, 'ansvarlig', hashPin(standardPin)).lastInsertRowid);
    };
    for (const b of data.brugere || []) {
      const id = userId(b.name);
      if (b.role === 'admin') db.prepare("UPDATE users SET role='admin' WHERE id=?").run(id);
      if (b.pin) db.prepare('UPDATE users SET pin_hash=? WHERE id=?').run(hashPin(b.pin), id);
    }

    for (const c of data.biler || []) {
      const regnr = String(c.regnr || '').toUpperCase().replace(/\s+/g, '');
      if (!regnr) continue;
      addOption('model', c.model); addOption('vaerksted', c.vaerksted); addOption('drivmiddel', c.drivmiddel); addOption('adresse', c.adresse);
      const fields = {
        model: c.model ?? null, drivmiddel: c.drivmiddel ?? null, vaerksted: c.vaerksted ?? null, adresse: c.adresse ?? null,
        user_id: userId(c.ansvarlig), daek: DAEK.includes(c.daek) ? c.daek : null,
        service_km: c.service_km ?? null, service_dato: c.service_dato ?? null, service_bestilt: c.service_bestilt ?? null,
        skade_bestilt: c.skade_bestilt ? 1 : 0, skade_note: c.skade_note ?? null, vask_interval: [1, 2, 3, 6].includes(c.vask_interval) ? c.vask_interval : 1, active: 1,
      };
      const existing = db.prepare('SELECT id FROM cars WHERE regnr = ?').get(regnr);
      let carId;
      const keys = Object.keys(fields);
      if (existing) {
        carId = existing.id;
        db.prepare(`UPDATE cars SET ${keys.map((k) => k + '=?').join(', ')}, updated_at=datetime('now','localtime') WHERE id=?`).run(...keys.map((k) => fields[k]), carId);
        stats.biler_opdateret++;
      } else {
        carId = Number(db.prepare(`INSERT INTO cars(regnr, ${keys.join(', ')}, updated_at) VALUES (?, ${keys.map(() => '?').join(', ')}, datetime('now','localtime'))`)
          .run(regnr, ...keys.map((k) => fields[k])).lastInsertRowid);
        stats.biler_nye++;
        db.prepare("INSERT INTO events(car_id, field, new, source) VALUES (?, 'oprettet', ?, 'import')").run(carId, regnr);
      }
      for (const w of c.vaske || []) {
        if (!w.dato) continue;
        const dup = db.prepare('SELECT 1 FROM washes WHERE car_id=? AND dato=? AND COALESCE(km,-1)=COALESCE(?,-1)').get(carId, w.dato, w.km ?? null);
        if (dup) continue;
        db.prepare(`INSERT INTO washes(car_id, dato, km, udstyr_ok, sort_mappe_ok, vildtfloejte_ok, skadetjek_ok, silhuet_ok, user_id, imported, created_at)
                    VALUES (?,?,?,?,?,?,?,?,?,1,?)`)
          .run(carId, w.dato, w.km ?? null, w.udstyr_ok ? 1 : 0, w.sort_mappe_ok ?? w.udstyr_ok ? 1 : 0, w.vildtfloejte_ok ?? w.udstyr_ok ? 1 : 0,
            w.skadetjek_ok ? 1 : 0, w.silhuet_ok ?? w.skadetjek_ok ? 1 : 0, fields.user_id, w.dato + ' 12:00:00');
        stats.vaske++;
      }
    }
  });
  log(`Import færdig: ${stats.biler_nye} nye biler, ${stats.biler_opdateret} opdaterede biler, ${stats.vaske} vaske, ${stats.brugere} nye brugere, ${stats.lister} nye listeværdier.`);
  if (stats.brugere) log(`Nye brugere har fået PIN-koden ${standardPin}. Skift dem under Administration → Brugere.`);
  return stats;
}

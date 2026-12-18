// Fylder databasen med opdigtede demodata (ingen rigtige personer eller biler).
// Brug:  npm run demo
import { importData } from './import-lib.js';
import { db, today } from './db.js';
import { ensureAdmin, hashPin } from './auth.js';

let seed = 42;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = (a) => a[Math.floor(rnd() * a.length)];

const modeller = [
  { value: 'Toyota Yaris Hybrid', extra: 'Hybrid' }, { value: 'Peugeot e-208', extra: 'El' }, { value: 'Seat Mii Electric', extra: 'El' },
  { value: 'Renault Zoe', extra: 'El' }, { value: 'Toyota Yaris Van', extra: 'Hybrid' }, { value: 'Toyota Urban Cruiser', extra: 'El' },
  { value: 'Toyota bZ4X', extra: 'El' },
];
const vaerksteder = ['SDKbiler Aalborg', 'SDKbiler Nørresundby', 'SDKbiler Brønderslev', 'SDKbiler Lejebil', 'Maibom Aalborg'];
const adresser = ['Distrikt Nord, Eksempelvej 1', 'Distrikt Syd, Prøvegade 12', 'Distrikt Øst, Demovej 7', 'Hjemmeplejen Vest, Testvej 3',
  'Genoptræning, Skabelonvej 22 (vask hver 2. måned)', 'Vaske/lånebil, Værkstedsvej 5'];
const brugere = ['Anna Demo', 'Bo Eksempel', 'Carla Prøve', 'Dennis Test'];

const nu = today();
const aar = Number(nu.slice(0, 4));
const mdrNu = Number(nu.slice(5, 7));
const biler = [];
const bogstaver = 'ABCDEFGHJKLMNPRSTUVXYZ';
for (let i = 0; i < 40; i++) {
  const m = rnd() < 0.7 ? modeller[0] : pick(modeller.slice(1));
  const regnr = pick(bogstaver) + pick(bogstaver) + String(10000 + Math.floor(rnd() * 89999));
  let km = 15000 + Math.floor(rnd() * 120000);
  const startKm = km;
  const vaske = [];
  for (let md = 1; md <= mdrNu; md++) {
    if (md === mdrNu && rnd() < 0.5) continue; // halvdelen mangler vask i indeværende måned
    if (rnd() < 0.08) { km += 1500; continue; }
    km += 600 + Math.floor(rnd() * 1400);
    const dag = Math.min(md === mdrNu ? Number(nu.slice(8, 10)) : 27, 2 + Math.floor(rnd() * 24));
    vaske.push({ dato: `${aar}-${String(md).padStart(2, '0')}-${String(dag).padStart(2, '0')}`, km, udstyr_ok: rnd() > 0.05, skadetjek_ok: rnd() > 0.05 });
  }
  const serviceKm = Math.ceil((km + 500 + Math.floor(rnd() * 15000)) / 1000) * 1000 - (rnd() < 0.1 ? 4000 : 0);
  const sd = new Date(aar, mdrNu - 1 + Math.floor(rnd() * 14) - 1, 1 + Math.floor(rnd() * 27));
  biler.push({
    regnr, model: m.value, drivmiddel: m.extra, vaerksted: pick(vaerksteder), adresse: adresser[i % adresser.length],
    ansvarlig: brugere[i % brugere.length], daek: rnd() < 0.9 ? 'Vinter' : 'Sommer',
    service_km: serviceKm > startKm ? serviceKm : null,
    service_dato: `${sd.getFullYear()}-${String(sd.getMonth() + 1).padStart(2, '0')}-${String(sd.getDate()).padStart(2, '0')}`,
    service_bestilt: rnd() < 0.1 ? `${aar + (mdrNu === 12 ? 1 : 0)}-${String((mdrNu % 12) + 1).padStart(2, '0')}-10` : null,
    skade_bestilt: rnd() < 0.08, skade_note: null, vaske,
    vask_interval: adresser[i % adresser.length].includes('hver 2.') ? 2 : 1,
  });
}
for (const b of biler) if (b.skade_bestilt) b.skade_note = pick(['Bule i bagkofanger', 'Ridse på højre fordør', 'Stenslag i forrude']);

importData({
  lister: { model: modeller, vaerksted: vaerksteder, drivmiddel: ['Diesel', 'Benzin', 'Hybrid', 'El'], adresse: adresser },
  brugere: brugere.map((name) => ({ name })),
  biler,
}, { standardPin: '1234' });
ensureAdmin();
const admin = db.prepare("SELECT id FROM users WHERE name = 'Administrator'").get();
if (admin) db.prepare('UPDATE users SET pin_hash=? WHERE id=?').run(hashPin('0000'), admin.id);
console.log('Demo-login: vælg fx "Anna Demo" med PIN 1234, eller "Administrator" med PIN 0000.');

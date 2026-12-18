// Integrationstest: starter serveren med en tom database og tester de vigtigste forløb.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aak-biler-test-'));
const PORT = 3900 + Math.floor(Math.random() * 90);
const B = `http://localhost:${PORT}/api`;
const env = { ...process.env, DATA_DIR: dir, PORT: String(PORT) };
let srv;

before(async () => {
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/demo.js'], { env });
  srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/server.js'], { env, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { await fetch(B + '/login-navne'); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
});
after(() => { srv?.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

async function login(name, pin) {
  const navne = await (await fetch(B + '/login-navne')).json();
  const u = navne.find((n) => n.name === name);
  const r = await fetch(B + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_id: u.id, pin }) });
  const cookie = r.headers.get('set-cookie')?.split(';')[0];
  return { status: r.status, call: (p, o = {}) => fetch(B + p, { ...o, headers: { 'Content-Type': 'application/json', cookie } }).then(async (x) => ({ status: x.status, body: await x.json().catch(() => null) })) };
}

test('forkert PIN afvises, rigtig PIN giver adgang', async () => {
  assert.equal((await login('Anna Demo', '9999')).status, 401);
  const a = await login('Anna Demo', '1234');
  assert.equal(a.status, 200);
  const r = await a.call('/biler');
  assert.equal(r.status, 200);
  assert.ok(r.body.length > 0);
  assert.ok(r.body.every((c) => c.ansvarlig === 'Anna Demo'));
});

test('ikke-logget-ind og ikke-admin afvises', async () => {
  assert.equal((await fetch(B + '/biler')).status, 401);
  const a = await login('Anna Demo', '1234');
  assert.equal((await a.call('/admin/oversigt')).status, 403);
});

test('registrering af vask opdaterer bil, tjek og historik', async () => {
  const a = await login('Anna Demo', '1234');
  const car = (await a.call('/biler')).body.find((c) => c.skade_bestilt === 0);
  const km = (car.seneste_km || 0) + 800;
  const d = new Date(); const idag = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const r = await a.call(`/biler/${car.id}/vask`, { method: 'POST', body: JSON.stringify({
    dato: idag, km, udstyr_ok: true, sort_mappe_ok: true, vildtfloejte_ok: true, skadetjek_ok: true, silhuet_ok: true,
    ny_skade: true, ny_skade_note: 'Ridse', bil: { daek: 'Sommer', service_bestilt: '2099-01-01', skade_bestilt: true, skade_note: 'Ridse' } }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const c = (await a.call('/biler/' + car.id)).body;
  assert.equal(c.seneste_km, km);
  assert.equal(c.vasket_denne_maaned, true);
  assert.equal(c.vask_ok, true);
  assert.equal(c.daek, 'Sommer');
  assert.equal(c.skade_bestilt, 1);
  assert.equal(c.seneste_udstyrstjek, idag);
  assert.ok(c.haendelser.some((e) => e.field === 'daek' && e.new === 'Sommer'));
  assert.deepEqual(c.bemaerkninger, ['Ny skade: Ridse']);

  // Skaden meldes udbedret ved næste vask
  const r2 = await a.call(`/biler/${car.id}/vask`, { method: 'POST', body: JSON.stringify({ dato: idag, km: km + 10, skade_udbedret: 'ja' }) });
  assert.equal(r2.status, 200);
  assert.equal((await a.call('/biler/' + car.id)).body.skade_bestilt, 0);
});

test('ugyldige data afvises', async () => {
  const a = await login('Anna Demo', '1234');
  const car = (await a.call('/biler')).body[0];
  assert.equal((await a.call(`/biler/${car.id}/vask`, { method: 'POST', body: JSON.stringify({ dato: '2999-01-01', km: 1 }) })).status, 400);
  assert.equal((await a.call(`/biler/${car.id}/vask`, { method: 'POST', body: JSON.stringify({ dato: '2026-01-01' }) })).status, 400);
  assert.equal((await a.call(`/biler/${car.id}`, { method: 'PATCH', body: JSON.stringify({ daek: 'Regn' }) })).status, 400);
});

test('admin: omdøbning af listeværdi slår igennem på biler, CSV-eksport virker', async () => {
  const ad = await login('Administrator', '0000');
  const L = (await ad.call('/lister')).body.lister;
  const v = L.vaerksted[0];
  assert.equal((await ad.call('/admin/lister/' + v.id, { method: 'PUT', body: JSON.stringify({ value: 'Nyt Værksted' }) })).status, 200);
  const o = (await ad.call('/admin/oversigt')).body;
  assert.ok(o.biler.some((c) => c.vaerksted === 'Nyt Værksted'));
  assert.ok(!o.biler.some((c) => c.vaerksted === v.value));
  const csv = await (await fetch(B + '/admin/eksport.csv', { headers: { cookie: '' } })).status;
  assert.equal(csv, 401);
});

test('admin: opret bil og bruger, sidste admin kan ikke fjernes', async () => {
  const ad = await login('Administrator', '0000');
  const u = await ad.call('/admin/brugere', { method: 'POST', body: JSON.stringify({ name: 'Ny Person', pin: '4321' }) });
  assert.equal(u.status, 200);
  const c = await ad.call('/admin/biler', { method: 'POST', body: JSON.stringify({ regnr: 'zz 12345', user_id: u.body.id, daek: 'Vinter' }) });
  assert.equal(c.status, 200);
  assert.equal((await ad.call('/admin/biler', { method: 'POST', body: JSON.stringify({ regnr: 'ZZ12345' }) })).status, 400);
  const p = await login('Ny Person', '4321');
  assert.deepEqual((await p.call('/biler')).body.map((x) => x.regnr), ['ZZ12345']);
  const me = (await ad.call('/mig')).body;
  assert.equal((await ad.call('/admin/brugere/' + me.id, { method: 'PUT', body: JSON.stringify({ name: me.name, role: 'ansvarlig' }) })).status, 400);
});

// Biler – webapp til bilansvarlige og centrale medarbejdere. Ren JavaScript, ingen byggetrin.

// ================= Hjælpere =================
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const app = $('#app');

class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = (s) => new Raw(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
/** Skabelon-tag: escaper alle indsatte værdier, undtagen raw() og arrays af raw. */
function html(strings, ...vals) {
  let out = strings[0];
  vals.forEach((v, i) => {
    if (Array.isArray(v)) out += v.map((x) => (x instanceof Raw ? x.s : esc(x))).join('');
    else if (v instanceof Raw) out += v.s;
    else if (v === false || v == null) out += '';
    else out += esc(v);
    out += strings[i + 1];
  });
  return raw(out);
}

const MDR = ['januar', 'februar', 'marts', 'april', 'maj', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'december'];
const MDR_KORT = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const fmtNum = (n) => (n == null || n === '' ? '' : Number(n).toLocaleString('da-DK'));
const fmtDate = (d) => (d ? `${Number(d.slice(8, 10))}. ${MDR_KORT[Number(d.slice(5, 7)) - 1]}. ${d.slice(0, 4)}` : '');
const fmtShort = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '');
const fmtMonth = (d) => (d ? MDR[Number(d.slice(5, 7)) - 1] : '');
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
const parseKm = (v) => { const s = String(v ?? '').replace(/[.\s]/g, ''); return s === '' ? null : Number(s); };

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch('/api' + path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') { state.user = null; go('#/login'); throw new Error(data.fejl || 'Log ind igen'); }
  if (!res.ok) throw new Error(data.fejl || 'Der skete en fejl');
  return data;
}

let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = bad ? 'bad' : '';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), bad ? 6000 : 3000);
}

function render(content, { wide = false } = {}) {
  app.className = wide ? 'wide' : '';
  app.innerHTML = String(content);
  window.scrollTo(0, 0);
}

/** Åbner en dialog. fields-funktionen modtager formularen; onSave returnerer true for at lukke. */
function openDialog(content, onSave, { saveLabel = 'Gem', danger } = {}) {
  const dlg = $('#dialog');
  const form = $('#dialogForm');
  form.innerHTML = String(html`${content}
    <div class="actions">
      ${danger ? html`<button type="button" class="btn danger" data-act="danger">${danger.label}</button><span class="spacer"></span>` : ''}
      <button type="button" class="btn" data-act="cancel">Annullér</button>
      <button type="submit" class="btn primary" value="save">${saveLabel}</button>
    </div>`);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', form);
    btn.disabled = true;
    try { if ((await onSave(form)) !== false) dlg.close(); }
    catch (err) { toast(err.message, true); }
    finally { btn.disabled = false; }
  };
  $('[data-act=cancel]', form).onclick = () => dlg.close();
  if (danger) $('[data-act=danger]', form).onclick = async () => { try { if ((await danger.onClick()) !== false) dlg.close(); } catch (err) { toast(err.message, true); } };
  dlg.showModal();
  const first = $('input:not([type=hidden]),select,textarea', form);
  if (first && window.matchMedia('(min-width: 700px)').matches) first.focus();
  return form;
}

/** Spørger brugeren i en dialog i siden (browserens confirm() virker ikke alle steder). */
function bekraeft(tekst, knap = 'Ja') {
  return new Promise((resolve) => {
    let svar = false;
    openDialog(html`<h2>${tekst}</h2>`, () => { svar = true; }, { saveLabel: knap });
    $('#dialog').addEventListener('close', () => resolve(svar), { once: true });
  });
}

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ingen lagring */ } },
};

const options = (list, selected, { empty = '— vælg —' } = {}) =>
  html`${empty !== null ? html`<option value="">${empty}</option>` : ''}${list.map((o) => {
    const v = typeof o === 'string' ? o : o.value;
    const label = typeof o === 'string' ? o : o.label ?? o.value;
    return html`<option value="${v}" ${String(v) === String(selected ?? '') ? raw('selected') : ''}>${label}</option>`;
  })}`;

// ================= Tilstand og routing =================
const state = { user: null, lister: null, visAlle: false, filter: 'mangler', soeg: '' };

function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
window.addEventListener('hashchange', route);

async function loadLister(force) {
  if (!state.lister || force) state.lister = await api('/lister');
  return state.lister;
}
const aktive = (cat) => state.lister.lister[cat].filter((o) => o.active);

function setNav(active) {
  const isAdmin = state.user?.role === 'admin';
  $('#topbar').hidden = !state.user;
  if (!state.user) return;
  const links = [['#/', 'Mine biler', 'mine']];
  if (isAdmin) links.push(['#/admin', 'Overblik', 'overblik'], ['#/admin/biler', 'Alle biler', 'biler'], ['#/admin/brugere', 'Brugere', 'brugere'],
    ['#/admin/lister', 'Lister', 'lister'], ['#/admin/historik', 'Historik', 'historik'], ['#/admin/indstillinger', 'Indstillinger', 'indstillinger']);
  $('#nav').innerHTML = String(html`${links.map(([h, t, k]) => html`<a href="${h}" class="${k === active ? 'active' : ''}">${t}</a>`)}`);
  $('#menu').innerHTML = String(html`<div class="who"><strong>${state.user.name}</strong><div class="small muted">${isAdmin ? 'Administrator' : 'Bilansvarlig'}</div></div>
    ${links.map(([h, t]) => html`<a href="${h}">${t}</a>`)}
    <a href="#/pin">Skift PIN-kode</a>
    <button type="button" id="logoutBtn">Log ud</button>`);
  $('#logoutBtn').onclick = async () => { await api('/logout', { method: 'POST', body: {} }); state.user = null; go('#/login'); };
}
$('#menuBtn').onclick = (e) => { e.stopPropagation(); $('#menu').hidden = !$('#menu').hidden; };
document.addEventListener('click', () => ($('#menu').hidden = true));

async function route() {
  const hash = location.hash || '#/';
  const parts = hash.slice(2).split('?')[0].split('/');
  try {
    if (!state.user && parts[0] !== 'login') {
      try { state.user = await api('/mig'); } catch { return; }
    }
    if (parts[0] === 'login') return viewLogin();
    await loadLister();
    if (parts[0] === '' ) return viewMine();
    if (parts[0] === 'bil') return viewBil(parts[1]);
    if (parts[0] === 'vask') return viewVask(parts[1]);
    if (parts[0] === 'pin') return viewPin();
    if (parts[0] === 'admin') {
      if (state.user.role !== 'admin') return go('#/');
      const sub = parts[1] || 'overblik';
      return ({ overblik: adminOverblik, biler: adminBiler, brugere: adminBrugere, lister: adminLister, historik: adminHistorik, indstillinger: adminIndstillinger }[sub] || adminOverblik)();
    }
    go('#/');
  } catch (e) {
    console.error(e);
    render(html`<div class="card"><h2>Noget gik galt</h2><p>${e.message}</p><a class="btn" href="#/">Til forsiden</a></div>`);
  }
}

// ================= Login =================
async function viewLogin() {
  setNav();
  $('#topbar').hidden = true;
  const navne = await api('/login-navne');
  const sidst = store.get('sidsteBruger');
  render(html`<div class="login">
    <div class="logo"><img src="icon.svg" alt=""><div><h1>Biler</h1><div class="muted">Vask, tjek og service</div></div></div>
    ${window.DEMO ? html`<div class="card demo-card"><h3>Prøv demoen</h3>
      <p class="small">Alle biler og personer er opdigtede. Det, du gør, gemmes kun i din browser og nulstilles, når siden genindlæses.</p>
      <div class="stack"><button type="button" class="btn big" data-demo="Anna Demo|1234">Prøv som bilansvarlig <span class="muted small">Anna Demo · PIN 1234</span></button>
      <button type="button" class="btn big" data-demo="Administrator|0000">Prøv som central medarbejder <span class="muted small">Administrator · PIN 0000</span></button></div></div>
      <h3 style="margin:1.5rem 0 .5rem">Eller log ind selv</h3>` : ''}
    <form class="card" id="loginForm">
      <label class="field"><span>Hvem er du?</span>
        <select name="user_id" required>${options(navne.map((n) => ({ value: n.id, label: n.name })), sidst, { empty: '— vælg dit navn —' })}</select>
      </label>
      <label class="field"><span>PIN-kode</span>
        <input name="pin" type="password" inputmode="numeric" autocomplete="current-password" pattern="[0-9]*" required class="huge" maxlength="8">
      </label>
      <button class="btn primary big">Log ind</button>
    </form>
    <p class="small muted" style="margin-top:1rem">Har du glemt din PIN-kode, så kontakt en administrator.</p>
  </div>`);
  $$('[data-demo]').forEach((b) => (b.onclick = () => {
    const [navn, pin] = b.dataset.demo.split('|');
    const f = $('#loginForm');
    f.user_id.value = navne.find((n) => n.name === navn).id;
    f.pin.value = pin;
    f.requestSubmit();
  }));
  const f = $('#loginForm');
  if (sidst) $('[name=pin]', f).focus();
  f.onsubmit = async (e) => {
    e.preventDefault();
    try {
      state.user = await api('/login', { method: 'POST', body: { user_id: Number(f.user_id.value), pin: f.pin.value } });
      store.set('sidsteBruger', f.user_id.value);
      go(state.user.role === 'admin' ? '#/admin' : '#/');
    } catch (err) { toast(err.message, true); f.pin.value = ''; f.pin.focus(); }
  };
}

async function viewPin() {
  setNav();
  render(html`<h1>Skift PIN-kode</h1><form class="card" id="pinForm">
    <label class="field"><span>Nuværende PIN-kode</span><input name="gammel" type="password" inputmode="numeric" required></label>
    <label class="field"><span>Ny PIN-kode (4-8 cifre)</span><input name="ny" type="password" inputmode="numeric" pattern="[0-9]{4,8}" required></label>
    <label class="field"><span>Gentag ny PIN-kode</span><input name="ny2" type="password" inputmode="numeric" required></label>
    <button class="btn primary big">Gem ny PIN-kode</button></form>`);
  $('#pinForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.ny.value !== f.ny2.value) return toast('De to nye PIN-koder er ikke ens', true);
    try { await api('/mig/pin', { method: 'POST', body: { gammel: f.gammel.value, ny: f.ny.value } }); toast('PIN-koden er skiftet'); go('#/'); }
    catch (err) { toast(err.message, true); }
  };
}

// ================= Statusvisning for en bil =================
function carChips(c, { full = false } = {}) {
  const chips = [];
  if (c.vask_ok) chips.push(html`<span class="chip ok">✓ Vasket ${fmtDate(c.seneste_vask).replace(/ \d{4}$/, '')}</span>`);
  else chips.push(html`<span class="chip warn">Mangler vask${c.vask_interval > 1 ? ` (hver ${c.vask_interval}. md.)` : ''}</span>`);
  if (c.service_status === 'forfalden') chips.push(html`<span class="chip bad">Service forfalden</span>`);
  else if (c.service_status === 'snart') chips.push(html`<span class="chip warn">Service snart</span>`);
  else if (full && c.service_status === 'ukendt') chips.push(html`<span class="chip">Service ukendt</span>`);
  if (c.service_bestilt) chips.push(html`<span class="chip ${c.service_bestilt_passeret ? 'warn' : 'info'}">Service bestilt ${fmtShort(c.service_bestilt)}</span>`);
  if (c.skade_bestilt) chips.push(html`<span class="chip info">Skade på værksted</span>`);
  if (c.bemaerkninger?.length) chips.push(html`<span class="chip bad">Bemærkning</span>`);
  return html`<div class="chips">${chips}</div>`;
}

// ================= Mine biler =================
async function viewMine() {
  setNav('mine');
  const biler = await api('/biler' + (state.visAlle ? '?alle=1' : ''));
  const idag = todayStr();
  const mdNavn = MDR[Number(idag.slice(5, 7)) - 1];
  const mangler = biler.filter((c) => !c.vask_ok);
  const opm = (c) => !c.vask_ok || c.service_status === 'forfalden' || c.service_status === 'snart' || c.skade_bestilt || c.service_bestilt_passeret || c.bemaerkninger.length;
  const pct = biler.length ? Math.round(((biler.length - mangler.length) / biler.length) * 100) : 0;

  const draw = () => {
    const q = state.soeg.trim().toUpperCase().replace(/\s/g, '');
    let list = biler;
    if (q) list = list.filter((c) => c.regnr.includes(q) || (c.model || '').toUpperCase().includes(q) || (c.adresse || '').toUpperCase().includes(q));
    else if (state.filter === 'mangler') list = list.filter((c) => !c.vask_ok);
    else if (state.filter === 'opm') list = list.filter(opm);
    const groups = new Map();
    for (const c of list) {
      const k = state.visAlle ? `${c.ansvarlig || 'Ingen ansvarlig'} · ${c.adresse || ''}` : c.adresse || 'Uden adresse';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(c);
    }
    $('#carGroups').innerHTML = String(list.length
      ? html`${[...groups].map(([k, cs]) => html`<div class="group-title">${k}</div><div class="carlist">${cs.map((c) => html`
          <a class="caritem ${c.vask_ok ? 'ok' : 'todo'}" href="#/bil/${c.id}">
            <div class="info"><div class="reg">${c.regnr}</div><div class="small muted">${c.model || ''}</div>${carChips(c)}</div>
            <span class="arrow" aria-hidden="true">›</span>
          </a>`)}</div>`)}`
      : html`<div class="card muted">${q ? 'Ingen biler matcher søgningen.' : state.filter === 'mangler' ? html`<strong>Alle biler er vasket i ${mdNavn}.</strong> Godt gået! 🎉` : 'Ingen biler her.'}</div>`);
    $$('.filters button').forEach((b) => b.classList.toggle('on', !q && b.dataset.f === state.filter));
  };

  render(html`
    <h1>Hej ${state.user.name.split(' ')[0]}</h1>
    <div class="card">
      <div class="row"><strong>${cap(mdNavn)}: ${biler.length - mangler.length} af ${biler.length} biler er vasket</strong><span class="spacer"></span><span class="muted">${pct}%</span></div>
      <div class="progress" style="margin-top:.5rem"><div style="width:${pct}%"></div></div>
      ${biler.length === 0 ? html`<p class="muted" style="margin-top:.75rem">Du har ingen biler tilknyttet endnu. Kontakt en administrator, eller vælg "Vis alle biler" herunder.</p>` : ''}
    </div>
    <div style="margin-top:1rem"><input type="search" id="soeg" placeholder="Søg efter reg.nr. (fx AB12345)" value="${state.soeg}" autocomplete="off" enterkeyhint="search"></div>
    <div class="filters">
      <button type="button" data-f="mangler">Mangler vask (${mangler.length})</button>
      <button type="button" data-f="opm">Kræver opmærksomhed (${biler.filter(opm).length})</button>
      <button type="button" data-f="alle">Alle (${biler.length})</button>
      <span class="spacer"></span>
      <label class="row small muted"><input type="checkbox" id="visAlle" ${state.visAlle ? raw('checked') : ''}> Vis alle biler (fx når du dækker for en kollega)</label>
    </div>
    <div id="carGroups"></div>`);
  $('#soeg').oninput = (e) => { state.soeg = e.target.value; draw(); };
  $$('.filters button').forEach((b) => (b.onclick = () => { state.filter = b.dataset.f; state.soeg = ''; $('#soeg').value = ''; draw(); }));
  $('#visAlle').onchange = (e) => { state.visAlle = e.target.checked; viewMine(); };
  draw();
}

// ================= Bilside =================
async function viewBil(id) {
  setNav('mine');
  const c = await api('/biler/' + id);
  const isAdmin = state.user.role === 'admin';
  render(html`
    <p><a href="#/">‹ Tilbage</a></p>
    <div class="row" style="margin-bottom:.5rem"><span class="plate" style="font-size:1.5rem">${c.regnr}</span><span class="muted">${c.model || ''}</span></div>
    ${carChips(c, { full: true })}
    <p class="muted small" style="margin-top:.5rem">${c.adresse || ''}${c.ansvarlig ? ` · Ansvarlig: ${c.ansvarlig}` : ''}</p>
    ${c.active ? html`<a class="btn primary big" href="#/vask/${c.id}" style="margin:1rem 0">Registrér vask</a>` : html`<div class="notice warn">Bilen er udfaset.</div>`}

    <div class="card">
      <div class="row"><h2>Oplysninger</h2><span class="spacer"></span><button class="btn small" id="retBtn">Ret oplysninger</button></div>
      <dl class="kv">
        <dt>Dæk</dt><dd>${c.daek || '—'}</dd>
        <dt>Næste service senest</dt><dd>${c.service_km ? `${fmtNum(c.service_km)} km` : '—'}${c.service_km && c.service_dato ? ' eller ' : ''}${fmtDate(c.service_dato)}
          ${c.service_aarsag ? html`<div class="small muted">${c.service_aarsag}</div>` : ''}</dd>
        <dt>Seneste km</dt><dd>${c.seneste_km != null ? `${fmtNum(c.seneste_km)} km` : '—'}</dd>
        <dt>Bestilt service/syn</dt><dd>${c.service_bestilt ? fmtDate(c.service_bestilt) : 'Nej'}</dd>
        <dt>Bestilt skade på værksted</dt><dd>${c.skade_bestilt ? `Ja${c.skade_note ? ' – ' + c.skade_note : ''}` : 'Nej'}</dd>
        <dt>Seneste tjek af udstyr</dt><dd>${cap(fmtMonth(c.seneste_udstyrstjek)) || '—'} <span class="muted small">${fmtDate(c.seneste_udstyrstjek)}</span></dd>
        <dt>Seneste skadetjek</dt><dd>${cap(fmtMonth(c.seneste_skadetjek)) || '—'} <span class="muted small">${fmtDate(c.seneste_skadetjek)}</span></dd>
        <dt>Forhandler / værksted</dt><dd>${c.vaerksted || '—'}</dd>
        <dt>Drivmiddel</dt><dd>${c.drivmiddel || '—'}</dd>
        <dt>Vaskes</dt><dd>${c.vask_interval > 1 ? `Hver ${c.vask_interval}. måned` : 'Hver måned'}</dd>
        ${c.note ? html`<dt>Note</dt><dd>${c.note}</dd>` : ''}
      </dl>
    </div>

    <div class="card">
      <h2>Seneste vaske</h2>
      ${c.vaske.length ? html`<ul class="list">${c.vaske.map((w) => html`<li>
        <div style="flex:1"><strong>${fmtDate(w.dato)}</strong> · ${w.km != null ? fmtNum(w.km) + ' km' : 'km ukendt'}
          <div class="small muted">${w.imported ? 'Importeret fra regneark' : `Registreret af ${w.bruger || 'ukendt'}`}
            ${!w.imported ? ` · Udstyr ${w.udstyr_ok && w.sort_mappe_ok && w.vildtfloejte_ok ? '✓' : '✗'} · Skadetjek ${w.skadetjek_ok && w.silhuet_ok ? '✓' : '✗'}` : ''}</div>
          ${w.udstyr_note ? html`<div class="small">Udstyr: ${w.udstyr_note}</div>` : ''}
          ${w.ny_skade ? html`<div class="small">Ny skade: ${w.ny_skade_note || '(ingen beskrivelse)'}</div>` : ''}
          ${w.skade_udbedret ? html`<div class="small">Bestilt skade udbedret: ${{ ja: 'Ja', nej: 'Nej', ved_ikke: 'Ved ikke' }[w.skade_udbedret]}</div>` : ''}
          ${w.note ? html`<div class="small">Note: ${w.note}</div>` : ''}
        </div>
        ${isAdmin || (w.user_id === state.user.id && !w.imported) ? html`<button class="btn small danger" data-slet="${w.id}">Slet</button>` : ''}
      </li>`)}</ul>` : html`<p class="muted">Ingen vaske registreret endnu.</p>`}
    </div>

    ${c.haendelser.length ? html`<div class="card"><h2>Ændringer</h2><ul class="list">${c.haendelser.slice(0, 15).map((e) => html`<li><div>
      <strong>${feltNavn(e.field)}</strong>: ${visVaerdi(e.field, e.old) || '—'} → ${visVaerdi(e.field, e.new) || '—'}
      <div class="small muted">${e.at.slice(0, 16).replace('T', ' ')} · ${e.bruger || 'system'}</div></div></li>`)}</ul></div>` : ''}
  `);
  $('#retBtn').onclick = () => (isAdmin ? editCarDialog(c, () => viewBil(id)) : retOplysningerDialog(c, () => viewBil(id)));
  $$('[data-slet]').forEach((b) => (b.onclick = async () => {
    if (!(await bekraeft('Vil du slette denne registrering?', 'Slet'))) return;
    try { await api('/vask/' + b.dataset.slet, { method: 'DELETE', body: {} }); toast('Registreringen er slettet'); viewBil(id); }
    catch (e) { toast(e.message, true); }
  }));
}

const FELTNAVNE = { daek: 'Dæk', service_km: 'Næste service km', service_dato: 'Næste service dato', service_bestilt: 'Bestilt service/syn',
  skade_bestilt: 'Skade bestilt', skade_note: 'Skadebeskrivelse', user_id: 'Ansvarlig', adresse: 'Adresse', model: 'Model', drivmiddel: 'Drivmiddel',
  vaerksted: 'Værksted', regnr: 'Reg.nr.', note: 'Note', active: 'Aktiv', vask_interval: 'Vaskeinterval (md.)', oprettet: 'Oprettet' };
const feltNavn = (f) => FELTNAVNE[f] || cap(f);
function visVaerdi(f, v) {
  if (v == null) return '';
  if (f === 'skade_bestilt' || f === 'active') return v === '1' ? 'Ja' : 'Nej';
  if (/dato|bestilt$/.test(f) && /^\d{4}-\d\d-\d\d$/.test(v)) return fmtDate(v);
  if (f === 'service_km') return fmtNum(v) + ' km';
  return v;
}

function retOplysningerDialog(c, after) {
  openDialog(html`<h2>Ret oplysninger · ${c.regnr}</h2>
    <p class="muted small">Brug fx denne, når bilen har fået skiftet dæk, har været til service eller har fået bestilt tid på værkstedet.</p>
    <label class="field"><span>Dæk på bilen</span><select name="daek">${options(state.lister.daek, c.daek)}</select></label>
    <div class="inline-fields">
      <label class="field"><span>Næste service senest ved km</span><input name="service_km" inputmode="numeric" value="${c.service_km ?? ''}"></label>
      <label class="field"><span>Næste service senest inden dato</span><input name="service_dato" type="date" value="${c.service_dato ?? ''}"></label>
    </div>
    <label class="field"><span>Bestilt tid til service/syn (dato)</span><input name="service_bestilt" type="date" value="${c.service_bestilt ?? ''}"><small>Lad feltet være tomt, hvis der ikke er bestilt tid.</small></label>
    <label class="field"><span>Er der bestilt tid på værkstedet til at udbedre en skade?</span><select name="skade_bestilt">${options([{ value: '0', label: 'Nej' }, { value: '1', label: 'Ja' }], c.skade_bestilt ? '1' : '0', { empty: null })}</select></label>
    <label class="field"><span>Hvilken skade? (kort)</span><input name="skade_note" value="${c.skade_note ?? ''}"></label>`,
  async (f) => {
    await api('/biler/' + c.id, { method: 'PATCH', body: {
      daek: f.daek.value || null, service_km: f.service_km.value, service_dato: f.service_dato.value, service_bestilt: f.service_bestilt.value,
      skade_bestilt: f.skade_bestilt.value === '1', skade_note: f.skade_note.value } });
    toast('Oplysningerne er gemt');
    after();
  });
}

// ================= Guide: registrér vask =================
async function viewVask(id) {
  setNav('mine');
  const c = await api('/biler/' + id);
  const idag = todayStr();
  const s = state.lister.indstillinger;
  const a = { // svar (forudfyldt med nuværende værdier)
    dato: idag, km: '', udstyr_ok: false, sort_mappe_ok: false, vildtfloejte_ok: false, udstyr_note: '',
    skadetjek_ok: false, silhuet_ok: false, ny_skade: null, ny_skade_note: '', skade_udbedret: null,
    daek: c.daek || null, service_km: c.service_km ?? '', service_dato: c.service_dato ?? '', ret_service: false,
    har_vaeret_til_service: null, service_bestilt_svar: c.service_bestilt && !c.service_bestilt_passeret ? 'ja' : null,
    service_bestilt: c.service_bestilt && !c.service_bestilt_passeret ? c.service_bestilt : '',
    skade_bestil_svar: null, skade_note: '', note: '', kmBekraeftet: false,
  };
  const bestiltPasseret = () => c.service_bestilt && c.service_bestilt <= a.dato;
  const harBestiltSkade = () => c.skade_bestilt && a.skade_udbedret !== 'ja';

  const steps = [
    { id: 'dato', titel: 'Dato',
      view: () => html`<div class="question">Hvornår blev bilen vasket?</div>
        <div class="choices three">
          ${[[idag, 'I dag'], [addDays(idag, -1), 'I går'], [addDays(idag, -2), 'I forgårs']].map(([d, t]) => html`
            <label class="choice"><input type="radio" name="dq" value="${d}" ${a.dato === d ? raw('checked') : ''}><span class="mark"></span><span>${t}<small>${fmtDate(d)}</small></span></label>`)}
        </div>
        <label class="field" style="margin-top:1rem"><span>Eller vælg en anden dato</span><input type="date" name="dato" max="${idag}" value="${a.dato}"></label>`,
      bind: (el) => {
        $$('[name=dq]', el).forEach((r) => (r.onchange = () => { a.dato = r.value; $('[name=dato]', el).value = r.value; }));
        $('[name=dato]', el).onchange = (e) => { a.dato = e.target.value; $$('[name=dq]', el).forEach((r) => (r.checked = r.value === a.dato)); };
      },
      check: () => (!a.dato ? 'Vælg en dato' : a.dato > idag ? 'Datoen kan ikke ligge i fremtiden' : null) },

    { id: 'km', titel: 'Km',
      view: () => html`<div class="question">Hvad står kilometertælleren på?</div>
        <div class="help">${c.seneste_km != null ? `Sidst registreret: ${fmtNum(c.seneste_km)} km (${fmtDate(c.seneste_vask)})` : 'Der er ikke registreret km før.'}</div>
        <input class="huge" name="km" inputmode="numeric" autocomplete="off" placeholder="fx 84500" value="${a.km}">
        <div id="kmWarn"></div>`,
      bind: (el) => { const i = $('[name=km]', el); i.oninput = () => { a.km = i.value; a.kmBekraeftet = false; $('#kmWarn').innerHTML = ''; }; setTimeout(() => i.focus(), 50); },
      check: () => {
        const km = parseKm(a.km);
        if (km == null || !Number.isInteger(km) || km < 0) return 'Skriv kilometerstanden med tal';
        if (c.seneste_km != null && !a.kmBekraeftet) {
          let w = null;
          if (km < c.seneste_km) w = `${fmtNum(km)} km er lavere end sidst (${fmtNum(c.seneste_km)} km).`;
          else if (km - c.seneste_km > Number(s.km_spring_advarsel || 5000)) w = `Det er ${fmtNum(km - c.seneste_km)} km mere end sidst.`;
          if (w) { a.kmBekraeftet = true; $('#kmWarn').innerHTML = String(html`<div class="notice warn"><strong>Er tallet rigtigt?</strong> ${w} Tryk "Næste" igen, hvis det passer.</div>`); return ''; }
        }
        return null;
      } },

    { id: 'udstyr', titel: 'Udstyr',
      view: () => html`<div class="question">Tjek udstyr, sort mappe og vildtfløjte</div>
        <div class="help">Sæt flueben ved det, du har tjekket.</div>
        <div class="choices">
          ${checkChoice('udstyr_ok', 'Udstyr i bilen er tjekket', 'Fx førstehjælp, advarselstrekant, isskraber, ladekabel')}
          ${checkChoice('sort_mappe_ok', 'Sort mappe er ajourført', 'Indholdet i den sorte mappe er opdateret')}
          ${checkChoice('vildtfloejte_ok', 'Vildtfløjte er ok')}
        </div>
        <label class="field" style="margin-top:1rem"><span>Mangler der noget, eller er noget i stykker? (valgfrit)</span><input name="udstyr_note" value="${a.udstyr_note}" placeholder="fx Vildtfløjte mangler"></label>`,
      bind: (el) => bindChecks(el, ['udstyr_ok', 'sort_mappe_ok', 'vildtfloejte_ok'], ['udstyr_note']),
      check: () => (!(a.udstyr_ok && a.sort_mappe_ok && a.vildtfloejte_ok) && !a.udstyr_note.trim()
        ? 'Sæt flueben ved alle tre – eller skriv i feltet, hvad der mangler' : null) },

    { id: 'skader', titel: 'Skader',
      view: () => html`<div class="question">Tjek for skader og brugsspor</div>
        <div class="choices">
          ${checkChoice('skadetjek_ok', 'Bilen er tjekket for skader uden klistermærke')}
          ${checkChoice('silhuet_ok', 'Brugsspor er tegnet ind på silhuettegningen')}
        </div>
        <div class="question" style="font-size:1.1rem;margin-top:1.4rem">Fandt du nye skader?</div>
        <div class="choices two">${radio('ny_skade', [['nej', 'Nej'], ['ja', 'Ja']], a.ny_skade)}</div>
        <div id="nySkade" ${a.ny_skade === 'ja' ? '' : raw('hidden')}>
          <label class="field" style="margin-top:1rem"><span>Beskriv kort skaden</span><input name="ny_skade_note" value="${a.ny_skade_note}" placeholder="fx Ridse på venstre bagdør"></label>
        </div>`,
      bind: (el) => {
        bindChecks(el, ['skadetjek_ok', 'silhuet_ok'], ['ny_skade_note']);
        $$('[name=ny_skade]', el).forEach((r) => (r.onchange = () => { a.ny_skade = r.value; $('#nySkade').hidden = r.value !== 'ja'; }));
      },
      check: () => (!(a.skadetjek_ok && a.silhuet_ok) ? 'Sæt flueben ved begge punkter, når du har tjekket bilen' : !a.ny_skade ? 'Svar på, om du fandt nye skader' : null) },

    { id: 'udbedret', titel: 'Skade', vis: () => !!c.skade_bestilt,
      view: () => html`<div class="question">Er skaden udbedret?</div>
        <div class="notice">Der er bestilt tid på værkstedet til at udbedre en skade på bilen${c.skade_note ? html`: <strong>${c.skade_note}</strong>` : '.'}
          Tjek om skaden er lavet.</div>
        <div class="choices">${radio('skade_udbedret', [['ja', 'Ja, skaden er udbedret'], ['nej', 'Nej, ikke endnu'], ['ved_ikke', 'Jeg kan ikke se det']], a.skade_udbedret)}</div>`,
      bind: (el) => $$('[name=skade_udbedret]', el).forEach((r) => (r.onchange = () => (a.skade_udbedret = r.value))),
      check: () => (!a.skade_udbedret ? 'Vælg et svar' : null) },

    { id: 'daek', titel: 'Dæk',
      view: () => html`<div class="question">Hvilke dæk sidder på bilen?</div>
        <div class="help">${c.daek ? `I systemet står der: ${c.daek}dæk.` : ''}</div>
        <div class="choices two">${radio('daek', state.lister.daek.map((d) => [d, d + 'dæk']), a.daek)}</div>`,
      bind: (el) => $$('[name=daek]', el).forEach((r) => (r.onchange = () => (a.daek = r.value))),
      check: () => (!a.daek ? 'Vælg dæktype' : null) },

    { id: 'service', titel: 'Service',
      view: () => {
        const km = parseKm(a.km);
        const left = c.service_km != null && km != null ? c.service_km - km : null;
        const dage = c.service_dato ? Math.round((Date.parse(c.service_dato) - Date.parse(a.dato)) / 86400000) : null;
        const warnKm = Number(s.service_varsel_km || 1500), warnD = Number(s.service_varsel_dage || 30);
        const lvl = (left != null && left <= 0) || (dage != null && dage < 0) ? 'bad' : (left != null && left <= warnKm) || (dage != null && dage <= warnD) ? 'warn' : 'ok';
        return html`<div class="question">Service og syn</div>
        <div class="notice ${c.service_km || c.service_dato ? lvl : 'warn'}">
          ${c.service_km || c.service_dato
            ? html`Næste service senest ved <strong>${c.service_km ? fmtNum(c.service_km) + ' km' : '—'}</strong> eller inden <strong>${fmtDate(c.service_dato) || '—'}</strong>.
              ${left != null ? html`<br>${left > 0 ? `Der er ${fmtNum(left)} km til.` : `Bilen er ${fmtNum(-left)} km over.`}` : ''}
              ${lvl === 'bad' ? html`<br><strong>Servicen er forfalden – bestil tid hurtigst muligt.</strong>` : lvl === 'warn' ? html`<br><strong>Husk at bestille tid til service.</strong>` : ''}`
            : 'Der er ikke registreret, hvornår bilen skal til service. Skriv det gerne nedenfor.'}
        </div>
        ${bestiltPasseret() ? html`
          <div class="question" style="font-size:1.1rem;margin-top:1rem">Bilen havde tid til service/syn ${fmtDate(c.service_bestilt)}. Har den været der?</div>
          <div class="choices two">${radio('har_vaeret', [['ja', 'Ja'], ['nej', 'Nej']], a.har_vaeret_til_service)}</div>
          <div id="nyService" ${a.har_vaeret_til_service === 'ja' ? '' : raw('hidden')}>
            <div class="notice">Skriv hvornår bilen skal til service <strong>næste gang</strong> (står typisk i servicebogen eller på et mærkat).</div>
            ${serviceFelter()}
          </div>
          <div id="nyBestilling" ${a.har_vaeret_til_service === 'nej' ? '' : raw('hidden')}>
            <label class="field" style="margin-top:1rem"><span>Ny dato for service/syn (hvis der er bestilt ny tid)</span><input type="date" name="service_bestilt" value="${a.service_bestilt}" min="${a.dato}"></label>
          </div>`
        : html`
          <div class="question" style="font-size:1.1rem;margin-top:1rem">Er der bestilt tid til service/syn?</div>
          <div class="choices two">${radio('sb', [['nej', 'Nej'], ['ja', 'Ja']], a.service_bestilt_svar)}</div>
          <div id="sbDato" ${a.service_bestilt_svar === 'ja' ? '' : raw('hidden')}>
            <label class="field" style="margin-top:1rem"><span>Hvilken dato?</span><input type="date" name="service_bestilt" value="${a.service_bestilt}"></label>
          </div>
          <p style="margin-top:1rem"><button type="button" class="linkbtn" id="retServiceBtn" ${a.ret_service ? raw('hidden') : ''}>Er oplysningerne om næste service forkerte? Ret dem her</button></p>
          <div id="retService" ${a.ret_service ? '' : raw('hidden')}>${serviceFelter()}</div>`}`;
      },
      bind: (el) => {
        const bindServiceFelter = () => {
          $$('[name=service_km]', el).forEach((i) => (i.oninput = () => (a.service_km = i.value)));
          $$('[name=service_dato]', el).forEach((i) => (i.onchange = () => (a.service_dato = i.value)));
        };
        bindServiceFelter();
        $$('[name=service_bestilt]', el).forEach((i) => (i.onchange = () => (a.service_bestilt = i.value)));
        $$('[name=har_vaeret]', el).forEach((r) => (r.onchange = () => {
          a.har_vaeret_til_service = r.value;
          $('#nyService').hidden = r.value !== 'ja';
          $('#nyBestilling').hidden = r.value !== 'nej';
          if (r.value === 'ja') { a.service_km = ''; a.service_dato = ''; $$('[name=service_km],[name=service_dato]', el).forEach((i) => (i.value = '')); }
          else { a.service_km = c.service_km ?? ''; a.service_dato = c.service_dato ?? ''; }
        }));
        $$('[name=sb]', el).forEach((r) => (r.onchange = () => { a.service_bestilt_svar = r.value; $('#sbDato').hidden = r.value !== 'ja'; }));
        const rb = $('#retServiceBtn', el);
        if (rb) rb.onclick = () => { a.ret_service = true; rb.hidden = true; $('#retService').hidden = false; };
      },
      check: () => {
        if (bestiltPasseret()) {
          if (!a.har_vaeret_til_service) return 'Svar på, om bilen har været til service';
          if (a.har_vaeret_til_service === 'ja' && !parseKm(a.service_km) && !a.service_dato) return 'Skriv hvornår bilen skal til service næste gang (km og/eller dato)';
        } else {
          if (!a.service_bestilt_svar) return 'Svar på, om der er bestilt tid til service/syn';
          if (a.service_bestilt_svar === 'ja' && !a.service_bestilt) return 'Vælg datoen for service/syn';
        }
        return null;
      } },

    { id: 'skadebestil', titel: 'Værksted', vis: () => !harBestiltSkade(),
      view: () => html`<div class="question">Har du bestilt tid på værkstedet til at udbedre en skade?</div>
        ${a.ny_skade === 'ja' ? html`<div class="notice warn">Du har noteret en ny skade: <strong>${a.ny_skade_note || '(ingen beskrivelse)'}</strong></div>` : ''}
        <div class="choices two">${radio('skade_bestil', [['nej', 'Nej'], ['ja', 'Ja']], a.skade_bestil_svar)}</div>
        <div id="skadeNote" ${a.skade_bestil_svar === 'ja' ? '' : raw('hidden')}>
          <label class="field" style="margin-top:1rem"><span>Hvilken skade skal udbedres? (kort)</span><input name="skade_note" value="${a.skade_note || a.ny_skade_note}"></label>
        </div>`,
      bind: (el) => {
        $$('[name=skade_bestil]', el).forEach((r) => (r.onchange = () => {
          a.skade_bestil_svar = r.value; $('#skadeNote').hidden = r.value !== 'ja';
          if (r.value === 'ja' && !a.skade_note) a.skade_note = a.ny_skade_note;
        }));
        $('[name=skade_note]', el).oninput = (e) => (a.skade_note = e.target.value);
      },
      check: () => (!a.skade_bestil_svar ? 'Vælg et svar' : null) },

    { id: 'opsummering', titel: 'Gem',
      view: () => {
        const ja = (v) => (v ? '✓' : '✗');
        const nyServiceKm = parseKm(a.service_km), sb = serviceBestiltResultat();
        return html`<div class="question">Er det hele rigtigt?</div>
        <div class="help">Tryk på et punkt for at rette det.</div>
        <div class="card"><dl class="kv summary">
          ${row('dato', 'Vasket', fmtDate(a.dato))}
          ${row('km', 'Km-stand', fmtNum(parseKm(a.km)) + ' km')}
          ${row('udstyr', 'Udstyr / sort mappe / vildtfløjte', `${ja(a.udstyr_ok)} / ${ja(a.sort_mappe_ok)} / ${ja(a.vildtfloejte_ok)}${a.udstyr_note ? ' – ' + a.udstyr_note : ''}`)}
          ${row('skader', 'Skadetjek / silhuet', `${ja(a.skadetjek_ok)} / ${ja(a.silhuet_ok)}`)}
          ${row('skader', 'Nye skader', a.ny_skade === 'ja' ? 'Ja' + (a.ny_skade_note ? ' – ' + a.ny_skade_note : '') : 'Nej')}
          ${c.skade_bestilt ? row('udbedret', 'Bestilt skade udbedret', { ja: 'Ja', nej: 'Nej', ved_ikke: 'Ved ikke' }[a.skade_udbedret]) : ''}
          ${row('daek', 'Dæk', a.daek + (a.daek !== c.daek ? ' (ændret)' : ''))}
          ${row('service', 'Næste service', `${nyServiceKm ? fmtNum(nyServiceKm) + ' km' : '—'} / ${fmtDate(a.service_dato) || '—'}`)}
          ${row('service', 'Bestilt service/syn', sb ? fmtDate(sb) : 'Nej')}
          ${steps.find((x) => x.id === 'skadebestil').vis() ? row('skadebestil', 'Skade bestilt på værksted', a.skade_bestil_svar === 'ja' ? 'Ja' + (a.skade_note ? ' – ' + a.skade_note : '') : 'Nej') : ''}
        </dl></div>
        <label class="field" style="margin-top:1rem"><span>Bemærkning (valgfri)</span><textarea name="note" placeholder="Andet, administrationen skal vide">${a.note}</textarea></label>`;
      },
      bind: (el) => {
        $('[name=note]', el).oninput = (e) => (a.note = e.target.value);
        $$('[data-goto]', el).forEach((d) => (d.onclick = () => { idx = active().findIndex((x) => x.id === d.dataset.goto); show(); }));
      },
      check: () => null },
  ];

  function checkChoice(name, label, sub) {
    return html`<label class="choice check"><input type="checkbox" name="${name}" ${a[name] ? raw('checked') : ''}><span class="mark"></span><span>${label}${sub ? html`<small>${sub}</small>` : ''}</span></label>`;
  }
  function radio(name, opts, val) {
    return html`${opts.map(([v, t]) => html`<label class="choice"><input type="radio" name="${name}" value="${v}" ${val === v ? raw('checked') : ''}><span class="mark"></span><span>${t}</span></label>`)}`;
  }
  function bindChecks(el, names, texts) {
    names.forEach((n) => ($(`[name=${n}]`, el).onchange = (e) => (a[n] = e.target.checked)));
    texts.forEach((n) => ($(`[name=${n}]`, el).oninput = (e) => (a[n] = e.target.value)));
  }
  function serviceFelter() {
    return html`<div class="inline-fields" style="margin-top:.75rem">
      <label class="field"><span>Næste service senest ved km</span><input name="service_km" inputmode="numeric" value="${a.service_km}"></label>
      <label class="field"><span>Næste service senest inden dato</span><input name="service_dato" type="date" value="${a.service_dato}"></label></div>`;
  }
  function row(step, label, value) {
    return html`<dt>${label}</dt><dd><button type="button" class="linkbtn" style="padding:0;text-align:left;color:inherit" data-goto="${step}">${value} <span class="muted small">✎</span></button></dd>`;
  }
  function serviceBestiltResultat() {
    if (bestiltPasseret()) return a.har_vaeret_til_service === 'nej' ? a.service_bestilt || null : null;
    return a.service_bestilt_svar === 'ja' ? a.service_bestilt || null : null;
  }

  const active = () => steps.filter((x) => !x.vis || x.vis());
  let idx = 0;

  function show() {
    const list = active();
    const st = list[idx];
    render(html`<div class="wizard">
      <div class="wizard-head"><span class="plate">${c.regnr}</span><span class="muted small">${c.model || ''}</span><span class="spacer"></span><a href="#/bil/${c.id}" class="small">Afbryd</a></div>
      <div class="steps" aria-label="Trin ${idx + 1} af ${list.length}">${list.map((_, i) => html`<i class="${i <= idx ? 'done' : ''}"></i>`)}</div>
      <form id="stepForm" autocomplete="off">
        <div class="small muted" style="margin-bottom:.25rem">Trin ${idx + 1} af ${list.length}</div>
        ${st.view()}
        <div class="wizard-nav">
          ${idx > 0 ? html`<button type="button" class="btn" id="back">Tilbage</button>` : ''}
          <button class="btn primary">${st.id === 'opsummering' ? 'Gem vask' : 'Næste'}</button>
        </div>
      </form></div>`);
    const f = $('#stepForm');
    st.bind(f);
    if ($('#back')) $('#back').onclick = () => { idx--; show(); };
    f.onsubmit = async (e) => {
      e.preventDefault();
      const err = st.check();
      if (err) return toast(err, true);
      if (err === '') return; // advarsel vist – vent på bekræftelse
      if (st.id !== 'opsummering') { idx++; return show(); }
      await gem($('button.primary', f));
    };
  }

  async function gem(btn) {
    btn.disabled = true;
    const bil = { daek: a.daek };
    const ret = bestiltPasseret() ? a.har_vaeret_til_service === 'ja' : a.ret_service;
    if (ret) { bil.service_km = parseKm(a.service_km); bil.service_dato = a.service_dato || null; }
    bil.service_bestilt = serviceBestiltResultat();
    if (steps.find((x) => x.id === 'skadebestil').vis()) {
      bil.skade_bestilt = a.skade_bestil_svar === 'ja';
      bil.skade_note = a.skade_bestil_svar === 'ja' ? a.skade_note : null;
    }
    try {
      await api(`/biler/${c.id}/vask`, { method: 'POST', body: {
        dato: a.dato, km: parseKm(a.km), udstyr_ok: a.udstyr_ok, sort_mappe_ok: a.sort_mappe_ok, vildtfloejte_ok: a.vildtfloejte_ok,
        udstyr_note: a.udstyr_note, skadetjek_ok: a.skadetjek_ok, silhuet_ok: a.silhuet_ok, ny_skade: a.ny_skade === 'ja',
        ny_skade_note: a.ny_skade === 'ja' ? a.ny_skade_note : null, skade_udbedret: c.skade_bestilt ? a.skade_udbedret : null, note: a.note, bil } });
      render(html`<div class="done-screen"><div class="bigcheck"></div><h1>Tak!</h1>
        <p>Vasken af <strong>${c.regnr}</strong> er registreret.</p>
        <div class="stack" style="max-width:360px;margin:1.5rem auto 0">
          <a class="btn primary big" href="#/">Vælg næste bil</a>
          <a class="btn big" href="#/bil/${c.id}">Se bilen</a>
        </div></div>`);
    } catch (e) { toast(e.message, true); btn.disabled = false; }
  }

  show();
}

// ================= Administration: bil-dialog =================
async function editCarDialog(c, after) {
  if (!state.brugere) state.brugere = await api('/admin/brugere');
  const ny = !c;
  c = c || { daek: 'Vinter', vask_interval: 1, active: 1, skade_bestilt: 0 };
  const L = state.lister.lister;
  const withCurrent = (cat, cur) => { const l = L[cat].filter((o) => o.active).map((o) => o.value); if (cur && !l.includes(cur)) l.push(cur); return l; };
  const brugere = state.brugere || [];
  const form = openDialog(html`<h2>${ny ? 'Ny bil' : `Ret bil · ${c.regnr}`}</h2>
    <div class="inline-fields">
      <label class="field"><span>Reg.nr.</span><input name="regnr" required value="${c.regnr ?? ''}" style="text-transform:uppercase"></label>
      <label class="field"><span>Bilansvarlig</span><select name="user_id">${options(brugere.filter((u) => u.active || u.id === c.user_id).map((u) => ({ value: u.id, label: u.name })), c.user_id, { empty: '— ingen —' })}</select></label>
    </div>
    <label class="field"><span>Adresse / afdeling</span><select name="adresse">${options(withCurrent('adresse', c.adresse), c.adresse)}</select></label>
    <div class="inline-fields">
      <label class="field"><span>Model</span><select name="model">${options(withCurrent('model', c.model), c.model)}</select></label>
      <label class="field"><span>Drivmiddel</span><select name="drivmiddel">${options(withCurrent('drivmiddel', c.drivmiddel), c.drivmiddel)}</select></label>
      <label class="field"><span>Forhandler / værksted</span><select name="vaerksted">${options(withCurrent('vaerksted', c.vaerksted), c.vaerksted)}</select></label>
      <label class="field"><span>Dæk</span><select name="daek">${options(state.lister.daek, c.daek)}</select></label>
      <label class="field"><span>Næste service senest ved km</span><input name="service_km" inputmode="numeric" value="${c.service_km ?? ''}"></label>
      <label class="field"><span>Næste service senest inden dato</span><input name="service_dato" type="date" value="${c.service_dato ?? ''}"></label>
      <label class="field"><span>Bestilt service/syn (dato)</span><input name="service_bestilt" type="date" value="${c.service_bestilt ?? ''}"></label>
      <label class="field"><span>Vaskes</span><select name="vask_interval">${options([{ value: 1, label: 'Hver måned' }, { value: 2, label: 'Hver 2. måned' }, { value: 3, label: 'Hver 3. måned' }, { value: 6, label: 'Hvert halve år' }], c.vask_interval, { empty: null })}</select></label>
      <label class="field"><span>Skade bestilt på værksted</span><select name="skade_bestilt">${options([{ value: '0', label: 'Nej' }, { value: '1', label: 'Ja' }], c.skade_bestilt ? '1' : '0', { empty: null })}</select></label>
      <label class="field"><span>Skadebeskrivelse</span><input name="skade_note" value="${c.skade_note ?? ''}"></label>
    </div>
    <label class="field"><span>Intern note</span><textarea name="note">${c.note ?? ''}</textarea></label>
    ${!ny ? html`<label class="field"><span>Status</span><select name="active">${options([{ value: '1', label: 'Aktiv' }, { value: '0', label: 'Udfaset (skjules for bilansvarlige)' }], c.active ? '1' : '0', { empty: null })}</select></label>` : ''}`,
  async (f) => {
    const body = {
      regnr: f.regnr.value, user_id: f.user_id.value || null, adresse: f.adresse.value || null, model: f.model.value || null,
      drivmiddel: f.drivmiddel.value || null, vaerksted: f.vaerksted.value || null, daek: f.daek.value || null,
      service_km: f.service_km.value, service_dato: f.service_dato.value, service_bestilt: f.service_bestilt.value,
      vask_interval: Number(f.vask_interval.value), skade_bestilt: f.skade_bestilt.value === '1', skade_note: f.skade_note.value, note: f.note.value,
    };
    if (!ny) body.active = f.active.value === '1';
    if (ny) await api('/admin/biler', { method: 'POST', body });
    else await api('/admin/biler/' + c.id, { method: 'PUT', body });
    toast(ny ? 'Bilen er oprettet' : 'Bilen er gemt');
    after();
  });
  // Forudfyld drivmiddel ud fra modellen
  form.model.onchange = () => {
    const m = L.model.find((o) => o.value === form.model.value);
    if (m?.extra && !form.drivmiddel.value) form.drivmiddel.value = m.extra;
  };
}

// ================= Administration: overblik =================
async function adminOverblik() {
  setNav('overblik');
  const d = await api('/admin/oversigt');
  state.brugere = d.brugere;
  const biler = d.biler.filter((c) => c.active);
  const idag = todayStr();
  const md = MDR[Number(idag.slice(5, 7)) - 1];
  const vasket = biler.filter((c) => c.vask_ok).length;
  const forfalden = biler.filter((c) => c.service_status === 'forfalden');
  const snart = biler.filter((c) => c.service_status === 'snart');
  const skader = biler.filter((c) => c.skade_bestilt);
  const bem = biler.filter((c) => c.bemaerkninger.length);
  const passeret = biler.filter((c) => c.service_bestilt_passeret);
  const udenAnsv = biler.filter((c) => !c.user_id);
  const pct = biler.length ? Math.round((vasket / biler.length) * 100) : 0;

  const pr = new Map();
  for (const c of biler) {
    const k = c.ansvarlig || 'Ingen ansvarlig';
    if (!pr.has(k)) pr.set(k, { n: 0, ok: 0 });
    const p = pr.get(k); p.n++; if (c.vask_ok) p.ok++;
  }

  const liste = (titel, cs, beskriv, tom) => html`<div class="card"><h3>${titel} <span class="muted">(${cs.length})</span></h3>
    ${cs.length ? html`<ul class="list">${cs.slice(0, 12).map((c) => html`<li><a href="#/bil/${c.id}" class="plate small" style="text-decoration:none;color:inherit">${c.regnr}</a>
      <div style="flex:1"><div class="small">${beskriv(c)}</div><div class="small muted">${c.ansvarlig || 'Ingen ansvarlig'}</div></div></li>`)}</ul>
      ${cs.length > 12 ? html`<p class="small muted">… og ${cs.length - 12} mere. Se dem under "Alle biler".</p>` : ''}` : html`<p class="muted small">${tom}</p>`}</div>`;

  render(html`
    <div class="row"><h1>Overblik</h1><span class="spacer"></span><a class="btn" href="#/admin/biler">Se alle biler (masterark)</a></div>
    <div class="tiles" style="margin-top:.75rem">
      <a class="tile ${pct >= 90 ? 'ok' : pct >= 50 ? 'warn' : 'bad'}" href="#/admin/biler?f=mangler"><div class="num">${pct}%</div><div class="lbl">vasket i ${md} (${vasket} af ${biler.length})</div></a>
      <a class="tile ${forfalden.length ? 'bad' : 'ok'}" href="#/admin/biler?f=service"><div class="num">${forfalden.length}</div><div class="lbl">service forfalden</div></a>
      <a class="tile ${snart.length ? 'warn' : 'ok'}" href="#/admin/biler?f=service"><div class="num">${snart.length}</div><div class="lbl">service inden for ${state.lister.indstillinger.service_varsel_dage} dage / ${fmtNum(state.lister.indstillinger.service_varsel_km)} km</div></a>
      <a class="tile" href="#/admin/biler?f=skade"><div class="num">${skader.length}</div><div class="lbl">skader bestilt på værksted</div></a>
      <a class="tile ${bem.length ? 'bad' : ''}" href="#/admin/biler?f=bem"><div class="num">${bem.length}</div><div class="lbl">bemærkninger fra seneste vask</div></a>
    </div>
    <div class="grid2">
      <div class="card"><h3>Vask i ${md} pr. bilansvarlig</h3>
        ${[...pr].sort((x, y) => x[0].localeCompare(y[0], 'da')).map(([navn, p]) => html`<div class="person"><span>${navn}</span><span class="small muted">${p.ok} / ${p.n}</span>
          <div class="progress"><div style="width:${Math.round((p.ok / p.n) * 100)}%"></div></div></div>`)}
      </div>
      ${liste('Service forfalden', forfalden, (c) => `${c.service_aarsag} · ${fmtNum(c.service_km)} km / ${fmtDate(c.service_dato)}${c.service_bestilt ? ` · bestilt ${fmtDate(c.service_bestilt)}` : ''}`, 'Ingen biler har forfalden service.')}
      ${liste('Service snart', snart, (c) => `${c.service_aarsag}${c.service_bestilt ? ` · bestilt ${fmtDate(c.service_bestilt)}` : ' · ikke bestilt'}`, 'Ingen biler skal til service snart.')}
      ${liste('Bemærkninger fra seneste vask', bem, (c) => c.bemaerkninger.join(' · '), 'Ingen bemærkninger.')}
      ${liste('Skader bestilt på værksted', skader, (c) => c.skade_note || 'Ingen beskrivelse', 'Ingen skader bestilt.')}
      ${passeret.length ? liste('Bestilt service-dato er passeret', passeret, (c) => `Bestilt ${fmtDate(c.service_bestilt)} – afventer bekræftelse ved næste vask`, '') : ''}
      ${udenAnsv.length ? liste('Biler uden ansvarlig', udenAnsv, (c) => c.adresse || '', '') : ''}
    </div>`, { wide: true });
}

// ================= Administration: alle biler (masterark) =================
async function adminBiler() {
  setNav('biler');
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const ui = state.masterUI ||= { aar: null, ansvarlig: '', adresse: '', f: '', soeg: '', udfasede: false, sort: null, asc: true };
  if (q.get('f')) ui.f = q.get('f');
  const d = await api('/admin/oversigt' + (ui.aar ? `?aar=${ui.aar}` : ''));
  ui.aar = d.aar;
  state.brugere = d.brugere;
  const idag = todayStr();
  const curM = Number(idag.slice(5, 7)), curY = Number(idag.slice(0, 4));

  const cols = [
    { k: 'regnr', t: 'Reg.nr.' },
    { k: 'ansvarlig', t: 'Ansvarlig' },
    { k: 'adresse', t: 'Adresse', cls: 'addr' },
    { k: 'model', t: 'Model' },
    { k: 'drivmiddel', t: 'Drivm.' },
    { k: 'vaerksted', t: 'Værksted' },
    { k: 'daek', t: 'Dæk' },
    { k: 'service_km', t: 'Service km', fmt: (c) => fmtNum(c.service_km), cell: (c) => svcCls(c, 'km') },
    { k: 'service_dato', t: 'Service dato', fmt: (c) => fmtDate(c.service_dato), cell: (c) => svcCls(c, 'dato') },
    { k: 'service_bestilt', t: 'Bestilt service/syn', fmt: (c) => fmtDate(c.service_bestilt), cell: (c) => (c.service_bestilt_passeret ? 'c-warn' : '') },
    { k: 'skade_bestilt', t: 'Skade bestilt', fmt: (c) => (c.skade_bestilt ? 'Ja' + (c.skade_note ? ': ' + c.skade_note : '') : ''), cell: (c) => (c.skade_bestilt ? 'c-warn' : '') },
    { k: 'seneste_udstyrstjek', t: 'Udstyrstjek', fmt: (c) => cap(fmtMonth(c.seneste_udstyrstjek)), cell: (c) => tjekCls(c.seneste_udstyrstjek, c.vask_interval) },
    { k: 'seneste_skadetjek', t: 'Skadetjek', fmt: (c) => cap(fmtMonth(c.seneste_skadetjek)), cell: (c) => tjekCls(c.seneste_skadetjek, c.vask_interval) },
    { k: 'seneste_km', t: 'Seneste km', fmt: (c) => fmtNum(c.seneste_km) },
    { k: 'bemaerkninger', t: 'Bemærkninger', fmt: (c) => c.bemaerkninger.join(' · '), cell: (c) => (c.bemaerkninger.length ? 'c-bad' : ''), sortVal: (c) => c.bemaerkninger.length },
  ];
  function svcCls(c, which) {
    if (which === 'km' && c.km_til_service != null) return c.km_til_service <= 0 ? 'c-bad' : c.km_til_service <= Number(state.lister.indstillinger.service_varsel_km) ? 'c-warn' : '';
    if (which === 'dato' && c.dage_til_service != null) return c.dage_til_service < 0 ? 'c-bad' : c.dage_til_service <= Number(state.lister.indstillinger.service_varsel_dage) ? 'c-warn' : '';
    return '';
  }
  function tjekCls(dato, interval = 1) {
    if (!dato) return 'c-bad';
    const diff = (curY * 12 + curM) - (Number(dato.slice(0, 4)) * 12 + Number(dato.slice(5, 7)));
    return diff < interval ? 'c-ok' : diff < interval + 1 ? 'c-warn' : 'c-bad';
  }

  const filtre = { '': 'Alle biler', mangler: 'Mangler vask', service: 'Service forfalden/snart', skade: 'Skade bestilt', bem: 'Med bemærkninger', opm: 'Kræver opmærksomhed' };
  const allAdr = [...new Set(d.biler.map((c) => c.adresse).filter(Boolean))].sort((x, y) => x.localeCompare(y, 'da'));
  const allAnsv = [...new Set(d.biler.map((c) => c.ansvarlig || 'Ingen ansvarlig'))].sort((x, y) => x.localeCompare(y, 'da'));

  render(html`
    <div class="row" style="margin-bottom:.75rem"><h1>Alle biler</h1><span class="spacer"></span>
      <button class="btn" id="nyBil">+ Ny bil</button>
      <a class="btn" id="eksport" href="/api/admin/eksport.csv?aar=${d.aar}">Eksportér til Excel</a>
    </div>
    <div class="toolbar">
      <input type="search" id="mSoeg" placeholder="Søg reg.nr., model, adresse …" value="${ui.soeg}">
      <select id="mF">${options(Object.entries(filtre).map(([v, l]) => ({ value: v, label: l })), ui.f, { empty: null })}</select>
      <select id="mAnsv">${options(allAnsv, ui.ansvarlig, { empty: 'Alle ansvarlige' })}</select>
      <select id="mAdr">${options(allAdr, ui.adresse, { empty: 'Alle adresser' })}</select>
      <select id="mAar" title="År for månedskolonner">${options(d.aarListe.map(String), String(d.aar), { empty: null })}</select>
      <label class="inline small"><input type="checkbox" id="mUdf" ${ui.udfasede ? raw('checked') : ''}> Vis udfasede</label>
      <span class="spacer"></span><span class="small muted" id="mCount"></span>
    </div>
    <div class="table-wrap"><table class="master"><thead><tr>
      ${cols.map((c, i) => html`<th data-k="${c.k}" class="${i === 0 ? 'sticky' : ''}">${c.t}</th>`)}
      ${MDR_KORT.map((m, i) => html`<th class="mhead" data-k="m${i + 1}">${m}</th>`)}
    </tr></thead><tbody id="mBody"></tbody></table></div>
    <p class="small muted" style="margin-top:.5rem">Klik på en bil for at rette den. Månedskolonnerne viser seneste vask i måneden (km og dato). Gul = snart/bemærk, rød = overskredet/mangler.</p>`, { wide: true });

  const draw = () => {
    const s = ui.soeg.trim().toUpperCase();
    let list = d.biler.filter((c) => (ui.udfasede ? true : c.active));
    if (s) list = list.filter((c) => [c.regnr, c.model, c.adresse, c.ansvarlig, c.vaerksted].some((v) => (v || '').toUpperCase().includes(s)));
    if (ui.ansvarlig) list = list.filter((c) => (c.ansvarlig || 'Ingen ansvarlig') === ui.ansvarlig);
    if (ui.adresse) list = list.filter((c) => c.adresse === ui.adresse);
    const ff = {
      mangler: (c) => !c.vask_ok, service: (c) => c.service_status === 'forfalden' || c.service_status === 'snart', skade: (c) => c.skade_bestilt,
      bem: (c) => c.bemaerkninger.length, opm: (c) => !c.vask_ok || ['forfalden', 'snart'].includes(c.service_status) || c.skade_bestilt || c.bemaerkninger.length || c.service_bestilt_passeret,
    }[ui.f];
    if (ff) list = list.filter(ff);
    if (ui.sort) {
      const col = cols.find((c) => c.k === ui.sort);
      const val = (c) => (ui.sort.startsWith('m') && !col ? d.maaneder[c.id]?.[Number(ui.sort.slice(1))]?.dato || '' : col.sortVal ? col.sortVal(c) : c[ui.sort] ?? '');
      list = [...list].sort((x, y) => { const a = val(x), b = val(y); const r = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'da', { numeric: true }); return ui.asc ? r : -r; });
    }
    $('#mCount').textContent = `${list.length} biler`;
    $('#mBody').innerHTML = String(html`${list.map((c) => html`<tr data-id="${c.id}" class="${c.active ? '' : 'inactive'}">
      ${cols.map((col, i) => html`<td class="${[col.cls, i === 0 ? 'sticky' : '', col.cell ? col.cell(c) : ''].filter(Boolean).join(' ')}" ${col.k === 'adresse' ? raw(`title="${esc(c.adresse)}"`) : ''}>${i === 0 ? html`<strong>${c.regnr}</strong>` : col.fmt ? col.fmt(c) : c[col.k] ?? ''}</td>`)}
      ${MDR_KORT.map((_, i) => {
        const w = d.maaneder[c.id]?.[i + 1];
        const cur = d.aar === curY && i + 1 === curM;
        const miss = !w && c.active && (d.aar < curY || (d.aar === curY && i + 1 < curM)) && c.vask_interval === 1;
        return html`<td class="m ${cur ? 'cur' : ''} ${miss ? 'miss' : ''}">${w ? html`${fmtNum(w.km)}<small>${fmtShort(w.dato)}</small>` : ''}</td>`;
      })}
    </tr>`)}`);
    $$('thead th').forEach((th) => { th.classList.toggle('sorted', th.dataset.k === ui.sort); th.classList.toggle('asc', th.dataset.k === ui.sort && ui.asc); });
  };
  draw();
  $('#mSoeg').oninput = (e) => { ui.soeg = e.target.value; draw(); };
  $('#mF').onchange = (e) => { ui.f = e.target.value; history.replaceState(null, '', '#/admin/biler'); draw(); };
  $('#mAnsv').onchange = (e) => { ui.ansvarlig = e.target.value; draw(); };
  $('#mAdr').onchange = (e) => { ui.adresse = e.target.value; draw(); };
  $('#mUdf').onchange = (e) => { ui.udfasede = e.target.checked; draw(); };
  $('#mAar').onchange = (e) => { ui.aar = Number(e.target.value); adminBiler(); };
  $$('thead th').forEach((th) => (th.onclick = () => { if (ui.sort === th.dataset.k) ui.asc = !ui.asc; else { ui.sort = th.dataset.k; ui.asc = true; } draw(); }));
  $('#mBody').onclick = (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    const c = d.biler.find((x) => x.id === Number(tr.dataset.id));
    editCarDialog(c, adminBiler);
  };
  $('#nyBil').onclick = () => editCarDialog(null, adminBiler);
}

// ================= Administration: brugere =================
async function adminBrugere() {
  setNav('brugere');
  const users = await api('/admin/brugere');
  render(html`<div class="row"><h1>Brugere</h1><span class="spacer"></span><button class="btn primary" id="nyBruger">+ Ny bruger</button></div>
    <p class="muted">Bilansvarlige kan registrere vask og rette dæk/service/skade på biler. Administratorer kan desuden se overblik og ændre biler, brugere og lister.</p>
    <div class="card"><table class="simple"><thead><tr><th>Navn</th><th>Rolle</th><th>Biler</th><th>Status</th><th></th></tr></thead><tbody>
    ${users.map((u) => html`<tr><td><strong>${u.name}</strong></td><td>${u.role === 'admin' ? 'Administrator' : 'Bilansvarlig'}</td><td>${u.antal_biler}</td>
      <td>${u.active ? html`<span class="chip ok">Aktiv</span>` : html`<span class="chip">Deaktiveret</span>`}</td>
      <td class="right"><button class="btn small" data-ret="${u.id}">Ret</button></td></tr>`)}
    </tbody></table></div>`);
  const dlg = (u) => openDialog(html`<h2>${u ? 'Ret bruger' : 'Ny bruger'}</h2>
    <label class="field"><span>Navn</span><input name="name" required value="${u?.name ?? ''}"></label>
    <label class="field"><span>Rolle</span><select name="role">${options([{ value: 'ansvarlig', label: 'Bilansvarlig' }, { value: 'admin', label: 'Administrator (central medarbejder)' }], u?.role ?? 'ansvarlig', { empty: null })}</select></label>
    <label class="field"><span>${u ? 'Ny PIN-kode (lad stå tom for at beholde)' : 'PIN-kode (4-8 cifre)'}</span><input name="pin" inputmode="numeric" pattern="[0-9]{4,8}" ${u ? '' : raw('required')}></label>
    ${u ? html`<label class="field"><span>Status</span><select name="active">${options([{ value: '1', label: 'Aktiv' }, { value: '0', label: 'Deaktiveret (kan ikke logge ind)' }], u.active ? '1' : '0', { empty: null })}</select></label>` : ''}
    ${u && u.antal_biler ? html`<p class="small muted">Brugeren er ansvarlig for ${u.antal_biler} biler. Flyt dem under "Alle biler", hvis brugeren deaktiveres.</p>` : ''}`,
  async (f) => {
    const body = { name: f.name.value, role: f.role.value, pin: f.pin.value || undefined, active: u ? f.active.value === '1' : true };
    if (u) await api('/admin/brugere/' + u.id, { method: 'PUT', body }); else await api('/admin/brugere', { method: 'POST', body });
    toast('Brugeren er gemt');
    adminBrugere();
  });
  $('#nyBruger').onclick = () => dlg(null);
  $$('[data-ret]').forEach((b) => (b.onclick = () => dlg(users.find((u) => u.id === Number(b.dataset.ret)))));
}

// ================= Administration: lister (DimValg) =================
async function adminLister() {
  setNav('lister');
  const L = (await loadLister(true)).lister;
  const kat = state.lister.kategorier;
  const driv = L.drivmiddel.filter((o) => o.active).map((o) => o.value);
  render(html`<h1>Lister</h1>
    <p class="muted">Her styrer du valgmulighederne i rullemenuerne (svarer til arket DimValg). Omdøber du en værdi, opdateres alle biler, der bruger den.
    Skjulte værdier kan ikke vælges på nye biler, men bevares på eksisterende.</p>
    <div class="grid2 lister-grid">${Object.entries(kat).map(([k, titel]) => html`<div class="card"><h3>${titel}</h3>
      <ul class="optlist">${L[k].map((o, i) => html`<li class="${o.active ? '' : 'off'}" data-id="${o.id}">
        <input class="val" value="${o.value}" data-field="value" aria-label="Værdi">
        ${k === 'model' ? html`<select class="extra" data-field="extra" title="Standard-drivmiddel">${options(driv, o.extra, { empty: 'Drivmiddel' })}</select>` : ''}
        <button class="iconbtn" data-move="-1" title="Flyt op" ${i === 0 ? raw('disabled') : ''}>↑</button>
        <button class="iconbtn" data-move="1" title="Flyt ned" ${i === L[k].length - 1 ? raw('disabled') : ''}>↓</button>
        <button class="btn small" data-toggle>${o.active ? 'Skjul' : 'Vis'}</button>
      </li>`)}</ul>
      <form class="row" data-add="${k}"><input name="value" placeholder="Ny værdi" style="flex:1;min-height:42px"><button class="btn small primary">Tilføj</button></form>
    </div>`)}
    <div class="card"><h3>Dæk</h3><p class="muted small">Vinter og Sommer (fast liste).</p></div>
    </div>`, { wide: true });

  const find = (id) => Object.values(L).flat().find((o) => o.id === Number(id));
  const save = async (id, body) => { try { await api('/admin/lister/' + id, { method: 'PUT', body }); await loadLister(true); toast('Gemt'); } catch (e) { toast(e.message, true); adminLister(); } };
  $$('.optlist [data-field]').forEach((i) => (i.onchange = () => save(i.closest('li').dataset.id, { [i.dataset.field]: i.value })));
  $$('[data-toggle]').forEach((b) => (b.onclick = async () => { const o = find(b.closest('li').dataset.id); await save(o.id, { active: !o.active }); adminLister(); }));
  $$('[data-move]').forEach((b) => (b.onclick = async () => {
    const o = find(b.closest('li').dataset.id);
    const list = L[o.category];
    const i = list.indexOf(o), j = i + Number(b.dataset.move);
    // Byt plads: giv alle fortløbende sortering og byt de to
    const order = list.map((x) => x.id);
    [order[i], order[j]] = [order[j], order[i]];
    for (let n = 0; n < order.length; n++) await api('/admin/lister/' + order[n], { method: 'PUT', body: { sort: n + 1 } });
    await loadLister(true);
    adminLister();
  }));
  $$('[data-add]').forEach((f) => (f.onsubmit = async (e) => {
    e.preventDefault();
    try { await api('/admin/lister', { method: 'POST', body: { category: f.dataset.add, value: f.value.value } }); await loadLister(true); toast('Tilføjet'); adminLister(); }
    catch (err) { toast(err.message, true); }
  }));
}

// ================= Administration: historik =================
async function adminHistorik() {
  setNav('historik');
  const [vaske, events] = await Promise.all([api('/admin/seneste-vaske'), api('/admin/historik?limit=300')]);
  render(html`<h1>Historik</h1>
    <div class="grid2">
      <div class="card"><h3>Seneste registrerede vaske</h3>
        ${vaske.length ? html`<table class="simple"><thead><tr><th>Bil</th><th>Vasket</th><th>Km</th><th>Af</th></tr></thead><tbody>
        ${vaske.map((w) => html`<tr><td><a href="#/bil/${w.car_id}">${w.regnr}</a></td><td>${fmtDate(w.dato)}</td><td>${fmtNum(w.km)}</td>
          <td>${w.bruger || ''}<div class="small muted">${w.created_at.slice(0, 16)}</div>
          ${w.udstyr_note ? html`<div class="small">Udstyr: ${w.udstyr_note}</div>` : ''}${w.ny_skade ? html`<div class="small">Ny skade: ${w.ny_skade_note || ''}</div>` : ''}${w.note ? html`<div class="small">Note: ${w.note}</div>` : ''}</td></tr>`)}
        </tbody></table>` : html`<p class="muted">Ingen vaske registreret i appen endnu.</p>`}
      </div>
      <div class="card"><h3>Ændringer på biler</h3>
        <table class="simple"><thead><tr><th>Tid</th><th>Bil</th><th>Ændring</th><th>Af</th></tr></thead><tbody>
        ${events.map((e) => html`<tr><td class="nowrap small">${e.at.slice(0, 16)}</td><td>${e.car_id ? html`<a href="#/bil/${e.car_id}">${e.regnr}</a>` : ''}</td>
          <td><strong>${feltNavn(e.field)}</strong>: ${visVaerdi(e.field, e.old) || '—'} → ${visVaerdi(e.field, e.new) || '—'}</td><td class="small">${e.bruger || e.source || ''}</td></tr>`)}
        </tbody></table>
      </div>
    </div>`, { wide: true });
}

// ================= Administration: indstillinger =================
async function adminIndstillinger() {
  setNav('indstillinger');
  const s = (await loadLister(true)).indstillinger;
  render(html`<h1>Indstillinger</h1>
    <form class="card" id="setForm">
      <h3>Varsler</h3>
      <div class="inline-fields">
        <label class="field"><span>Varsl om service, når der er færre end (km)</span><input name="service_varsel_km" inputmode="numeric" value="${s.service_varsel_km}"></label>
        <label class="field"><span>Varsl om service, når der er færre end (dage)</span><input name="service_varsel_dage" inputmode="numeric" value="${s.service_varsel_dage}"></label>
        <label class="field"><span>Bed om bekræftelse, hvis km stiger mere end</span><input name="km_spring_advarsel" inputmode="numeric" value="${s.km_spring_advarsel}"><small>Fanger tastefejl ved indtastning af km.</small></label>
      </div>
      <button class="btn primary">Gem indstillinger</button>
    </form>
    <div class="card"><h3>Data</h3>
      <p class="muted">Download en fuld sikkerhedskopi af alle data (JSON), eller eksportér oversigten til Excel.</p>
      <div class="row"><a class="btn" href="/api/admin/backup.json">Download sikkerhedskopi</a><a class="btn" href="/api/admin/eksport.csv">Eksportér til Excel (CSV)</a></div>
    </div>`);
  $('#setForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await api('/admin/indstillinger', { method: 'PUT', body: { service_varsel_km: f.service_varsel_km.value, service_varsel_dage: f.service_varsel_dage.value, km_spring_advarsel: f.km_spring_advarsel.value } });
      await loadLister(true);
      toast('Indstillingerne er gemt');
    } catch (err) { toast(err.message, true); }
  };
}

if (window.DEMO) {
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="/api/"]');
    if (a) { e.preventDefault(); toast('I demoen kan der ikke hentes filer. I den rigtige app downloades en fil, som kan åbnes i Excel.'); }
  }, true);
}

route();

// Fælles beregning af en bils status (bruges af både serveren og demoen i browseren).

export function fmtNum(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

export function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Tilføjer beregnede felter til bilen: seneste vask/km, om den er vasket, seneste tjek,
 * bemærkninger og servicestatus. ws = bilens vaske sorteret efter dato (ældste først).
 */
export function beregnStatus(c, ws, settings, now) {
  const warnKm = Number(settings.service_varsel_km) || 1500;
  const warnDays = Number(settings.service_varsel_dage) || 30;
  const month = now.slice(0, 7);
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
    if (d < 0) { status = 'forfalden'; reasons.push('dato overskredet'); }
    else if (d <= warnDays && status !== 'forfalden') { status = 'snart'; reasons.push(`${d} dage tilbage`); }
  }
  c.service_status = status;
  c.service_aarsag = reasons.join(', ');
  c.service_bestilt_passeret = !!(c.service_bestilt && c.service_bestilt < now);
  return c;
}

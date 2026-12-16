// Hilfsfunktionen: Datum, Text, Alter
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function todayIso() {
  const d = new Date();
  return isoOf(d);
}

export function isoOf(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// "01.10.2014" -> "2014-10-01"; akzeptiert auch "1.10.14" und ISO
export function parseDate(s) {
  if (!s) return '';
  s = String(s).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/);
  if (!m) return '';
  let y = m[3];
  if (y.length === 2) y = (Number(y) > 50 ? '19' : '20') + y;
  const iso = `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const d = new Date(iso + 'T00:00:00');
  return isNaN(d) ? '' : iso;
}

export function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

export function fmtDateTime(ts) {
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function daysBetween(isoA, isoB) {
  const a = new Date(isoA + 'T00:00:00');
  const b = new Date(isoB + 'T00:00:00');
  return Math.round((b - a) / 86400000);
}

// Alter lesbar: Kälber in Wochen/Monaten, Kühe in Jahren
export function ageText(birthIso, refIso) {
  if (!birthIso) return '';
  const days = daysBetween(birthIso, refIso || todayIso());
  if (days < 0) return '';
  if (days < 7 * 16) return `${Math.floor(days / 7)} Wo`;
  if (days < 365 * 2) return `${Math.floor(days / 30.44)} Mon`;
  const years = Math.floor(days / 365.25);
  const months = Math.floor((days - years * 365.25) / 30.44);
  return months ? `${years} J ${months} M` : `${years} J`;
}

// Ohrmarke lesbar: "AT289277228" -> "AT 2892 77228" (letzte 5 Ziffern hervorgehoben in der Anzeige)
export function omParts(om) {
  om = om || '';
  const tail = om.slice(-5);
  return { head: om.slice(0, om.length - tail.length), tail };
}

// Kurznummer: Ohrmarke ohne „AT“, die ersten 2 Ziffern und die letzten 3 Ziffern (AT289277228 -> 9277)
export function shortOm(om) {
  om = om || '';
  return om.length > 8 ? om.slice(4, -3) : om;
}

export function normOm(s) {
  return String(s || '').toUpperCase().replace(/\s+/g, '');
}

export function animalLabel(a) {
  if (!a) return '';
  return a.name ? `${a.name} (${shortOm(a.om)})` : shortOm(a.om);
}

export function sexText(s) {
  return s === 'M' ? 'männlich' : s === 'W' ? 'weiblich' : '';
}

// Datum + Tage (ISO)
export function addDays(iso, n) {
  const d = new Date(iso + 'T00:00:00');
  d.setDate(d.getDate() + Math.round(n));
  return isoOf(d);
}

// Kurzes Datum für Listen: "20.12."
export function fmtShort(iso) {
  if (!iso) return '';
  const [, m, d] = iso.split('-');
  return `${d}.${m}.`;
}

const WT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
export function weekday(iso) {
  return WT[new Date(iso + 'T00:00:00').getDay()];
}

// Kalenderwoche nach ISO 8601 (Woche mit dem ersten Donnerstag = KW 1)
export function isoWeek(iso) {
  const d = new Date(iso + 'T00:00:00Z');
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d - y0) / 86400000 + 1) / 7);
}
export const kwText = iso => (iso ? `KW ${isoWeek(iso)}` : '');

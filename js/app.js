// Herdenmanager – Etappe 4: Futter und Lohnunternehmer (Ernte, Zukauf, Verkauf, Jahresliste)
// Etappe 3: Schlachtplanung, Schlachtabrechnung, Archiv-Export
// Etappe 1: Tierkartei, AMA-Import, Notizen, Fotos, Tierliste (PDF), Sicherung, Zuletzt erfasst
// Etappe 2: Fruchtbarkeit (Brunst, Belegung, TU, Kalbung, ZKZ), Behandlungen mit Wartezeit, Kastration, Termine
import * as db from './db.js';
import { esc, todayIso, fmtDate, fmtDateTime, ageText, daysBetween, omParts, normOm, shortOm, animalLabel, sexText, parseDate, addDays, fmtShort, weekday, kwText } from './util.js';
import { decodeBytes, parseAmaCsv, isRdvCsv, parseRdvCsv, isNachtragCsv, parseNachtragCsv } from './csv.js';
import { buildTierlistePdf, buildTablePdf } from './pdf.js';
import { DEFAULTS, EVENT_TYPES, BEHANDLUNG_ARTEN, BEHANDLUNG_DURCH, behandlungOffen, STATUS_TEXT, eventsOf, cowState, calvingDates, wartezeitBis, TU_MIN_TAGE, buildTermine, termineInRange } from './repro.js';
import { createBackupFile, markBackupDone, lastBackup, readBackupFile, restoreBackup } from './backup.js';
import { planCalf, datumWarnungen, mehrereKaelber, sammelVorschlaege, wochentagName, addYears } from './schlacht.js';
import { readAbrechnung, klasse } from './abrechnung.js';
import { makeZip, toCsv, safeName } from './zip.js';
import { ERNTE_ARTEN, ZUKAUF_ARTEN, VERKAUF_ARTEN, QUALITAET, TYP, FUTTER_DEFAULTS, yearOf, euro, feldListe, ballenPreis, betragOf, futterTitle, felderOf, offenLu, futterTermine, jahresSumme, LISTE_HEAD, listeRows, sortListe } from './futter.js';

export const APP_VERSION = '4.3.3';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const main = () => $('#main');

const ABGANG_ARTEN = ['Schlachtung', 'Verkauf zur Weitermast', 'Verendung', 'Sonstiges'];
const ROLLEN = { kuh: 'Kuh', kalb: 'Kalb', sonstige: 'Sonstiges Tier' };

let animals = [];
let byId = {};
let events = [];
let settings = { ...DEFAULTS };
let doneTermine = {};
let termRange = 'heute';
let listFilter = { text: '', role: 'alle', order: 'alt' };
let archFilter = { text: '', von: '', bis: '', kuh: '', order: 'neu' };
let importState = null;
let rdvState = null;
let nachState = null;
let futter = [];
let felderMeta = {};
let preiseMeta = {};
let futterSet = { ...FUTTER_DEFAULTS };
let futterYear = null;

// ---------- Daten ----------
async function reload() {
  animals = await db.getAll('animals');
  byId = Object.fromEntries(animals.map(a => [a.id, a]));
  events = await db.getAll('events');
  settings = { ...DEFAULTS, ...(await db.getMeta('repro', {})) };
  doneTermine = await db.getMeta('termineErledigt', {});
  futter = await db.getAll('futter');
  felderMeta = await db.getMeta('feldstuecke', {});
  preiseMeta = await db.getMeta('ballenpreise', {});
  futterSet = { ...FUTTER_DEFAULTS, ...(await db.getMeta('futterSet', {})) };
}

// Alle Termine: Tiere (Fruchtbarkeit, Kälber, Wartezeiten) und Zahlungs-Erinnerungen aus dem Futter-Bereich
function allTermine() {
  return buildTermine(animals, events, settings).concat(futterTermine(futter, preiseMeta, futterSet))
    .sort((a, b) => a.date.localeCompare(b.date));
}

const active = () => animals.filter(a => a.status !== 'archiv');
const cowsActive = () => sortAnimals(active().filter(a => a.role === 'kuh'));

function sortAnimals(list) {
  return list.slice().sort((a, b) => (a.name || shortOm(a.om)).localeCompare(b.name || b.om, 'de'));
}

function calvesOf(cow, includeArchive = false) {
  return animals.filter(a => a.damId === cow.id && a.role === 'kalb' && (includeArchive || a.status !== 'archiv'))
    .sort((a, b) => (b.birth || '').localeCompare(a.birth || ''));
}

function currentCalf(cow) {
  return calvesOf(cow)[0] || null;
}

async function saveAnimal(a, label) {
  a.updated = Date.now();
  if (!a.created) a.created = a.updated;
  await db.put('animals', a);
  await db.journal('tier', 'animals', a.id, a.id, label);
  await reload();
  requestPersist();
}

let persistAsked = false;
function requestPersist() {
  if (persistAsked || !navigator.storage || !navigator.storage.persist) return;
  persistAsked = true;
  navigator.storage.persist().catch(() => {});
}

// ---------- Kleine Bausteine ----------
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2600);
}

const openModals = new Set();
function closeAllModals() { [...openModals].forEach(c => c(null)); }

function modal(html, onMount) {
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap';
    wrap.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
    document.body.appendChild(wrap);
    document.body.classList.add('no-scroll');
    const close = val => {
      openModals.delete(close);
      wrap.remove();
      if (!$('.modal-wrap')) document.body.classList.remove('no-scroll');
      resolve(val);
    };
    openModals.add(close);
    wrap.addEventListener('click', e => { if (e.target === wrap) close(null); });
    $$('[data-close]', wrap).forEach(b => b.addEventListener('click', () => close(b.dataset.close === '' ? null : b.dataset.close)));
    if (onMount) onMount(wrap, close);
  });
}

function confirmDlg(text, okLabel = 'Ja', danger = false, cancelLabel = 'Abbrechen') {
  return modal(`<p class="dlg-text">${esc(text)}</p>
    <div class="btn-row"><button class="btn" data-close="">${esc(cancelLabel)}</button>
    <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-close="ok">${esc(okLabel)}</button></div>`)
    .then(v => v === 'ok');
}

// Zitzen: Lage VL, VR, HL, HR (links/rechts aus Sicht der Kuh); ohne Angabe alle intakt
const ZITZEN = ['VL', 'VR', 'HL', 'HR'];
function zitzenLage(a) {
  return a.zitzenLage || { VL: true, VR: true, HL: true, HR: true };
}
function zitzenAnzahl(a) {
  if (a.zitzenLage) return ZITZEN.filter(z => a.zitzenLage[z]).length;
  return a.zitzen !== undefined && a.zitzen !== null && a.zitzen !== '' ? Number(a.zitzen) : 4;
}
// Kurz: kaputte Zitzen, z. B. „HL ✕“ oder „VR, HL ✕“
function zitzenKurz(a) {
  if (!a.zitzenLage) return '';
  const weg = ZITZEN.filter(z => !a.zitzenLage[z]);
  return weg.length ? weg.join(', ') + ' ✕' : '';
}
function isKastriert(a) {
  return a.sex === 'M' && events.some(e => e.animalId === a.id && e.type === 'kastration');
}

// In Listen und Überschriften nur die Kurznummer, die volle Ohrmarke steht bei „Ohrmarke“
function omHtml(om) {
  return `<span class="om"><b>${esc(shortOm(om))}</b></span>`;
}

// Geschlecht als deutliches Symbol (bei Kühen nicht nötig, die sind immer weiblich)
function sexIcon(a) {
  if (a.sex === 'M') return '<span class="sex sex-m" title="männlich">♂</span>';
  if (a.sex === 'W') return '<span class="sex sex-w" title="weiblich">♀</span>';
  return '<span class="row-icon">🐮</span>';
}

function badge(text, cls = '') {
  return `<span class="badge ${cls}">${esc(text)}</span>`;
}

async function shareOrDownload(file, title) {
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title });
      return 'shared';
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return 'aborted';
  }
  downloadFile(file);
  return 'downloaded';
}

function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// Mehrere Dateien auf einmal (z. B. AMA- und RDV-Liste): langes Tippen auf die erste, dann weitere antippen
function pickFiles(accept) {
  return new Promise(resolve => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.multiple = true;
    if (accept) inp.accept = accept;
    inp.style.display = 'none';
    inp.addEventListener('change', () => { resolve([...inp.files]); inp.remove(); });
    document.body.appendChild(inp);
    inp.click();
  });
}

function pickFile(accept, capture) {
  return new Promise(resolve => {
    const inp = document.createElement('input');
    inp.type = 'file';
    if (accept) inp.accept = accept;
    if (capture) inp.capture = capture;
    inp.style.display = 'none';
    inp.addEventListener('change', () => { resolve(inp.files[0] || null); inp.remove(); });
    document.body.appendChild(inp);
    inp.click();
  });
}

// Fotos verkleinern, damit Handy-Speicher und Sicherung klein bleiben
function resizeImage(file, max, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob(b => b ? resolve(b) : reject(new Error('Foto konnte nicht verarbeitet werden')), 'image/jpeg', quality);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Foto konnte nicht geladen werden')); };
    img.src = url;
  });
}

// ---------- Router ----------
function route() {
  closeAllModals();
  const h = location.hash.replace(/^#\/?/, '') || 'tiere';
  const [name, arg] = h.split('/');
  const navName = name === 'tier' || name === 'start' ? 'tiere' : ['kalbeliste', 'sammeltu', 'schlachtplan'].includes(name) ? 'termine' : name === 'behandlungen' ? 'tiere'
    : ['abrechnung', 'archivexport'].includes(name) ? 'archiv' : ['felder', 'futterexport'].includes(name) ? 'futter'
    : ['buchungen', 'import', 'sicherung', 'einstellungen'].includes(name) ? 'mehr' : name;
  $$('.nav a').forEach(a => a.classList.toggle('active', a.dataset.nav === navName));
  window.scrollTo(0, 0);
  const views = { buchungen: viewBuchungen, start: viewTiere, tiere: viewTiere, archiv: viewArchiv, tier: viewTier, mehr: viewMehr,
    import: viewImport, sicherung: viewSicherung, einstellungen: viewEinstellungen, termine: viewTermine, kalbeliste: viewKalbeliste, sammeltu: viewSammelTu,
    schlachtplan: viewSchlachtplan, behandlungen: viewBehandlungenNachtragen, abrechnung: viewAbrechnung, archivexport: viewArchivExport,
    futter: viewFutter, felder: viewFelder, futterexport: viewFutterExport };
  (views[name] || viewTiere)(arg ? decodeURIComponent(arg) : undefined);
}

function setTitle(t) { $('#title').textContent = t; }

// ---------- Start: Zuletzt erfasst + Sicherungs-Erinnerung ----------
// Letzte Buchungen (früher Startseite): die zuletzt erfassten Einträge
async function viewBuchungen() {
  setTitle('Letzte Buchungen');
  const back = '<a class="back" href="#/mehr">‹ Mehr</a>';
  const count = await db.getMeta('recentCount', 5);
  const recent = await recentEntries(count);
  main().innerHTML = `${back}
    <div class="list" id="recent">${recent.length ? recent.map(recentHtml).join('') :
      '<p class="muted">Noch keine Einträge.</p>'}</div>
    <p class="muted small">Es werden die letzten ${count} Einträge gezeigt. Anzahl unter Mehr → Einstellungen.</p>`;
  $$('#recent [data-j]').forEach(el => el.addEventListener('click', () => openRecent(recent.find(r => r.id === el.dataset.j))));
}

// Schmaler Hinweisstreifen oben auf der Startseite (Sicherung; ab Etappe 2 auch Termine)
async function fillStrip() {
  const el = $('#strip');
  if (!el) return;
  const items = [];
  // Termine stehen im eigenen Kasten darunter (fillTermBox)
  const tuN = tuDueCows().length;
  if (tuN) items.push(`<a class="strip-item strip-termin" href="#/sammeltu">🔍 TU fällig: ${tuN} ${tuN === 1 ? 'Kuh' : 'Kühe'} – eintragen ›</a>`);
  const behN = events.filter(behandlungOffen).length;
  if (behN) items.push(`<a class="strip-item strip-termin" href="#/behandlungen">🩺 ${behN} ${behN === 1 ? 'Behandlung' : 'Behandlungen'}: Tierarzt oder Eigenbehandlung? – nachtragen ›</a>`);
  if (animals.length) {
    const days = await db.getMeta('backupDays', 7);
    const last = await lastBackup();
    const age = last ? Math.floor((Date.now() - last) / 86400000) : null;
    if (age === null || age >= days) {
      items.push(`<button class="strip-item" id="backup-now">⚠ ${age === null ? 'Noch keine Sicherung' : `Letzte Sicherung vor ${age} Tagen`} – jetzt sichern ›</button>`);
    }
  }
  el.innerHTML = items.join('');
  el.hidden = !items.length;
  bindBackupNow();
}

async function backupReminderHtml() {
  if (!animals.length) return '';
  const days = await db.getMeta('backupDays', 7);
  const last = await lastBackup();
  const age = last ? Math.floor((Date.now() - last) / 86400000) : null;
  if (age !== null && age < days) return '';
  return `<div class="card warn">
    <p><b>${age === null ? 'Noch keine Datensicherung gemacht.' : `Letzte Sicherung vor ${age} Tagen.`}</b></p>
    <p>Sichere jetzt und wähle im Teilen-Menü Google Drive oder pCloud.</p>
    <button class="btn btn-primary btn-block" id="backup-now">Jetzt sichern</button></div>`;
}

function bindBackupNow() {
  const b = $('#backup-now');
  if (b) b.addEventListener('click', doBackup);
}

async function recentEntries(limit) {
  const all = (await db.getAll('journal')).sort((a, b) => b.ts - a.ts);
  const seen = new Set();
  const out = [];
  for (const j of all) {
    const key = j.refStore ? j.refStore + ':' + j.refId : j.id;
    if (seen.has(key)) continue;
    seen.add(key);
    if (j.refStore) {
      const ref = await db.get(j.refStore, j.refId);
      if (!ref) continue;
      j.ref = ref;
    }
    out.push(j);
    if (out.length >= limit) break;
  }
  return out;
}

const KIND_ICON = { tier: '🐄', notiz: '📝', foto: '📷', import: '📥', abgang: '📦', ereignis: '📅', futter: '🌾' };

function recentHtml(j) {
  const a = j.animalId ? byId[j.animalId] : null;
  let text = j.label;
  if (j.kind === 'notiz' && j.ref) text = `Notiz: ${j.ref.text.slice(0, 60)}${j.ref.text.length > 60 ? '…' : ''}`;
  if (j.kind === 'ereignis' && j.ref) text = `${eventTitle(j.ref)} · ${fmtDate(j.ref.date)}`;
  if (j.kind === 'futter' && j.ref) text = `${futterTitle(j.ref)} · ${fmtDate(j.ref.date)}`;
  return `<button class="row" data-j="${esc(j.id)}">
    <span class="row-icon">${KIND_ICON[j.kind] || '•'}</span>
    <span class="row-main"><b>${esc(a ? (a.name || shortOm(a.om)) : text)}</b>
      <small>${a ? esc(text) + ' · ' : ''}${fmtDateTime(j.ts)}</small></span>
    <span class="row-go">›</span></button>`;
}

async function openRecent(j) {
  if (!j) return;
  if (j.refStore === 'notes') return editNote(j.ref, () => route());
  if (j.refStore === 'photos') return showPhoto(j.ref, () => route());
  if (j.refStore === 'events') return editEvent(j.ref, () => route());
  if (j.refStore === 'futter') return editFutter(j.ref, () => route());
  if (j.kind === 'futter') { location.hash = '#/futter'; return; }
  if (j.animalId) { location.hash = '#/tier/' + encodeURIComponent(j.animalId); return; }
  if (j.kind === 'import') location.hash = '#/tiere';
}

// ---------- Tierliste ----------
function animalRow(a) {
  let sub = [];
  // Im Archiv: Alter beim Abgang
  const ageAt = a.status === 'archiv' && a.abgang && a.abgang.datum ? a.abgang.datum : undefined;
  if (a.role === 'kuh') {
    if (a.birth) sub.push(ageText(a.birth, ageAt));
    if (zitzenAnzahl(a) < 4) sub.push(badge(`${zitzenAnzahl(a)} Zitzen${zitzenKurz(a) ? ' · ' + zitzenKurz(a) : ''}`, 'b-warn'));
    if (a.status !== 'archiv') sub.push(cowStatusBadge(a));
  } else if (a.role === 'kalb') {
    // Mutter/Amme stehen im Datenblatt; in der Übersicht nur das Schild „Ammenkalb“
    sub.push(ageText(a.birth, ageAt));
    if (isKastriert(a)) sub.push(badge('kastriert', 'b-arch'));
  } else {
    sub.push(ageText(a.birth, ageAt));
  }
  if (a.status === 'archiv') {
    sub.push(badge(a.abgang ? `${a.abgang.art} ${fmtDate(a.abgang.datum)}` : 'Archiv', 'b-arch'));
    const kurz = abgangKurz(a);
    if (kurz) sub.push(esc(kurz));
  }
  else {
    const wz = wartezeitBis(a.id, events);
    if (wz) sub.push(badge(`⚠ Wartezeit bis ${fmtShort(wz)}`, 'b-wz'));
    if (a.schlachtDatum) sub.push(badge(`Schlachtung ${fmtShort(a.schlachtDatum)} · ${kwText(a.schlachtDatum)}`, 'b-schlacht'));
  }
  return `<a class="row" href="#/tier/${encodeURIComponent(a.id)}">
    ${a.role === 'kuh' ? '<span class="row-icon">🐄</span>' : sexIcon(a)}
    <span class="row-main"><b>${esc(a.name || '(ohne Name)')}</b> ${omHtml(a.om)}${a.role === 'kalb' && a.damType === 'amme' ? ' ' + badge('Ammenkalb', 'b-amme') : ''}
      <small>${sub.filter(Boolean).join(' · ')}</small></span>
    <span class="row-go">›</span></a>`;
}

function matches(a, text) {
  if (!text) return true;
  const t = text.toLowerCase().replace(/\s+/g, '');
  return (a.om || '').toLowerCase().includes(t) || (a.name || '').toLowerCase().replace(/\s+/g, '').includes(t);
}

// Nach Alter sortieren: 'alt' = älteste zuerst, 'jung' = jüngste zuerst. Ohne Geburtsdatum ans Ende.
function sortByAge(list, order) {
  return list.slice().sort((a, b) => {
    if (!a.birth || !b.birth) return (a.birth ? -1 : 0) + (b.birth ? 1 : 0);
    return order === 'jung' ? b.birth.localeCompare(a.birth) : a.birth.localeCompare(b.birth);
  });
}

// Sortierung der Tierübersicht. Tiere ohne den jeweiligen Wert stehen hinten (nach Alter, älteste zuerst).
const TIER_SORT = { alt: 'Älteste zuerst', jung: 'Jüngste zuerst', name: 'Name (A–Z)', kalbung: 'Nächste Kalbung', schlacht: 'Schlachtdatum',
  termin: 'Nächster Termin', belegt: 'Am längsten belegt', belegtKurz: 'Am kürzesten belegt' };
function sortTiere(list, mode) {
  if (mode === 'alt' || mode === 'jung') return sortByAge(list, mode);
  if (mode === 'name') return sortAnimals(list);
  let key;
  if (mode === 'kalbung') key = a => (a.role === 'kuh' ? stateOf(a).expectedCalving : null);
  else if (mode === 'schlacht') key = a => a.schlachtDatum || null;
  else if (mode === 'belegt' || mode === 'belegtKurz') key = a => { const st = a.role === 'kuh' ? stateOf(a) : null; return st && st.status !== 'offen' && st.lastBel ? st.lastBel.date : null; };
  else if (mode === 'termin') {
    const next = {};
    const today = todayIso();
    allTermine().filter(t => t.animalId && !doneTermine[t.key] && (t.date >= today || t.open || (t.until && t.until >= today)))
      .forEach(t => { const d = t.date < today ? today : t.date; if (!next[t.animalId] || d < next[t.animalId]) next[t.animalId] = d; });
    key = a => next[a.id] || null;
  } else return sortByAge(list, 'alt');
  const k = new Map(list.map(a => [a.id, key(a) || null]));
  const rest = sortByAge(list.filter(a => !k.get(a.id)), 'alt');
  const dir = mode === 'belegtKurz' ? -1 : 1; // kürzeste Belegung = jüngstes Belegungsdatum zuerst
  return list.filter(a => k.get(a.id)).sort((a, b) => dir * k.get(a.id).localeCompare(k.get(b.id))).concat(rest);
}

// Großer Termine-Knopf auf der Startseite: nur die Anzahl (heute, ggf. überfällig), Tipp öffnet die Termine
function fillTermBox() {
  const el = $('#termbox');
  if (!el) return;
  if (!animals.length) { el.hidden = true; return; }
  const { overdue, list } = termineInRange(allTermine(), doneTermine, 'heute');
  const n = list.length;
  el.hidden = false;
  el.innerHTML = `<span class="tb-title">📅 Termine</span>
    <span class="tb-sum">${n ? `${n} ${n === 1 ? 'Termin' : 'Termine'} heute` : 'heute keine Termine'}${overdue.length ? ` · <span class="tb-over">${overdue.length} überfällig</span>` : ''}</span>
    <span class="tb-go">›</span>`;
}

function orderButton(cur, labels) {
  return `<button class="btn btn-sort" id="order">⇅ ${cur === labels[0][0] ? labels[0][1] : labels[1][1]}</button>`;
}

function viewTiere(roleArg) {
  if (roleArg === 'kuh' || roleArg === 'kalb' || roleArg === 'alle') {
    listFilter.role = roleArg;
    history.replaceState(null, '', '#/tiere');
  }
  setTitle('Tiere');
  const act = active();
  const cnt = { kuh: act.filter(a => a.role === 'kuh').length, kalb: act.filter(a => a.role === 'kalb').length, alle: act.length };
  main().innerHTML = `
    <div class="strip" id="strip" hidden></div>
    <a class="termbox" id="termbox" href="#/termine" hidden></a>
    ${animals.length === 0 ? `<div class="card empty">
      <p><b>Noch keine Tiere erfasst.</b></p>
      <p>Am schnellsten geht es mit der AMA-Tierliste.</p>
      <a class="btn btn-primary btn-block" href="#/import">Listen importieren (AMA / RDV)</a></div>` : ''}
    <div class="chips">
      ${['kuh', 'kalb', 'alle'].map(r => `<button class="chip ${listFilter.role === r ? 'on' : ''}" data-role="${r}">${r === 'alle' ? 'Alle' : r === 'kuh' ? 'Kühe' : 'Kälber'} <b>${cnt[r]}</b></button>`).join('')}
    </div>
    <div class="toolbar">
      <input type="search" id="q" placeholder="Suchen: Name oder Nummer" value="${esc(listFilter.text)}">
    </div>
    <div class="sortbar"><label class="sortsel">⇅ Sortieren<select id="order">${Object.entries(TIER_SORT).map(([k, l]) => `<option value="${k}" ${listFilter.order === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
    <div class="list" id="tlist"></div>
    <button class="fab" id="add" aria-label="Tier hinzufügen">＋</button>`;
  const draw = () => {
    let list = active().filter(a => matches(a, listFilter.text));
    if (listFilter.role !== 'alle') list = list.filter(a => a.role === listFilter.role);
    const groups = listFilter.role === 'alle'
      ? [['Kühe', list.filter(a => a.role === 'kuh')], ['Kälber', list.filter(a => a.role === 'kalb')], ['Weitere', list.filter(a => a.role !== 'kuh' && a.role !== 'kalb')]]
      : [['', list]];
    $('#tlist').innerHTML = list.length ? groups.filter(g => g[1].length).map(([t, l]) =>
      (t ? `<h3>${t} (${l.length})</h3>` : '') + sortTiere(l, listFilter.order).map(animalRow).join('')).join('')
      : `<p class="muted">${animals.length ? 'Kein Tier gefunden.' : 'Noch keine Tiere. Unter Mehr → Listen importieren einlesen.'}</p>`;
  };
  draw();
  $('#q').addEventListener('input', e => { listFilter.text = e.target.value; draw(); });
  $$('.chip').forEach(c => c.addEventListener('click', () => { listFilter.role = c.dataset.role; viewTiere(); }));
  $('#order').addEventListener('change', e => { listFilter.order = e.target.value; draw(); });
  $('#add').addEventListener('click', () => editAnimal(null));
  fillTermBox();
  fillStrip();
}

function viewArchiv() {
  setTitle('Archiv');
  const f = archFilter;
  const arch = animals.filter(a => a.status === 'archiv');
  // Kühe, die im Archiv Kälber haben (aktive und abgegangene Kühe)
  const cowIds = new Set();
  arch.filter(a => a.role === 'kalb').forEach(k => {
    if (k.damId && byId[k.damId]) cowIds.add(k.damId);
    else { const m = animals.find(x => x.om === k.motherOm); if (m) cowIds.add(m.id); }
  });
  const cows = sortAnimals([...cowIds].map(id => byId[id]));
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
  const filterOn = f.von || f.bis || f.kuh;
  main().innerHTML = `
    <div class="toolbar"><input type="search" id="q" placeholder="Im Archiv suchen: Name oder Nummer" value="${esc(f.text)}"></div>
    <details class="card filter" ${filterOn ? 'open' : ''}><summary>Filter${filterOn ? ' (aktiv)' : ''}</summary>
      <div class="form">
        <div class="two">
          <label>Abgang von<input type="date" id="von" value="${esc(f.von)}"></label>
          <label>bis<input type="date" id="bis" value="${esc(f.bis)}"></label>
        </div>
        <label>Nur Kälber dieser Kuh<select id="kuh">${opt('', '– alle Tiere –', f.kuh)}${cows.map(c => opt(c.id, animalLabel(c), f.kuh)).join('')}</select></label>
        ${filterOn ? '<button class="btn" id="reset">Filter zurücksetzen</button>' : ''}
      </div>
    </details>
    <div class="btn-row"><a class="btn" href="#/abrechnung">📄 Abrechnung einlesen</a><a class="btn" href="#/archivexport">🗜 Archiv exportieren</a></div>
    <div class="sortbar">${orderButton(f.order, [['neu', 'Neueste Abgänge zuerst'], ['alt', 'Älteste Abgänge zuerst']])}</div>
    <div id="asum"></div>
    <div class="list" id="alist"></div>
    <p class="muted small">Hier stehen geschlachtete, verkaufte und verendete Tiere mit allen Notizen und Fotos.</p>`;
  const draw = () => {
    let list = arch.filter(a => matches(a, f.text));
    const ad = a => (a.abgang && a.abgang.datum) || '';
    if (f.von) list = list.filter(a => ad(a) && ad(a) >= f.von);
    if (f.bis) list = list.filter(a => ad(a) && ad(a) <= f.bis);
    if (f.kuh) {
      const cow = byId[f.kuh];
      list = list.filter(a => a.role === 'kalb' && (a.damId === f.kuh || (cow && a.motherOm === cow.om)));
    }
    list.sort((a, b) => f.order === 'alt' ? ad(a).localeCompare(ad(b)) : ad(b).localeCompare(ad(a)));
    $('#asum').innerHTML = archivKennzahlenHtml(list);
    $('#alist').innerHTML = list.length ? `<p class="muted small">${list.length} ${list.length === 1 ? 'Tier' : 'Tiere'}</p>` + list.map(animalRow).join('')
      : `<p class="muted">${arch.length ? 'Kein Tier passt zu Suche oder Filter.' : 'Das Archiv ist leer.'}</p>`;
  };
  draw();
  $('#q').addEventListener('input', e => { f.text = e.target.value; draw(); });
  ['von', 'bis', 'kuh'].forEach(id => $('#' + id).addEventListener('change', e => { f[id] = e.target.value; viewArchiv(); }));
  if ($('#reset')) $('#reset').addEventListener('click', () => { f.von = ''; f.bis = ''; f.kuh = ''; viewArchiv(); });
  $('#order').addEventListener('click', () => { f.order = f.order === 'alt' ? 'neu' : 'alt'; viewArchiv(); });
}

// ---------- Karteikarte ----------
async function viewTier(id) {
  const a = byId[id];
  if (!a) { main().innerHTML = '<p class="muted">Tier nicht gefunden.</p>'; return; }
  setTitle(a.name || shortOm(a.om));
  const notes = (await db.byIndex('notes', 'animalId', id)).sort((x, y) => ((y.date || '') + (y.created || '')).localeCompare((x.date || '') + (x.created || '')));
  const photos = (await db.byIndex('photos', 'animalId', id)).sort((x, y) => (y.date || '').localeCompare(x.date || ''));
  const facts = [
    ['Ohrmarke', `<span class="om-full">${esc(a.om)}</span>`],
    ['Rolle', esc(ROLLEN[a.role] || a.role)],
    ['Geschlecht', a.role === 'kuh' ? '' : `${a.sex ? sexIcon(a) : ''} ${esc(sexText(a.sex))}`],
    ['Geburt', a.birth ? `${fmtDate(a.birth)} <span class="muted">(${ageText(a.birth)})</span>` : ''],
    ['Rasse', esc(a.breed)],
    ...(a.role === 'kalb' && a.damType === 'amme' ? [['Zugangsdatum', fmtDate(a.ammeZukaufDatum || a.zugang) || '<span class="muted">noch nicht erfasst</span>']] : []),
    ['Herkunft', a.origin === 'nachzucht' ? 'am Betrieb geboren' : a.origin === 'zukauf' ? `zugekauft${a.zugang ? ' am ' + fmtDate(a.zugang) : ''}` : ''],
    ['Vater', esc(a.vater)],
    ...(a.role === 'kalb' ? damFact(a) : [['Mutter laut AMA', esc(shortOm(a.motherOm))]]),
    ...(a.role === 'kuh' ? currentCalfFact(a) : []),
    ...(a.role === 'kuh' ? calvingFacts(a) : []),
    ['Info (AMA)', esc(a.info)]
  ].filter(f => f[1]);

  let family = '';
  if (a.role === 'kuh') {
    const kids = calvesOf(a, true);
    family = `<div class="card"><h3>Kälber</h3>${kids.length ? kids.map(k =>
      `<a class="row" href="#/tier/${encodeURIComponent(k.id)}">${sexIcon(k)}
        <span class="row-main"><b>${esc(k.name || shortOm(k.om))}</b> ${k.damType === 'amme' ? badge('Ammenkalb', 'b-amme') : ''}
        ${k.status === 'archiv' ? badge('Archiv', 'b-arch') : ''}<small>geb. ${fmtDate(k.birth)}</small></span><span class="row-go">›</span></a>`).join('')
      : '<p class="muted">Kein Kalb zugeordnet.</p>'}</div>`;
  } else if (a.role === 'kalb') {
    const m = a.damId ? byId[a.damId] : null;
    family = `<div class="card"><h3>Mutter</h3>
      ${m ? `<a class="row" href="#/tier/${encodeURIComponent(m.id)}"><span class="row-icon">🐄</span>
        <span class="row-main"><b>${esc(m.name || shortOm(m.om))}</b> ${omHtml(m.om)}</span><span class="row-go">›</span></a>` : '<p class="muted">Noch keine Mutter zugeordnet.</p>'}
      <p>${a.damType === 'amme' ? badge('Ammenkalb', 'b-amme') : m ? badge('leiblich', 'b-ok') : ''}</p>
      ${a.damType === 'amme' ? `<dl class="facts">
        <dt>Herkunft</dt><dd>${esc(a.ammeHerkunft) || '<span class="muted">–</span>'}</dd>
        <dt>Zukaufdatum</dt><dd>${fmtDate(a.ammeZukaufDatum || a.zugang) || '<span class="muted">–</span>'}</dd>
        <dt>Zukaufpreis</dt><dd>${a.ammePreis ? esc(a.ammePreis) + ' €' : '<span class="muted">–</span>'}</dd></dl>` : ''}
      <button class="btn btn-block" id="edit-dam">Mutter / Amme ändern</button></div>`;
  }

  const zl = zitzenLage(a);
  const zOffen = !a.zitzenLage && a.zitzen !== undefined && a.zitzen !== null && a.zitzen !== '' && Number(a.zitzen) < 4;
  const zitzen = a.role === 'kuh' ? `<div class="card ${zitzenAnzahl(a) < 4 ? 'warn' : ''}">
    <h3>Intakte Zitzen: ${zitzenAnzahl(a)} von 4</h3>
    <div class="udder" id="zitzen">${ZITZEN.map(z => `<button class="${zl[z] ? '' : 'lost'}" data-z="${z}">${z} ${zl[z] ? '✓' : '✕'}</button>`).join('')}</div>
    ${zOffen ? `<p class="warn-text small">Bisher ${esc(a.zitzen)} Zitzen erfasst, die Lage fehlt noch: bitte die kaputte${Number(a.zitzen) < 3 ? 'n' : ''} antippen.</p>` : ''}
    <p class="muted small">Antippen und bestätigen: grün ✓ intakt, rot ✕ kaputt. Links/rechts aus Sicht der Kuh. ${a.zitzenDatum ? 'Zuletzt geändert am ' + fmtDate(a.zitzenDatum) + '.' : ''}</p></div>` : '';

  main().innerHTML = `
    <a class="back" href="#/${a.status === 'archiv' ? 'archiv' : 'tiere'}">‹ ${a.status === 'archiv' ? 'Archiv' : 'Tiere'}</a>
    <div class="card head">
      <div class="head-title">${a.role === 'kuh' ? '' : (a.sex ? sexIcon(a) : '')}<span class="big">${esc(a.name || '(ohne Name)')}</span> ${omHtml(a.om)}</div>
      ${a.status === 'archiv' ? `<p>${badge('Archiv', 'b-arch')} ${a.abgang ? esc(a.abgang.art) + ' am ' + fmtDate(a.abgang.datum) : ''}</p>
        ${a.abgang && a.abgang.notiz ? `<p class="pre">${esc(a.abgang.notiz)}</p>` : ''}` : ''}
      <dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
      ${a.notiz ? `<p class="pre note-box">${esc(a.notiz)}</p>` : ''}
      <button class="btn btn-block" id="edit">${isLocked(a) ? 'Name, Vater, Notiz ändern' : 'Stammdaten ändern'}</button>
    </div>
    ${a.status === 'archiv' ? abgangCardHtml(a) : reproHtml(a)}
    ${zitzen}
    ${family}
    ${eventsCardHtml(a)}
    <div class="card"><h3>Notizen</h3>
      <button class="btn btn-primary btn-block" id="add-note">＋ Notiz</button>
      <div class="list">${notes.map(n => `<button class="row" data-note="${esc(n.id)}"><span class="row-main">
        <small>${fmtDate(n.date)}</small><span class="pre">${esc(n.text)}</span></span></button>`).join('') || '<p class="muted">Noch keine Notizen.</p>'}</div>
    </div>
    <div class="card"><h3>Fotos</h3>
      <div class="btn-row"><button class="btn btn-primary" id="photo-cam">📷 Kamera</button><button class="btn" id="photo-gal">🖼 Galerie</button></div>
      <div class="photos">${photos.map(p => `<button class="thumb" data-photo="${esc(p.id)}"><img alt="" data-blob="${esc(p.id)}"><small>${fmtDate(p.date)}</small></button>`).join('')}</div>
      ${photos.length ? '' : '<p class="muted">Noch keine Fotos.</p>'}
    </div>
    <div class="card">
      ${a.status === 'archiv' ? '<button class="btn btn-block" id="unarchive">Zurück in den Bestand</button>'
        : '<button class="btn btn-block" id="abgang">Abgang eintragen (ins Archiv)</button>'}
      <details class="more"><summary>… Weitere Aktionen</summary>
        <button class="btn btn-block btn-danger-outline" id="delete">Tier ganz löschen (nur bei Fehleingabe)</button>
      </details>
      <p class="muted small">Erfasst am ${fmtDateTime(a.created || Date.now())}, zuletzt geändert am ${fmtDateTime(a.updated || Date.now())}.</p>
    </div>`;

  // Fotos anzeigen
  photos.forEach(p => {
    const img = $(`img[data-blob="${CSS.escape(p.id)}"]`);
    if (img && (p.thumb || p.blob)) {
      const url = URL.createObjectURL(p.thumb || p.blob);
      img.src = url;
      img.onload = () => URL.revokeObjectURL(url);
    }
  });

  $('#edit').addEventListener('click', () => editAnimal(a));
  if ($('#edit-dam')) $('#edit-dam').addEventListener('click', () => editDam(a));
  $$('#zitzen button').forEach(b => b.addEventListener('click', async () => {
    const lage = { ...zitzenLage(a) };
    const z = b.dataset.z;
    const frage = lage[z] ? `Zitze ${z} als kaputt markieren?` : `Zitze ${z} wieder als intakt markieren?`;
    if (!(await confirmDlg(frage, 'Ja', lage[z], 'Nein'))) return;
    lage[z] = !lage[z];
    a.zitzenLage = lage;
    a.zitzen = ZITZEN.filter(z => lage[z]).length;
    a.zitzenDatum = todayIso();
    await saveAnimal(a, `Zitzen: ${a.zitzen}${zitzenKurz(a) ? ' · ' + zitzenKurz(a) : ''}`);
    toast('Zitzen gespeichert');
    viewTier(id);
  }));
  $('#add-note').addEventListener('click', () => editNote({ animalId: id }, () => viewTier(id)));
  $$('[data-note]').forEach(b => b.addEventListener('click', () => editNote(notes.find(n => n.id === b.dataset.note), () => viewTier(id))));
  $('#photo-cam').addEventListener('click', () => addPhoto(a, 'environment'));
  $('#photo-gal').addEventListener('click', () => addPhoto(a, null));
  $$('[data-photo]').forEach(b => b.addEventListener('click', () => showPhoto(photos.find(p => p.id === b.dataset.photo), () => viewTier(id))));
  if ($('#abgang')) $('#abgang').addEventListener('click', () => editAbgang(a));
  if ($('#unarchive')) $('#unarchive').addEventListener('click', async () => {
    if (!await confirmDlg(`${a.name || a.om} zurück in den Bestand holen?`)) return;
    a.status = 'aktiv';
    delete a.abgang;
    await saveAnimal(a, 'Zurück in den Bestand');
    viewTier(id);
  });
  $('#delete').addEventListener('click', () => deleteAnimal(a));
  bindRepro(a);
  bindAbgangCard(a);
}

// Kuh: geborene Kälber gesamt (vor dem Zugang + bei mir), Zwillingsgeburten
function calvingStats(cow) {
  const own = animals.filter(k => k.role === 'kalb' && k.damType !== 'amme' &&
    (k.damId === cow.id || (k.motherOm && k.motherOm === cow.om)));
  const byDate = {};
  own.forEach(k => { if (k.birth) byDate[k.birth] = (byDate[k.birth] || 0) + 1; });
  const twinsHere = Object.values(byDate).filter(n => n >= 2).length;
  const before = Number(cow.kaelberVorZugang) || 0;      // auf einem anderen Betrieb geboren
  const earlier = Number(cow.kaelberStallFrueher) || 0;  // in meinem Stall, aber vor Beginn der App
  const here = own.length + earlier;
  return { here, before, total: here + before, twins: twinsHere > 0 || !!cow.zwillingVorZugang };
}

function currentCalfFact(cow) {
  // alle Kälber, die derzeit bei der Kuh sind (leiblich und Amme)
  const kids = calvesOf(cow);
  return [[kids.length > 1 ? 'Kälber' : 'Kalb', kids.length ? kids.map(k => `${esc(k.name || '')} <span class="om"><b>${esc(shortOm(k.om))}</b></span>${k.damType === 'amme' ? ' ' + badge('Ammenkalb', 'b-amme') : ''}`).join('<br>') : (cow.status === 'archiv' ? '<span class="muted">kein Kalb</span>' : badge('trocken', 'b-trocken') + ' <span class="muted">kein Kalb mehr bei der Kuh</span>')]];
}

function calvingFacts(cow) {
  const st = calvingStats(cow);
  const out = [['Kälber geboren', `<b>${st.total}</b>${st.before ? ` <span class="muted">(davon ${st.here} in meinem Stall)</span>` : ' <span class="muted">(alle in meinem Stall)</span>'}`]];
  if (st.twins) out.push(['Zwillinge', badge('Zwillingsgeburt', 'b-twin')]);
  return out;
}

// Kälber: Name und Kurznummer der leiblichen Mutter bzw. der Amme
function damFact(a) {
  const m = a.damId ? byId[a.damId] : null;
  const label = a.damType === 'amme' ? 'Amme' : 'Mutter';
  if (m) return [[label, `${esc(m.name || '')} <span class="om"><b>${esc(shortOm(m.om))}</b></span>`]];
  if (a.motherOm) return [['Mutter', `<span class="om"><b>${esc(shortOm(a.motherOm))}</b></span> <span class="muted">(nicht im Bestand)</span>`]];
  return [];
}

// Stammdaten aus der AMA (Ohrmarke, Rolle, Geschlecht, Geburt, Rasse, Herkunft, Zugang) sind fest.
// Von Hand angelegte Tiere bleiben änderbar, bis sie beim AMA-Abgleich gefunden werden.
function isLocked(a) {
  return !!a && a.source === 'ama';
}

function animalFormHtml(a, isNew) {
  const cows = cowsActive().filter(c => c.id !== a.id);
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
  const locked = !isNew && isLocked(a);
  // Feste Werte erscheinen als ausgegraute Eingabefelder (nicht änderbar)
  const dis = locked ? 'disabled' : '';
  const fixed = `
      <label>Ohrmarke *<input name="om" required ${dis} value="${esc(a.om)}" placeholder="AT123456789" autocapitalize="characters"></label>
      <label>Rolle<select name="role" ${dis}>${Object.entries(ROLLEN).map(([k, l]) => opt(k, l, a.role)).join('')}</select></label>
      <label id="sex-field">Geschlecht<select name="sex" ${dis}>${opt('W', 'weiblich', a.sex)}${opt('M', 'männlich', a.sex)}</select></label>
      <label>Geburtsdatum<input type="date" name="birth" ${dis} value="${esc(a.birth)}"></label>
      <label>Rasse<input name="breed" ${dis} value="${esc(a.breed)}" placeholder="z. B. FL oder WB x PI"></label>
      <label>Herkunft<select name="origin" ${dis}>${opt('', '–', a.origin)}${opt('nachzucht', 'am Betrieb geboren', a.origin)}${opt('zukauf', 'zugekauft', a.origin)}</select></label>
      ${locked && a.origin !== 'zukauf' ? '' : `<label>Zugangsdatum (bei Zukauf)<input type="date" name="zugang" ${dis} value="${esc(a.zugang)}"></label>`}`;
  const vater = `<label>Vater<input name="vater" ${a.vaterAma ? 'disabled' : ''} value="${esc(a.vater)}" placeholder="optional, z. B. Stier aus der Besamung"></label>`;
  return `<h2>${isNew ? 'Neues Tier' : 'Stammdaten'}</h2>
    <form id="af" class="form">
      <label>Name<input name="name" value="${esc(a.name)}"></label>
      ${fixed}
      ${vater}
      ${isNew ? `<label>Mutter (nur bei Kälbern)<select name="damId">${opt('', '– keine –', '')}${cows.map(c => opt(c.id, animalLabel(c), '')).join('')}</select></label>
      <label>Kennzeichen<select name="damType">${opt('leiblich', 'leiblich', 'leiblich')}${opt('amme', 'Ammenkalb', '')}</select></label>` : ''}
      ${a.role === 'kuh' || isNew ? `<div id="cow-fields">
        <p class="muted small">Frühere Kalbungen, die nicht als Kalb in der App stehen:</p>
        <label>Kälber auf dem früheren Betrieb (vor dem Zugang)<input type="number" name="kaelberVorZugang" min="0" max="30" inputmode="numeric" value="${esc(a.kaelberVorZugang || '')}" placeholder="0"></label>
        <label>Kälber in meinem Stall, aber nicht in der App<input type="number" name="kaelberStallFrueher" min="0" max="30" inputmode="numeric" value="${esc(a.kaelberStallFrueher || '')}" placeholder="0"></label>
        <label class="check-line"><input type="checkbox" name="zwillingVorZugang" ${a.zwillingVorZugang ? 'checked' : ''}> Hatte schon eine Zwillingsgeburt (nicht in der App)</label>
      </div>` : ''}
      <label>Notiz zum Tier<textarea name="notiz" rows="3">${esc(a.notiz)}</textarea></label>
      <div class="btn-row"><button type="button" class="btn" data-close="">Abbrechen</button><button class="btn btn-primary">Speichern</button></div>
    </form>`;
}

function editAnimal(a) {
  const isNew = !a;
  const draft = a ? { ...a } : { role: 'kuh', sex: 'W', status: 'aktiv' };
  const locked = !isNew && isLocked(draft);
  modal(animalFormHtml(draft, isNew), (wrap, close) => {
    const roleSel = $('select[name="role"]', wrap);
    if (roleSel) {
      const syncSex = () => {
        const isCow = roleSel.value === 'kuh';
        $('#sex-field', wrap).style.display = isCow ? 'none' : '';
        if ($('#cow-fields', wrap)) $('#cow-fields', wrap).style.display = isCow ? '' : 'none';
        if (isCow) $('select[name="sex"]', wrap).value = 'W';
      };
      roleSel.addEventListener('change', syncSex);
      syncSex();
    }
    $('#af', wrap).addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(e.target);
      const obj = { ...draft, name: f.get('name').trim(), notiz: f.get('notiz').trim() };
      if (f.has('vater')) obj.vater = f.get('vater').trim();
      if (f.has('kaelberVorZugang')) {
        obj.kaelberVorZugang = Math.max(0, Number(f.get('kaelberVorZugang')) || 0);
        obj.kaelberStallFrueher = Math.max(0, Number(f.get('kaelberStallFrueher')) || 0);
        obj.zwillingVorZugang = f.get('zwillingVorZugang') === 'on';
      }
      if (!locked) {
        const om = normOm(f.get('om'));
        if (!om) return;
        const dup = animals.find(x => x.om === om && x.id !== draft.id);
        if (dup) { toast(`Ohrmarke ${om} gibt es schon (${dup.name || shortOm(dup.om)}).`); return; }
        Object.assign(obj, { om, role: f.get('role'), sex: f.get('sex'), birth: f.get('birth'),
          breed: f.get('breed').trim(), origin: f.get('origin'), zugang: f.get('zugang') });
      }
      if (isNew) {
        obj.id = db.newId();
        obj.source = 'hand';
        if (f.get('damId')) { obj.damId = f.get('damId'); obj.damType = f.get('damType'); obj.motherOm = obj.damType === 'leiblich' ? byId[obj.damId].om : ''; }
      }
      await saveAnimal(obj, isNew ? 'Tier angelegt' : 'Stammdaten geändert');
      close();
      toast('Gespeichert');
      if (isNew) location.hash = '#/tier/' + encodeURIComponent(obj.id); else route();
    });
  });
}

function editDam(a) {
  const cows = cowsActive();
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
  modal(`<h2>Mutter / Amme</h2><form id="df" class="form">
    <label>Kuh<select name="damId">${opt('', '– keine –', a.damId)}${cows.map(c => opt(c.id, animalLabel(c), a.damId)).join('')}</select></label>
    <label>Kennzeichen<select name="damType" id="dt">${opt('leiblich', 'leiblich', a.damType)}${opt('amme', 'Ammenkalb (zugekauft)', a.damType)}</select></label>
    <div id="amme-fields">
      <label>Herkunft (Betrieb, Händler)<input name="ammeHerkunft" value="${esc(a.ammeHerkunft)}"></label>
      <label>Zukaufdatum<input type="date" name="ammeZukaufDatum" value="${esc(a.ammeZukaufDatum || a.zugang)}"></label>
      <label>Zukaufpreis (€)<input name="ammePreis" inputmode="decimal" value="${esc(a.ammePreis)}"></label>
    </div>
    <div class="btn-row"><button type="button" class="btn" data-close="">Abbrechen</button><button class="btn btn-primary">Speichern</button></div>
  </form>`, (wrap, close) => {
    const sync = () => { $('#amme-fields', wrap).style.display = $('#dt', wrap).value === 'amme' ? '' : 'none'; };
    $('#dt', wrap).addEventListener('change', sync);
    sync();
    $('#df', wrap).addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(e.target);
      a.damId = f.get('damId') || '';
      a.damType = f.get('damType');
      if (a.damType === 'amme') {
        a.ammeHerkunft = f.get('ammeHerkunft').trim();
        a.ammeZukaufDatum = f.get('ammeZukaufDatum');
        a.ammePreis = f.get('ammePreis').trim().replace(',', '.');
      }
      await saveAnimal(a, a.damType === 'amme' ? 'Amme zugeordnet' : 'Mutter zugeordnet');
      close();
      route();
    });
  });
}

// Abgang: Schlachtung (mit Abrechnungsdaten), Verkauf zur Weitermast (Händler, Gewicht, Preis Pflicht), Verendung, Sonstiges.
// Auch zum Ändern der Abgangsdaten eines Tieres im Archiv.
function editAbgang(a) {
  const ab = a.abgang || {};
  const sl = ab.schlacht || {};
  const vk = ab.verkauf || {};
  const isEdit = a.status === 'archiv';
  const datum = ab.datum || (a.schlachtDatum && a.schlachtDatum <= todayIso() ? a.schlachtDatum : todayIso());
  const art0 = ab.art || (a.role === 'kalb' && a.damType === 'amme' && !a.schlachtDatum ? 'Schlachtung' : 'Schlachtung');
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
  const nv = v => (v === null || v === undefined || v === '') ? '' : String(v).replace('.', ',');
  const pending = []; // neue Belege: { kind, name, type, blob }
  modal(`<h2>${isEdit ? 'Abgangsdaten' : 'Abgang'}: ${esc(a.name || shortOm(a.om))}</h2><form id="gf" class="form">
    <label>Datum<input type="date" name="datum" value="${esc(datum)}" required></label>
    <label>Art<select name="art" id="g-art">${ABGANG_ARTEN.map(x => opt(x, x, art0)).join('')}</select></label>
    <fieldset id="g-schlacht" class="calf-new"><legend>Schlachtdaten (aus der Abrechnung)</legend>
      <button type="button" class="btn btn-block" id="g-pdf">📄 Abrechnung (PDF) einlesen</button>
      <label>Kategorie<input name="kategorie" value="${esc(sl.kategorie)}" placeholder="z. B. Tir. Jahrling GTF O"></label>
      <div class="two"><label>Warmgewicht (kg)<input name="warmG" inputmode="decimal" value="${nv(sl.warmG)}"></label>
        <label>Kaltgewicht (kg)<input name="kaltG" inputmode="decimal" value="${nv(sl.kaltG)}"></label></div>
      <div class="two"><label>Handelsklasse<select name="hk">${['', 'E', 'U', 'R', 'O', 'P'].map(x => opt(x, x || '–', sl.hk)).join('')}</select></label>
        <label>Fettklasse<select name="fk">${['', '1', '2', '3', '4', '5'].map(x => opt(x, x || '–', sl.fk)).join('')}</select></label></div>
      <div class="two"><label>Preis netto (€/kg)<input name="preisKg" inputmode="decimal" value="${nv(sl.preisKg)}"></label>
        <label>Wert netto (€)<input name="wert" inputmode="decimal" value="${nv(sl.wert)}"></label></div>
      <div class="two"><label>Preis brutto (€/kg)<input name="bruttoKg" inputmode="decimal" value="${nv(sl.bruttoKg)}"></label>
        <label>Wert brutto (€)<input name="bruttoWert" inputmode="decimal" value="${nv(sl.bruttoWert)}"></label></div>
      <label>Gutschrift-Nr.<input name="nummer" value="${esc(sl.nummer)}"></label>
      <p class="muted small" id="g-pdf-info"></p>
    </fieldset>
    <fieldset id="g-verkauf" class="calf-new"><legend>Verkauf zur Weitermast</legend>
      <label>Händler *<input name="haendler" value="${esc(vk.haendler)}"></label>
      <div class="two"><label>Gewicht (kg) *<input name="vGewicht" inputmode="decimal" value="${nv(vk.gewicht)}"></label>
        <label>Gesamtpreis (€) *<input name="vPreis" inputmode="decimal" value="${nv(vk.preis)}"></label></div>
    </fieldset>
    <div id="g-beleg"><p class="muted small">Beleg (optional):</p>
      <div class="btn-row"><button type="button" class="btn" id="g-foto">📷 Foto</button><button type="button" class="btn" id="g-datei">📄 PDF / Datei</button></div>
      <p class="small" id="g-beleg-list"></p></div>
    <label>Notiz<textarea name="notiz" rows="3">${esc(ab.notiz)}</textarea></label>
    <p class="muted small">${isEdit ? '' : 'Das Tier wandert mit allen Notizen und Fotos ins Archiv.'}</p>
    <div class="btn-row"><button type="button" class="btn" data-close="">Abbrechen</button><button class="btn btn-primary">${isEdit ? 'Speichern' : 'Ins Archiv'}</button></div>
  </form>`, (wrap, close) => {
    const form = $('#gf', wrap);
    const sync = () => {
      const art = $('#g-art', wrap).value;
      $('#g-schlacht', wrap).style.display = art === 'Schlachtung' ? '' : 'none';
      $('#g-verkauf', wrap).style.display = art === 'Verkauf zur Weitermast' ? '' : 'none';
    };
    $('#g-art', wrap).addEventListener('change', sync);
    sync();
    const showPending = () => { $('#g-beleg-list', wrap).textContent = pending.length ? 'Neu angehängt: ' + pending.map(x => x.name).join(', ') : ''; };
    $('#g-foto', wrap).addEventListener('click', async () => {
      const f = await pickFile('image/*', 'environment');
      if (!f) return;
      const blob = await resizeImage(f, 2000, 0.85);
      pending.push({ kind: 'beleg', name: `Beleg-${todayIso()}.jpg`, type: 'image/jpeg', blob });
      showPending();
    });
    $('#g-datei', wrap).addEventListener('click', async () => {
      const f = await pickFile('application/pdf,image/*');
      if (!f) return;
      pending.push({ kind: 'beleg', name: f.name, type: f.type || 'application/octet-stream', blob: f });
      showPending();
    });
    $('#g-pdf', wrap).addEventListener('click', async () => {
      const f = await pickFile('application/pdf,.pdf');
      if (!f) return;
      try {
        toast('Abrechnung wird gelesen …');
        const res = await readAbrechnung(f);
        const t = res.tiere.find(x => x.om === a.om) || (res.tiere.length === 1 ? res.tiere[0] : null);
        if (!t) { toast('Diese Ohrmarke steht nicht in der Abrechnung.'); return; }
        const set = (n, v) => { const el = form.elements[n]; if (el && v !== null && v !== undefined && v !== '') el.value = typeof v === 'number' ? String(v).replace('.', ',') : v; };
        set('kategorie', t.kategorie); set('warmG', t.warmG); set('kaltG', t.kaltG); set('hk', t.hk); set('fk', t.fk);
        set('preisKg', t.preisKg); set('wert', t.wert); set('bruttoKg', t.bruttoKg); set('bruttoWert', t.bruttoWert); set('nummer', res.nummer);
        if (res.lieferDatum) form.elements.datum.value = res.lieferDatum;
        form._abr = { res, t };
        pending.push({ kind: 'abrechnung', name: f.name || `Abrechnung-${res.nummer}.pdf`, type: 'application/pdf', blob: f });
        showPending();
        $('#g-pdf-info', wrap).textContent = `Aus Gutschrift ${res.nummer} vom ${fmtDate(res.gutschriftDatum)} übernommen${t.om !== a.om ? ` (Achtung: Ohrmarke in der Abrechnung ${t.om})` : ''}.`;
      } catch (e) {
        toast('Die PDF konnte nicht gelesen werden. Bitte die Werte von Hand eintragen.');
      }
    });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(form);
      const art = f.get('art');
      const n = k => { const v = String(f.get(k) || '').trim().replace(/\s/g, '').replace(',', '.'); return v === '' ? null : Number(v); };
      const next = { datum: f.get('datum'), art, notiz: String(f.get('notiz') || '').trim() };
      if (ab.quelle) next.quelle = ab.quelle;
      if (art === 'Schlachtung') {
        next.schlacht = { ...(ab.schlacht || {}), kategorie: String(f.get('kategorie') || '').trim(), warmG: n('warmG'), kaltG: n('kaltG'),
          hk: f.get('hk'), fk: f.get('fk'), preisKg: n('preisKg'), wert: n('wert'), bruttoKg: n('bruttoKg'), bruttoWert: n('bruttoWert'),
          nummer: String(f.get('nummer') || '').trim() };
        if (form._abr) Object.assign(next.schlacht, abrechnungExtra(form._abr.res, form._abr.t));
      }
      if (art === 'Verkauf zur Weitermast') {
        next.verkauf = { haendler: String(f.get('haendler') || '').trim(), gewicht: n('vGewicht'), preis: n('vPreis') };
        if (!next.verkauf.haendler || !next.verkauf.gewicht || !next.verkauf.preis) { toast('Bitte Händler, Gewicht und Gesamtpreis eintragen.'); return; }
      }
      a.status = 'archiv';
      a.abgang = next;
      a.updated = Date.now();
      await db.put('animals', a);
      for (const p of pending) await saveBeleg(a.id, p, next.datum);
      await db.journal('abgang', 'animals', a.id, a.id, `Abgang: ${next.art}`);
      await reload();
      requestPersist();
      close();
      toast(isEdit ? 'Gespeichert' : 'Ins Archiv verschoben');
      route();
    });
  });
}

// Zusatzdaten aus der Abrechnung (bei einem Tier auf der Gutschrift auch Abzüge und Summen)
function abrechnungExtra(res, t) {
  const x = { quelle: 'PDF', gutschriftDatum: res.gutschriftDatum, lieferDatum: res.lieferDatum, nummer: res.nummer,
    lebG: t.lebG, ausbeute: t.ausbeute, ff: t.ff, mwstSatz: t.mwstSatz, geb: t.geb, tiereAufGutschrift: res.tiere.length };
  if (res.tiere.length === 1) Object.assign(x, { abzuege: res.abzuege, abzugSumme: Math.round(res.abzugSumme * 100) / 100, netto: res.netto, mwst: res.mwst, gutschrift: res.gutschrift });
  return x;
}

async function saveBeleg(animalId, p, date) {
  const rec = { id: db.newId(), animalId, kind: p.kind, name: p.name, type: p.type, blob: p.blob, date: date || todayIso(), created: Date.now(), nummer: p.nummer || '' };
  await db.put('files', rec);
  return rec;
}

async function deleteAnimal(a) {
  if (!await confirmDlg(`${a.name || a.om} mit allen Notizen und Fotos endgültig löschen? Das geht nicht rückgängig. Für geschlachtete oder verkaufte Tiere besser „Abgang eintragen“ verwenden.`, 'Endgültig löschen', true)) return;
  for (const n of await db.byIndex('notes', 'animalId', a.id)) await db.del('notes', n.id);
  for (const p of await db.byIndex('photos', 'animalId', a.id)) await db.del('photos', p.id);
  for (const e of await db.byIndex('events', 'animalId', a.id)) await db.del('events', e.id);
  for (const x of await db.byIndex('files', 'animalId', a.id)) await db.del('files', x.id);
  for (const k of animals.filter(x => x.damId === a.id)) { k.damId = ''; await db.put('animals', k); }
  await db.del('animals', a.id);
  await reload();
  toast('Gelöscht');
  location.hash = '#/tiere';
}

// ---------- Notizen ----------
function editNote(n, after) {
  const isNew = !n.id;
  const a = byId[n.animalId];
  modal(`<h2>${isNew ? 'Neue Notiz' : 'Notiz'}${a ? ': ' + esc(a.name || shortOm(a.om)) : ''}</h2><form id="nf" class="form">
    <label>Datum<input type="date" name="date" value="${esc(n.date || todayIso())}" required></label>
    <label>Notiz<textarea name="text" rows="5" required>${esc(n.text)}</textarea></label>
    <div class="btn-row">${isNew ? '' : '<button type="button" class="btn btn-danger-outline" id="ndel">Löschen</button>'}
      <button type="button" class="btn" data-close="">Abbrechen</button><button class="btn btn-primary">Speichern</button></div>
  </form>`, (wrap, close) => {
    const ta = $('textarea', wrap);
    if (isNew) setTimeout(() => ta.focus(), 50);
    $('#nf', wrap).addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(e.target);
      const obj = { ...n, date: f.get('date'), text: f.get('text').trim() };
      if (!obj.text) return;
      if (isNew) { obj.id = db.newId(); obj.created = new Date().toISOString(); }
      obj.updated = new Date().toISOString();
      await db.put('notes', obj);
      await db.journal('notiz', 'notes', obj.id, obj.animalId, isNew ? 'Notiz' : 'Notiz geändert');
      requestPersist();
      close();
      toast('Notiz gespeichert');
      after && after();
    });
    const d = $('#ndel', wrap);
    if (d) d.addEventListener('click', async () => {
      if (!await confirmDlg('Diese Notiz löschen?', 'Löschen', true)) return;
      await db.del('notes', n.id);
      close();
      toast('Notiz gelöscht');
      after && after();
    });
  });
}

// ---------- Fotos ----------
async function addPhoto(a, capture) {
  const file = await pickFile('image/*', capture);
  if (!file) return;
  try {
    toast('Foto wird gespeichert …');
    const blob = await resizeImage(file, 1600);
    const thumb = await resizeImage(file, 320, 0.7);
    const date = file.lastModified ? new Date(file.lastModified) : new Date();
    const p = { id: db.newId(), animalId: a.id, date: capture ? todayIso() : date.toISOString().slice(0, 10), blob, thumb, created: new Date().toISOString() };
    await db.put('photos', p);
    await db.journal('foto', 'photos', p.id, a.id, 'Foto');
    requestPersist();
    toast('Foto gespeichert');
    viewTier(a.id);
  } catch (e) {
    toast(e.message);
  }
}

function showPhoto(p, after) {
  const url = URL.createObjectURL(p.blob || p.thumb);
  const a = byId[p.animalId];
  modal(`<div class="photo-view"><img src="${url}" alt=""></div>
    <form id="pf" class="form"><label>Datum des Fotos<input type="date" name="date" value="${esc(p.date)}"></label>
    <p class="muted small">${a ? esc(animalLabel(a)) : ''}</p>
    <div class="btn-row"><button type="button" class="btn btn-danger-outline" id="pdel">Löschen</button>
      <button type="button" class="btn" id="pshare">Teilen</button>
      <button class="btn btn-primary">Fertig</button></div></form>`, (wrap, close) => {
    $('#pf', wrap).addEventListener('submit', async e => {
      e.preventDefault();
      const d = new FormData(e.target).get('date');
      if (d && d !== p.date) { p.date = d; await db.put('photos', p); }
      close();
      URL.revokeObjectURL(url);
      after && after();
    });
    $('#pshare', wrap).addEventListener('click', () => {
      const file = new File([p.blob], `${(a && (a.name || shortOm(a.om))) || 'foto'}-${p.date}.jpg`, { type: 'image/jpeg' });
      shareOrDownload(file, 'Foto');
    });
    $('#pdel', wrap).addEventListener('click', async () => {
      if (!await confirmDlg('Dieses Foto löschen?', 'Löschen', true)) return;
      await db.del('photos', p.id);
      close();
      URL.revokeObjectURL(url);
      toast('Foto gelöscht');
      after && after();
    });
  });
}

// ---------- Mehr ----------
async function viewMehr() {
  setTitle('Mehr');
  const last = await lastBackup();
  main().innerHTML = `
    <div class="list">
      <a class="row" href="#/buchungen"><span class="row-icon">🕘</span><span class="row-main"><b>Letzte Buchungen</b><small>die zuletzt erfassten Einträge aus allen Bereichen, antippen zum Ändern</small></span><span class="row-go">›</span></a>
      <a class="row" href="#/import"><span class="row-icon">📥</span><span class="row-main"><b>Listen importieren (AMA / RDV)</b><small>AMA-Tierliste und RDV-Liste einlesen oder abgleichen, einzeln oder beide zusammen, auch Nachtrag-Dateien</small></span><span class="row-go">›</span></a>
      <button class="row" id="pdf"><span class="row-icon">📄</span><span class="row-main"><b>Tierliste als PDF</b><small>tagesaktuell, zum Drucken oder Teilen</small></span><span class="row-go">›</span></button>
      <a class="row" href="#/sicherung"><span class="row-icon">💾</span><span class="row-main"><b>Datensicherung</b><small>${last ? 'Letzte Sicherung: ' + fmtDateTime(last) : 'Noch keine Sicherung'}</small></span><span class="row-go">›</span></a>
      <a class="row" href="#/kalbeliste"><span class="row-icon">🐣</span><span class="row-main"><b>Kalbeliste und Fruchtbarkeit</b><small>erwartete Kalbungen, Zwischenkalbezeit je Kuh</small></span><span class="row-go">›</span></a>
      <a class="row" href="#/schlachtplan"><span class="row-icon">🚚</span><span class="row-main"><b>Schlachtplanung</b><small>Vorschläge je Kalb, Sammeltransport, angemeldete Termine</small></span><span class="row-go">›</span></a>
      <a class="row" href="#/abrechnung"><span class="row-icon">📄</span><span class="row-main"><b>Schlachtabrechnung einlesen</b><small>PDF „Gutschrift - Schlachttiere“: Gewicht, Klasse, Preis übernehmen</small></span><span class="row-go">›</span></a>
      <a class="row" href="#/archiv"><span class="row-icon">📦</span><span class="row-main"><b>Archiv</b><small>abgegangene Tiere</small></span><span class="row-go">›</span></a>
      <a class="row" href="#/archivexport"><span class="row-icon">🗜</span><span class="row-main"><b>Archiv exportieren (ZIP)</b><small>Tabellen, Fotos und Abrechnungen je Jahr oder Zeitraum, für den PC</small></span><span class="row-go">›</span></a>
      <a class="row" href="#/einstellungen"><span class="row-icon">⚙️</span><span class="row-main"><b>Einstellungen</b></span><span class="row-go">›</span></a>
    </div>
    <p class="muted small">Herdenmanager Version ${APP_VERSION} · Etappe 4. Alle Daten liegen nur auf diesem Handy.</p>`;
  $('#pdf').addEventListener('click', makePdf);
}

async function makePdf() {
  if (!window.jspdf) { toast('PDF-Baustein fehlt. App einmal mit Internet öffnen.'); return; }
  const act = active();
  const blob = buildTierlistePdf({
    cows: cowsActive(),
    calves: sortAnimals(act.filter(a => a.role === 'kalb')).sort((a, b) => (b.birth || '').localeCompare(a.birth || '')),
    others: sortAnimals(act.filter(a => a.role !== 'kuh' && a.role !== 'kalb')),
    byId, currentCalf,
    stateOf, sollCell, isTrocken, wartezeit: id => wartezeitBis(id, events), isKastriert,
    zitzenText: c => { const n = zitzenAnzahl(c); if (!c.zitzenLage && (c.zitzen == null || c.zitzen === '')) return ''; const w = ZITZEN.filter(z => c.zitzenLage && !c.zitzenLage[z]); return w.length ? `${n} (${w.join(', ')} fehlt)` : String(n); },
    schlachtVorschlag: k => { const p = planOf(k); return p.proposal ? `Vorschlag ${kwDate(p.proposal)}` : ''; },
    nextTermin: (() => { const all = allTermine(); return id => nextTerminOf(id, all); })()
  });
  const file = new File([blob], `Tierliste-${todayIso()}.pdf`, { type: 'application/pdf' });
  const r = await shareOrDownload(file, 'Tierliste');
  if (r === 'downloaded') toast('PDF gespeichert (Downloads)');
}

// ---------- Datensicherung ----------
async function doBackup() {
  toast('Sicherung wird erstellt …');
  const file = await createBackupFile();
  const r = await shareOrDownload(file, 'Herdenmanager Sicherung');
  if (r === 'aborted') { toast('Sicherung abgebrochen'); return; }
  await markBackupDone();
  toast(r === 'shared' ? 'Sicherung übergeben' : 'Sicherung gespeichert (Downloads)');
  route();
}

async function viewSicherung() {
  setTitle('Datensicherung');
  const last = await lastBackup();
  const days = await db.getMeta('backupDays', 7);
  const photos = await db.getAll('photos');
  main().innerHTML = `
    <a class="back" href="#/mehr">‹ Mehr</a>
    <div class="card">
      <p><b>${last ? 'Letzte Sicherung: ' + fmtDateTime(last) : 'Noch keine Sicherung gemacht.'}</b></p>
      <p>Die Sicherung ist eine Datei mit allen Tieren, Notizen und ${photos.length} Fotos. Sie enthält eine Prüfsumme: Wird die Datei verändert, warnt die App beim Zurückspielen. Die Datei deshalb nicht öffnen und speichern, nur kopieren.</p>
      <button class="btn btn-primary btn-block" id="share">Sichern und teilen (Google Drive, pCloud …)</button>
      <button class="btn btn-block" id="download">Sicherung herunterladen (für den PC)</button>
      <p class="muted small">Alle ${days} Tage erinnert dich die App beim Öffnen an die Sicherung.</p>
    </div>
    <div class="card">
      <h3>Sicherung zurückspielen</h3>
      <p>Zum Beispiel nach einem Handywechsel. Achtung: Die Daten auf diesem Handy werden dabei ersetzt.</p>
      <button class="btn btn-block" id="restore">Sicherungsdatei auswählen</button>
    </div>`;
  $('#share').addEventListener('click', doBackup);
  $('#download').addEventListener('click', async () => {
    downloadFile(await createBackupFile());
    await markBackupDone();
    toast('Sicherung gespeichert (Downloads)');
    viewSicherung();
  });
  $('#restore').addEventListener('click', async () => {
    const file = await pickFile('.txt,.json,text/plain,application/json');
    if (file) await askRestore(file);
  });
}

async function askRestore(file) {
  try {
    const data = await readBackupFile(file);
    const c = data.counts || {};
    if (data.integrity === 'changed' && !await confirmDlg('Achtung: Diese Sicherungsdatei wurde nach dem Erstellen verändert, zum Beispiel beim Öffnen in einem Textprogramm oder beim Übertragen. Die Daten könnten fehlerhaft sein. Nimm lieber eine andere Sicherung. Trotzdem fortfahren?', 'Trotzdem fortfahren', true)) return;
    const check = data.integrity === 'ok' ? 'Die Prüfung ist in Ordnung, die Datei ist unverändert.'
      : data.integrity === 'none' ? 'Ältere Sicherung ohne Prüfsumme, sie kann nicht geprüft werden.' : 'Die Datei wurde verändert.';
    if (!await confirmDlg(`Sicherung vom ${fmtDateTime(Date.parse(data.created))} zurückspielen? Sie enthält ${c.animals} Tiere, ${c.events || 0} Ereignisse, ${c.notes} Notizen und ${c.photos} Fotos. ${check} Alle Daten auf diesem Handy werden ersetzt.`, 'Zurückspielen', true)) return;
    await restoreBackup(data);
    await reload();
    toast('Sicherung zurückgespielt');
    location.hash = '#/tiere';
    route();
  } catch (e) {
    toast(e.message);
  }
}

// ---------- Einstellungen ----------
const REPRO_FIELDS = [
  ['tragezeit', 'Trächtigkeitsdauer (Tage)', 270, 300],
  ['tuTage', 'Trächtigkeitsuntersuchung … Tage nach Belegung (frühestens 30)', 30, 120],
  ['kalbVorwarnung', 'Vorwarnung Kalbung … Tage vorher', 1, 60],
  ['brunstIntervall', 'Brunstintervall (Tage)', 15, 30],
  ['brunstVorlauf', 'Erinnerung … Tage vor erwarteter Brunst', 0, 7],
  ['belegAb', 'Belegung frühestens ab Tag … nach Kalbung', 20, 120],
  ['zielZkz', 'Ziel-Zwischenkalbezeit (Tage)', 330, 450],
  ['kastrationTage', 'Erinnerung Kastration (männliche Kälber) im Alter von … Tagen', 0, 365]
];
const SCHLACHT_FIELDS = [
  ['schlachtPuffer', 'Vorschläge mindestens … Tage vor dem 1. Geburtstag', 0, 60],
  ['schlachtVorKalbung', 'Zieltermin … Tage vor der nächsten Kalbung der Mutter', 0, 120],
  ['schlachtFenster', 'Fenster ± … Tage um den Zieltermin', 0, 42],
  ['sammelMax', 'Sammeltransport: höchstens … Tage Abweichung', 0, 42],
  ['zwillingTage', 'Zwei Kälber an einer Kuh: Erinnerung … Tage nach Geburt bzw. Zugang', 0, 120],
  ['planVorlauf', 'An die Anmeldung spätestens … Tage vor dem Vorschlag erinnern', 0, 180],
  ['schlachtVorwarnung', 'An einen vergebenen Schlachttermin … Tage vorher erinnern', 0, 60]
];
async function viewEinstellungen() {
  setTitle('Einstellungen');
  const count = await db.getMeta('recentCount', 5);
  const days = await db.getMeta('backupDays', 7);
  let persisted = null;
  if (navigator.storage && navigator.storage.persisted) persisted = await navigator.storage.persisted();
  main().innerHTML = `
    <a class="back" href="#/mehr">‹ Mehr</a>
    <form class="form card" id="sf">
      <label>Anzahl Einträge bei „Zuletzt erfasst“<input type="number" name="recentCount" min="1" max="50" value="${count}"></label>
      <label>Erinnerung an Datensicherung alle … Tage<input type="number" name="backupDays" min="1" max="60" value="${days}"></label>
      <h3>Fruchtbarkeit und Termine</h3>
      ${REPRO_FIELDS.map(([k, l, min, max]) => `<label>${l}<input type="number" name="r_${k}" min="${min}" max="${max}" inputmode="numeric" value="${settings[k]}"></label>`).join('')}
      <p class="muted small">Brunstintervall und Trächtigkeitsdauer lassen sich bei jeder Kuh abweichend einstellen (Karteikarte → Fruchtbarkeit).</p>
      <h3>Schlachtplanung</h3>
      <label>Schlachttag<select name="r_schlachtWochentag">${[1, 2, 3, 4, 5].map(n => `<option value="${n}" ${Number(settings.schlachtWochentag) === n ? 'selected' : ''}>${wochentagName(n)}</option>`).join('')}</select></label>
      ${SCHLACHT_FIELDS.map(([k, l, min, max]) => `<label>${l}<input type="number" name="r_${k}" min="${min}" max="${max}" inputmode="numeric" value="${settings[k]}"></label>`).join('')}
      <h3>Futter</h3>
      <label>An offene Zahlungen (Lohnunternehmer, Zukauf, Verkauf) erinnern nach … Tagen<input type="number" name="zahlTage" min="1" max="365" inputmode="numeric" value="${futterSet.zahlTage}"></label>
      <button class="btn btn-primary btn-block">Speichern</button>
    </form>
    <div class="card"><h3>Speicher</h3>
      <p>${persisted === true ? 'Die Daten sind vor automatischem Löschen durch Android geschützt.' :
        persisted === false ? 'Android könnte die Daten bei Speichermangel löschen. Tipp: App zum Startbildschirm hinzufügen und regelmäßig sichern.' : ''}</p>
    </div>`;
  $('#sf').addEventListener('submit', async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    await db.setMeta('recentCount', Math.max(1, Math.min(50, Number(f.get('recentCount')) || 5)));
    await db.setMeta('backupDays', Math.max(1, Math.min(60, Number(f.get('backupDays')) || 7)));
    const r = {};
    REPRO_FIELDS.forEach(([k, , min, max]) => { r[k] = Math.max(min, Math.min(max, Number(f.get('r_' + k)) || DEFAULTS[k])); });
    SCHLACHT_FIELDS.forEach(([k, , min, max]) => { const v = Number(f.get('r_' + k)); r[k] = Math.max(min, Math.min(max, Number.isFinite(v) && f.get('r_' + k) !== '' ? v : DEFAULTS[k])); });
    r.schlachtWochentag = Number(f.get('r_schlachtWochentag')) || DEFAULTS.schlachtWochentag;
    await db.setMeta('repro', r);
    await db.setMeta('futterSet', { zahlTage: Math.max(1, Math.min(365, Number(f.get('zahlTage')) || FUTTER_DEFAULTS.zahlTage)) });
    await reload();
    toast('Einstellungen gespeichert');
    viewEinstellungen();
  });
}

// ---------- AMA-Import ----------
const IMPORT_FIELDS = [['name', 'Name'], ['birth', 'Geburt'], ['sex', 'Geschlecht'], ['breed', 'Rasse'], ['motherOm', 'OM Mutter'], ['origin', 'Herkunft'], ['zugang', 'Zugang'], ['info', 'Info']];

const FIXED_FIELDS = ['birth', 'sex', 'breed', 'origin', 'zugang', 'motherOm'];

function suggestRole(r) {
  if (r.birth && daysBetween(r.birth, todayIso()) < 365) return 'kalb';
  return r.sex === 'W' ? 'kuh' : 'sonstige';
}

function fieldText(k, v) {
  if (k === 'birth' || k === 'zugang') return fmtDate(v);
  if (k === 'sex') return sexText(v);
  if (k === 'origin') return v === 'nachzucht' ? 'Nachzucht' : v === 'zukauf' ? 'Zukauf' : '';
  return v;
}

function buildImportState(parsed) {
  const byOm = Object.fromEntries(animals.map(a => [a.om, a]));
  const csvOms = new Set(parsed.rows.map(r => r.om));
  const neu = [];
  const known = [];
  for (const r of parsed.rows) {
    const ex = byOm[r.om];
    if (!ex) { neu.push({ ...r, id: db.newId(), role: suggestRole(r), ammeId: '' }); continue; }
    const fill = [];
    const diff = [];
    const fix = [];
    for (const [k] of IMPORT_FIELDS) {
      const nv = r[k] || '';
      const ov = ex[k] || '';
      if (!nv || nv === ov) continue;
      if (!ov) fill.push(k);
      else if (FIXED_FIELDS.includes(k)) fix.push(k); // amtliche Stammdaten: AMA gilt
      else diff.push({ k, take: false });
    }
    known.push({ row: r, ex, fill, diff, fix, reactivate: false });
  }
  const missing = active().filter(a => !csvOms.has(a.om)).map(a => ({ a, archive: true, art: a.role === 'kalb' ? 'Schlachtung' : '', datum: '', notiz: '' }));
  return { parsed, neu, known, missing };
}

function cowsForImport(st) {
  const list = cowsActive().map(c => ({ id: c.id, om: c.om, label: animalLabel(c) }));
  st.neu.filter(n => n.role === 'kuh' && !n.skip).forEach(n => list.push({ id: n.id, om: n.om, label: animalLabel(n) }));
  return list;
}

function viewImport() {
  setTitle('Listen importieren');
  if (nachState) { drawNachtragPreview(); return; }
  if (importState) { drawImportPreview(); return; }
  if (rdvState) { drawRdvPreview(); return; }
  {
    main().innerHTML = `
      <a class="back" href="#/mehr">‹ Mehr</a>
      <div class="card">
        <h3>So geht's</h3>
        <ol class="steps">
          <li>Im eAMA die Tierliste (Bestandsliste) und/oder in RDV die Liste mit letzter Kalbung, letzter Belegung und Sollkalbedatum als <b>CSV</b> herunterladen.</li>
          <li>Hier auf „Dateien auswählen“ tippen. Für <b>beide Listen zusammen</b> die erste Datei lang antippen und die zweite kurz dazu antippen. Eine einzelne Liste geht genauso.</li>
          <li>Die App erkennt selbst, welche Datei von AMA und welche von RDV ist. Die gemeinsame Vorschau prüfen und einmal mit „Übernehmen“ bestätigen.</li>
        </ol>
        <button class="btn btn-primary btn-block" id="pick">Dateien auswählen</button>
        <p class="muted small">Der Import ergänzt nur. Eigene Eingaben wie Namen, Notizen, Fotos oder Mutter-Zuordnungen werden nie still überschrieben.</p>
      </div>`;
    $('#pick').addEventListener('click', async () => {
      const files = await pickFiles('.csv,.txt,text/csv,text/plain,text/comma-separated-values,application/vnd.ms-excel');
      if (files.length) await loadImportFiles(files);
    });
  }
}

function loadImportFile(file) {
  return loadImportFiles([file]);
}

// Eine oder mehrere Dateien: AMA-Tierliste, RDV-Liste (oder eine Sicherung) werden selbst erkannt
async function loadImportFiles(files) {
  try {
    let ama = null;
    let rdv = null;
    for (const file of files) {
      const text = decodeBytes(await file.arrayBuffer());
      if (/^\s*\{/.test(text) && text.includes('herdenmanager-sicherung')) {
        if (files.length === 1) { await askRestore(file); return; }
        toast('Sicherungsdateien bitte einzeln unter Datensicherung zurückspielen.');
        continue;
      }
      if (isNachtragCsv(text)) {
        if (files.length > 1) throw new Error('Die Nachtrag-Datei bitte einzeln einlesen.');
        const parsed = parseNachtragCsv(text);
        if (!parsed.rows.length) throw new Error(`In ${file.name} wurden keine gültigen Zeilen gefunden.`);
        nachState = { parsed, fileName: file.name, off: new Set() };
        importState = null;
        rdvState = null;
        if (location.hash !== '#/import') location.hash = '#/import';
        viewImport();
        return;
      }
      if (isRdvCsv(text)) {
        if (rdv) throw new Error('Bitte nur eine RDV-Liste auf einmal wählen.');
        const parsed = parseRdvCsv(text);
        if (!parsed.rows.length) throw new Error(`In ${file.name} wurden keine Tiere gefunden.`);
        rdv = { parsed, fileName: file.name, off: new Set() };
      } else {
        if (ama) throw new Error('Bitte nur eine AMA-Tierliste auf einmal wählen.');
        const parsed = parseAmaCsv(text);
        if (!parsed.rows.length) throw new Error(`In ${file.name} wurden keine Tiere gefunden.`);
        ama = { parsed, fileName: file.name };
      }
    }
    if (!ama && !rdv) return;
    rdvState = rdv;
    importState = ama ? Object.assign(buildImportState(ama.parsed), { fileName: ama.fileName }) : null;
    if (location.hash !== '#/import') location.hash = '#/import';
    viewImport();
  } catch (e) {
    toast(e.message);
  }
}

function drawImportPreview() {
  const st = importState;
  setTitle('Listen importieren');
  const cows = cowsForImport(st);
  const cowOms = Object.fromEntries(cows.map(c => [c.om, c]));
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
  const newHtml = st.neu.map((n, i) => {
    let mother = '';
    if (n.role === 'kalb') {
      const m = cowOms[n.motherOm];
      mother = m ? `<p>Mutter: <b>${esc(m.label)}</b> ${badge('leiblich', 'b-ok')}</p>`
        : `<label class="amme">Ammenkalb – welche Amme? <span class="muted small">(leibliche Mutter ${esc(n.motherOm ? shortOm(n.motherOm) : 'unbekannt')} ist nicht im Bestand)</span>
            <select data-amme="${i}">${opt('', '– später zuordnen –', n.ammeId)}${cows.map(c => opt(c.id, c.label, n.ammeId)).join('')}</select></label>`;
    }
    return `<div class="imp">
      <div>${n.role === 'kuh' ? '' : sexIcon(n)}<b>${esc(n.name || '(ohne Name)')}</b> ${omHtml(n.om)}</div>
      <small>geb. ${fmtDate(n.birth)} (${ageText(n.birth)}) · ${esc(n.breed)} · ${esc(fieldText('origin', n.origin))}${n.zugang ? ' ' + fmtDate(n.zugang) : ''}</small>
      <label class="check"><input type="checkbox" data-skip="${i}" ${n.skip ? 'checked' : ''}> Nicht übernehmen (z. B. längst abgegangen)</label>
      <label class="inline">Rolle <select data-role="${i}">${Object.entries(ROLLEN).map(([k, l]) => opt(k, l, n.role)).join('')}</select></label>
      ${mother}</div>`;
  }).join('');
  const changed = st.known.filter(k => k.fill.length || k.diff.length || k.fix.length || k.ex.status === 'archiv');
  const knownHtml = changed.map((k, i) => {
    const idx = st.known.indexOf(k);
    return `<div class="imp"><div><b>${esc(k.ex.name || '(ohne Name)')}</b> ${omHtml(k.ex.om)}</div>
      ${k.fix.length ? `<small>Wird laut AMA korrigiert: ${k.fix.map(f => `${IMPORT_FIELDS.find(x => x[0] === f)[1]} ${esc(fieldText(f, k.ex[f]))} → ${esc(fieldText(f, k.row[f]))}`).join(', ')}</small>` : ''}
      ${k.fill.length ? `<small>Wird ergänzt: ${k.fill.map(f => `${IMPORT_FIELDS.find(x => x[0] === f)[1]} = ${esc(fieldText(f, k.row[f]))}`).join(', ')}</small>` : ''}
      ${k.diff.map((d, j) => {
        const lbl = IMPORT_FIELDS.find(x => x[0] === d.k)[1];
        return `<label class="check"><input type="checkbox" data-diff="${idx}:${j}" ${d.take ? 'checked' : ''}>
          ${lbl}: in der App „${esc(fieldText(d.k, k.ex[d.k]))}“, laut AMA „${esc(fieldText(d.k, k.row[d.k]))}“ – AMA-Wert übernehmen</label>`;
      }).join('')}
      ${k.ex.status === 'archiv' ? `<label class="check"><input type="checkbox" data-react="${idx}" ${k.reactivate ? 'checked' : ''}> Steht im Archiv, laut AMA aber im Bestand – zurück in den Bestand holen</label>` : ''}
    </div>`;
  }).join('');
  const missHtml = st.missing.map((m, i) => `<div class="imp">
    <div><b>${esc(m.a.name || '(ohne Name)')}</b> ${omHtml(m.a.om)}</div>
    <div class="miss-fields" ${m.archive ? '' : 'hidden'}>
      <label class="inline">Art <select data-missart="${i}">${opt('', '– bitte wählen –', m.art)}${ABGANG_ARTEN.map(x => opt(x, x, m.art)).join('')}</select></label>
      <label class="inline">Datum <input type="date" data-missdate="${i}" value="${esc(m.datum)}"></label>
      <label class="inline">Notiz <input data-missnote="${i}" value="${esc(m.notiz)}" placeholder="optional"></label></div>
    <label class="check"><input type="checkbox" data-keep="${i}" ${m.archive ? '' : 'checked'}> Nicht abgegangen, im Bestand lassen</label>
  </div>`).join('');
  const unchanged = st.known.length - changed.length;
  const amaNone = !st.neu.length && !changed.length && !st.missing.length;
  const rdvNone = rdvState ? !rdvCows().cows.some(c => c.changed) : true;
  const allNone = amaNone && rdvNone;

  main().innerHTML = `
    ${amaNone ? noChangeHtml(st.fileName || 'AMA-Tierliste') : ''}
    <div class="card">
      <p><b>${esc(st.fileName || 'AMA-Datei')}</b>: ${st.parsed.rows.length} Tiere gelesen.</p>
      <p>${st.neu.length} neu · ${changed.length} mit Änderungen · ${unchanged} unverändert · ${st.missing.length} Abgänge</p>
      ${st.parsed.problems.length ? `<p class="warn-text">${st.parsed.problems.map(esc).join('<br>')}</p>` : ''}
    </div>
    ${st.neu.length ? `<h2>Neue Tiere (${st.neu.length})</h2><p class="muted small">Die Rolle ist nach dem Alter vorgeschlagen (unter einem Jahr = Kalb) und lässt sich ändern.</p>${newHtml}` : ''}
    ${changed.length ? `<h2>Bekannte Tiere mit Änderungen (${changed.length})</h2>${knownHtml}` : ''}
    ${st.missing.length ? `<h2>Abgänge laut AMA (${st.missing.length})</h2><p class="muted small">Diese Tiere fehlen in der AMA-Liste. Bitte Art und Datum des Abgangs angeben, sie wandern dann ins Archiv.</p>${missHtml}` : ''}
    ${rdvState ? `<h2>RDV-Liste</h2>${rdvSectionHtml()}` : ''}
    ${allNone ? `<div class="btn-row sticky"><button class="btn btn-primary btn-block" id="cancel">Zurück</button></div>`
      : `<div class="btn-row sticky"><button class="btn" id="cancel">Abbrechen</button><button class="btn btn-primary" id="apply">Übernehmen</button></div>`}`;
  bindRdvChecks();

  $$('[data-role]').forEach(s => s.addEventListener('change', () => { st.neu[s.dataset.role].role = s.value; drawImportPreview(); }));
  $$('[data-skip]').forEach(c => c.addEventListener('change', () => { st.neu[c.dataset.skip].skip = c.checked; drawImportPreview(); }));
  $$('[data-amme]').forEach(s => s.addEventListener('change', () => { st.neu[s.dataset.amme].ammeId = s.value; }));
  $$('[data-diff]').forEach(c => c.addEventListener('change', () => { const [i, j] = c.dataset.diff.split(':'); st.known[i].diff[j].take = c.checked; }));
  $$('[data-react]').forEach(c => c.addEventListener('change', () => { st.known[c.dataset.react].reactivate = c.checked; }));
  $$('[data-keep]').forEach(c => c.addEventListener('change', () => {
    st.missing[c.dataset.keep].archive = !c.checked;
    c.closest('.imp').querySelector('.miss-fields').hidden = c.checked;
  }));
  $$('[data-missnote]').forEach(s => s.addEventListener('input', () => { st.missing[s.dataset.missnote].notiz = s.value; }));
  $$('[data-missart]').forEach(s => s.addEventListener('change', () => { st.missing[s.dataset.missart].art = s.value; }));
  $$('[data-missdate]').forEach(s => s.addEventListener('change', () => { st.missing[s.dataset.missdate].datum = s.value; }));
  $('#cancel').addEventListener('click', () => { importState = null; rdvState = null; location.hash = '#/mehr'; });
  if (!allNone) $('#apply').addEventListener('click', applyImport);
}

async function applyImport() {
  const st = importState;
  const open = st.missing.filter(m => m.archive && (!m.art || !m.datum));
  if (open.length) {
    toast(`Bitte Art und Datum des Abgangs eintragen (${open.map(m => m.a.name || shortOm(m.a.om)).join(', ')})`);
    return;
  }
  const now = Date.now();
  const cows = cowsForImport(st);
  const cowByOm = Object.fromEntries(cows.map(c => [c.om, c]));
  const out = [];
  for (const n of st.neu.filter(x => !x.skip)) {
    const a = { id: n.id, om: n.om, name: n.name, birth: n.birth, sex: n.sex, breed: n.breed, motherOm: n.motherOm,
      origin: n.origin, zugang: n.zugang, info: n.info, role: n.role, status: 'aktiv', source: 'ama', created: now, updated: now };
    if (n.role === 'kalb') {
      const m = cowByOm[n.motherOm];
      if (m) { a.damId = m.id; a.damType = 'leiblich'; }
      else { a.damType = 'amme'; a.damId = n.ammeId || ''; a.ammeZukaufDatum = n.zugang || ''; }
    }
    out.push(a);
  }
  let filled = 0;
  for (const k of st.known) {
    let touched = false;
    const a = { ...k.ex };
    k.fill.forEach(f => { a[f] = k.row[f]; touched = true; });
    k.fix.forEach(f => { a[f] = k.row[f]; touched = true; });
    k.diff.filter(d => d.take).forEach(d => { a[d.k] = k.row[d.k]; touched = true; });
    if (k.reactivate) { a.status = 'aktiv'; delete a.abgang; touched = true; }
    if (touched) filled++;
    if (a.source !== 'ama') { a.source = 'ama'; touched = true; }
    if (touched) { a.updated = now; out.push(a); }
  }
  let archived = 0;
  for (const m of st.missing.filter(x => x.archive)) {
    out.push({ ...m.a, status: 'archiv', abgang: { datum: m.datum, art: m.art, notiz: m.notiz.trim(), quelle: 'AMA-Abgleich' }, updated: now });
    archived++;
  }
  // RDV-Vorschau vorher berechnen: sie bezieht sich auch auf die neuen Tiere aus der AMA-Liste
  const rdvRows = rdvState ? rdvCows() : null;
  await db.putMany('animals', out);
  let label = `AMA-Import: ${st.neu.filter(x => !x.skip).length} neu, ${filled} ergänzt, ${archived} ins Archiv`;
  await db.journal('import', null, null, null, label);
  if (rdvRows) label += ' · ' + await applyRdv(rdvRows);
  requestPersist();
  await reload();
  importState = null;
  rdvState = null;
  toast(label);
  location.hash = '#/tiere';
}

// ---------- RDV-Liste: letzte Kalbung, letzte Belegung, Sollkalbedatum ----------
// rdvState = { parsed, fileName, off: Set der abgewählten Ohrmarken }
// Kommt die AMA-Liste in derselben Auswahl mit, zählen deren neue Tiere schon mit.
function rdvCows() {
  const st = rdvState;
  const neu = importState ? importState.neu.filter(n => !n.skip).map(n => ({ ...n, status: 'aktiv',
    damType: n.role === 'kalb' ? 'leiblich' : undefined })) : [];
  const leaving = new Set(importState ? importState.missing.filter(m => m.archive).map(m => m.a.id) : []);
  const pool = [...animals, ...neu];
  const byOm = Object.fromEntries([...active().filter(a => !leaving.has(a.id)), ...neu].map(a => [a.om, a]));
  const cows = [];
  const skipped = [];
  for (const r of st.parsed.rows) {
    const a = byOm[r.om];
    if (!a) { skipped.push(`${r.name || shortOm(r.om)} (nicht im Bestand)`); continue; }
    if (a.role !== 'kuh') continue; // Kälber stehen ohne Fruchtbarkeitsdaten in der Liste
    const evs = eventsOf(events, a.id);
    const calvs = calvingDates(a, pool, evs);
    const adds = [];
    const updates = [];
    if (r.kalbung && !calvs.some(d => Math.abs(daysBetween(d, r.kalbung)) <= 3)) {
      adds.push({ type: 'kalbung', date: r.kalbung, quelle: 'rdv' });
    }
    const belNow = r.bel && (!r.kalbung || r.bel > r.kalbung);
    if (belNow) {
      const ex = evs.find(e => e.type === 'belegung' && e.date === r.bel);
      if (!ex) adds.push({ type: 'belegung', date: r.bel, quelle: 'rdv', sollKalbung: r.soll || '' });
      else if ((ex.sollKalbung || '') !== (r.soll || '')) updates.push({ ...ex, sollKalbung: r.soll || '' });
    }
    const text = [];
    adds.forEach(e => text.push(`${e.type === 'kalbung' ? 'Kalbung' : 'Belegung'} ${fmtDate(e.date)}`));
    updates.forEach(e => text.push(`Sollkalbedatum zur Belegung ${fmtDate(e.date)}`));
    const soll = belNow && r.soll ? `belegt, Soll-Kalbedatum ${fmtDate(r.soll)} (rot bis zur positiven TU)` : belNow ? 'belegt, TU offen' : 'nicht belegt';
    cows.push({ a, r, adds, updates, text, soll, changed: adds.length + updates.length > 0, take: !st.off.has(r.om) });
  }
  return { cows, skipped };
}

function rdvSectionHtml() {
  const st = rdvState;
  const { cows, skipped } = rdvCows();
  const changed = cows.filter(c => c.changed);
  const same = cows.filter(c => !c.changed);
  return `${changed.length ? '' : noChangeHtml(st.fileName || 'RDV-Liste')}<div class="card"><p><b>${esc(st.fileName || 'RDV-Liste')}</b>: ${cows.length} Kühe erkannt.</p>
      <p>${changed.length} mit neuen Daten · ${same.length} schon aktuell</p></div>
    ${changed.map(c => `<div class="imp">
      <label class="check"><input type="checkbox" data-rdv="${esc(c.r.om)}" ${c.take ? 'checked' : ''}>
      <span><b>${esc(c.a.name || '')}</b> ${omHtml(c.a.om)}<small>${esc(c.text.join(' · '))}<br>Danach: ${esc(c.soll)}</small></span></label></div>`).join('')}
    ${same.length ? `<p class="muted small">Schon aktuell: ${same.map(c => esc(c.a.name || shortOm(c.a.om))).join(', ')}</p>` : ''}
    ${skipped.length ? `<p class="muted small">Nicht übernommen: ${skipped.map(esc).join(', ')}</p>` : ''}
    <p class="muted small">Das Sollkalbedatum aus RDV übernimmt die App als erwartete Kalbung. Es bleibt rot, bis du bei der Kuh eine positive TU einträgst, dann wird es grün.</p>`;
}

function bindRdvChecks() {
  $$('[data-rdv]').forEach(c => c.addEventListener('change', () => {
    if (c.checked) rdvState.off.delete(c.dataset.rdv); else rdvState.off.add(c.dataset.rdv);
  }));
}

// Schreibt die Kalbungen und Belegungen der angehakten Kühe; liefert eine kurze Zusammenfassung
async function applyRdv(rows) {
  const now = Date.now();
  const out = [];
  let n = 0;
  for (const c of rows.cows.filter(x => x.changed && x.take)) {
    c.adds.forEach(e => out.push({ ...e, id: db.newId(), animalId: c.a.id, note: '', created: now, updated: now }));
    c.updates.forEach(e => out.push({ ...e, updated: now }));
    n++;
  }
  await db.putMany('events', out);
  const label = `RDV-Liste: ${n} Kühe, ${out.length} Einträge`;
  await db.journal('import', null, null, null, label);
  return label;
}

function drawRdvPreview() {
  setTitle('Listen importieren');
  const anyChange = rdvCows().cows.some(c => c.changed);
  main().innerHTML = `${rdvSectionHtml()}
    ${anyChange ? `<div class="btn-row sticky"><button class="btn" id="cancel">Abbrechen</button><button class="btn btn-primary" id="apply">Übernehmen</button></div>`
      : `<div class="btn-row sticky"><button class="btn btn-primary btn-block" id="cancel">Zurück</button></div>`}`;
  bindRdvChecks();
  $('#cancel').addEventListener('click', () => { rdvState = null; location.hash = '#/mehr'; });
  if (anyChange) $('#apply').addEventListener('click', async () => {
    const label = await applyRdv(rdvCows());
    await reload();
    rdvState = null;
    toast(label);
    location.hash = '#/kalbeliste';
  });
}

// Hinweiskasten, wenn eine Liste nichts Neues enthält
function noChangeHtml(name) {
  return `<div class="card nochange"><b>Keine Änderungen</b><p>${esc(name)} entspricht genau dem Stand in der App. Es wird nichts übernommen.</p></div>`;
}

// ---------- Nachtrag-Datei: einzelne Angaben je Tier ----------
// nachState = { parsed, fileName, off: Set der abgewählten Zeilennummern }
const NACH_LABEL = { tu: 'TU', belegung: 'Belegung', kalbung: 'Kalbung', brunst: 'Brunst', kastration: 'Kastration',
  schlachttermin: 'Schlachttermin', behandlung: 'Behandlung', tier: 'Neues Tier', abgang: 'Abgang' };

// „Rolle=Kalb, Geschlecht=M, Rasse=PI, Amme=AT…, Zugang=29.03.2026“ → Objekt mit kleinen Schlüsseln
function nachKv(wert) {
  const o = {};
  String(wert || '').split(/\|/.test(wert || '') ? '|' : /,\s*(?=[^,=:]+[=:])/).forEach(p => {
    const m = p.match(/^\s*([^=:]+)\s*[=:]\s*(.*?)\s*$/);
    if (m) o[m[1].toLowerCase().replace(/[^a-zäöü]/g, '')] = m[2];
  });
  return o;
}

const nachNum = s => { const n = Number(String(s || '').replace(/\s/g, '').replace(',', '.')); return s && Number.isFinite(n) ? n : null; };

function nachItems() {
  const st = nachState;
  const byOm = Object.fromEntries(animals.map(a => [a.om, a]));
  const items = [];
  const skipped = [...st.parsed.problems];
  st.newIds = st.newIds || {};
  // zuerst neue Tiere, damit die übrigen Zeilen sie finden
  const rows = [...st.parsed.rows.filter(r => r.art === 'tier'), ...st.parsed.rows.filter(r => r.art !== 'tier')];
  const offNew = new Set();
  for (const r of rows) {
    if (r.art === 'tier') {
      const ex = byOm[r.om];
      const kv = nachKv(r.wert);
      const roleRaw = (kv.rolle || 'kalb').toLowerCase();
      const role = roleRaw.startsWith('kuh') ? 'kuh' : roleRaw.startsWith('kalb') ? 'kalb' : 'sonstige';
      const sexRaw = (kv.geschlecht || '').toUpperCase();
      const amme = kv.amme ? byOm[normOm(kv.amme)] : null;
      const mutter = kv.mutter ? byOm[normOm(kv.mutter)] : null;
      const zug = parseDate(kv.zugang || '');
      const a = ex || { id: st.newIds[r.om] || (st.newIds[r.om] = db.newId()), om: r.om, name: r.name, birth: r.date, role,
        sex: sexRaw.startsWith('M') ? 'M' : sexRaw.startsWith('W') ? 'W' : '', breed: kv.rasse || '',
        origin: zug ? 'zukauf' : 'nachzucht', zugang: zug, status: 'aktiv', source: 'nachtrag', virtual: true };
      if (!ex && role === 'kalb') {
        if (amme) { a.damType = 'amme'; a.damId = amme.id; a.ammeZukaufDatum = zug; }
        else if (mutter) { a.damType = 'leiblich'; a.damId = mutter.id; a.motherOm = mutter.om; }
        else if (kv.mutter) a.motherOm = normOm(kv.mutter); // Mutter nicht (mehr) in der App
      }
      if (!ex && kv.herkunft) a.origin = /zukauf/i.test(kv.herkunft) ? 'zukauf' : 'nachzucht';
      // Tier schon in der App: nur leere Felder ergänzen
      let patch = null;
      if (ex) {
        const p = {};
        if (!ex.birth && r.date) p.birth = r.date;
        if (!ex.sex && /^[MW]/.test(sexRaw)) p.sex = sexRaw[0];
        if (!ex.breed && kv.rasse) p.breed = kv.rasse;
        if (!ex.name && r.name) p.name = r.name;
        if (!ex.zugang && zug) p.zugang = zug;
        if (ex.role === 'kalb' && !ex.damId && amme) Object.assign(p, { damType: 'amme', damId: amme.id, ammeZukaufDatum: ex.ammeZukaufDatum || zug });
        else if (ex.role === 'kalb' && !ex.damId && mutter) Object.assign(p, { damType: 'leiblich', damId: mutter.id, motherOm: mutter.om });
        if (Object.keys(p).length) patch = p;
      }
      const ergaenzt = patch ? [patch.birth && `geb. ${fmtDate(patch.birth)}`, patch.name && `Name ${patch.name}`, patch.sex && (patch.sex === 'M' ? '♂' : '♀'), patch.breed && `Rasse ${patch.breed}`,
        patch.damType === 'amme' && `Ammenkalb bei ${amme.name || shortOm(amme.om)}`, patch.damType === 'leiblich' && `Mutter ${mutter.name || shortOm(mutter.om)}`,
        patch.zugang && `Zugang ${fmtDate(patch.zugang)}`].filter(Boolean).join(', ') : '';
      const it = { r, a, take: !st.off.has(r.line), same: !!ex && !patch, isNew: !ex, patch, warn: '',
        text: ex ? (patch ? `Ergänzen: ${ergaenzt}` : 'Tier') : `Neues Tier: ${ROLLEN[role]}${a.sex ? ' ' + (a.sex === 'M' ? '♂' : '♀') : ''}${r.date ? `, geb. ${fmtDate(r.date)}` : ''}${a.breed ? ', ' + a.breed : ''}${amme ? `, Ammenkalb bei ${amme.name || shortOm(amme.om)}` : ''}${mutter ? `, Mutter ${mutter.name || shortOm(mutter.om)}` : ''}${zug ? `, Zugang ${fmtDate(zug)}` : ''}` };
      if (kv.amme && !amme) it.warn = 'Amme nicht in der App gefunden – bitte später zuordnen.';
      if (!ex) byOm[r.om] = a;
      if (!ex && !it.take) offNew.add(a.id);
      items.push(it);
      continue;
    }
    const a = byOm[r.om];
    if (!a) { skipped.push(`${r.name || shortOm(r.om)}: ${NACH_LABEL[r.art]} – Tier nicht in der App`); continue; }
    const evs = events.filter(e => e.animalId === a.id);
    const it = { r, a, take: !st.off.has(r.line), same: false, text: '', warn: '' };
    const note = r.note || '';
    if (offNew.has(a.id)) { it.blocked = true; it.text = NACH_LABEL[r.art]; it.warn = 'Das Tier wird nicht angelegt.'; items.push(it); continue; }
    if (r.art === 'abgang') {
      const kv = nachKv(r.wert);
      const art = ABGANG_ARTEN.find(x => x.toLowerCase().startsWith((kv.art || r.wert || 'Sonstiges').toLowerCase().slice(0, 5))) || 'Sonstiges';
      const extra = {};
      if (art === 'Schlachtung' && kv.kalt) extra.schlacht = { kategorie: kv.kategorie || '', warmG: nachNum(kv.warm), kaltG: nachNum(kv.kalt), hk: (kv.hk || '').toUpperCase(), fk: kv.fk || '',
        preisKg: nachNum(kv.preis), wert: nachNum(kv.wert), bruttoKg: null, bruttoWert: nachNum(kv.brutto), nummer: '' };
      if (art === 'Verkauf zur Weitermast' && (kv.händler || kv.gewicht || kv.preis)) extra.verkauf = { haendler: kv.händler || '', gewicht: nachNum(kv.gewicht), preis: nachNum(kv.preis) };
      const kurz = abgangKurz({ abgang: extra });
      it.text = `Abgang ${fmtDate(r.date)}: ${art}${kurz ? ' · ' + kurz : ''}${note ? ' · ' + note : ''} – kommt ins Archiv`;
      it.same = a.status === 'archiv';
      it.flag = 'abgang';
      it.abgang = { datum: r.date, art, notiz: note, quelle: 'Nachtrag', ...extra };
      items.push(it);
      continue;
    }
    if (r.art === 'tu') {
      const result = /neg/i.test(r.wert) ? 'negativ' : 'positiv';
      it.text = `TU ${result} am ${fmtDate(r.date)}`;
      it.same = evs.some(e => e.type === 'tu' && e.date === r.date && (e.result || 'positiv') === result);
      // Belegungen aus der App und aus derselben Nachtrag-Datei
      const belDates = [...evs.filter(e => e.type === 'belegung').map(e => e.date),
        ...st.parsed.rows.filter(x => x.om === r.om && x.art === 'belegung').map(x => x.date)];
      const belDate = belDates.filter(d => d <= r.date).sort().pop();
      const bel = belDate ? { date: belDate } : null;
      if (result === 'positiv' && bel && daysBetween(bel.date, r.date) < TU_MIN_TAGE) it.warn = `Nur ${daysBetween(bel.date, r.date)} Tage nach der Belegung – wird nicht übernommen.`;
      if (result === 'positiv' && !bel) it.warn = 'Keine Belegung davor eingetragen.';
      it.ev = { type: 'tu', date: r.date, result, note };
    } else if (r.art === 'belegung') {
      const est = /gesch/i.test(r.wert);
      const kv = nachKv(r.wert);
      const stier = kv.stier || (/=/.test(r.wert) ? '' : note);
      const bn = /=/.test(r.wert) ? note : '';
      it.text = `Belegung ${fmtDate(r.date)}${est ? ' (Datum geschätzt)' : ''}${stier ? ' · ' + stier : ''}${bn ? ' · ' + bn : ''}`;
      const ex = evs.find(e => e.type === 'belegung' && e.date === r.date);
      const stierNeu = !!ex && !!kv.stier && !ex.stier; // Belegung aus der RDV-Liste: Stier ergänzen
      it.same = !!ex && !!ex.geschaetzt === est && !stierNeu;
      if (ex && !it.same) it.update = { ...ex, geschaetzt: est, stier: ex.stier || kv.stier || '' };
      if (stierNeu) it.text = `Belegung ${fmtDate(r.date)}: Stier ${kv.stier} ergänzen`;
      it.ev = { type: 'belegung', date: r.date, stier, note: bn, geschaetzt: est, quelle: 'nachtrag' };
    } else if (r.art === 'kalbung') {
      it.text = `Kalbung ${fmtDate(r.date)}${r.wert ? ' · ' + r.wert : ''}${note ? ' · ' + note : ''}`;
      const near = d => Math.abs(daysBetween(d, r.date)) <= 3;
      const ex = evs.find(e => e.type === 'kalbung' && near(e.date));
      const mehr = !!(r.wert || note);
      if (ex && ((r.wert && !ex.verlauf) || (note && !ex.note))) it.update = { ...ex, verlauf: ex.verlauf || r.wert || '', note: ex.note || note };
      it.same = ex ? !it.update : !mehr && calvingDates(a, animals, evs).some(near);
      it.ev = { type: 'kalbung', date: r.date, verlauf: r.wert || '', note, quelle: 'nachtrag' };
    } else if (r.art === 'brunst') {
      it.text = `Brunst ${fmtDate(r.date)}`;
      it.same = evs.some(e => e.type === 'brunst' && e.date === r.date);
      it.ev = { type: 'brunst', date: r.date, quelle: 'beobachtet', note };
    } else if (r.art === 'kastration') {
      if (/entf/i.test(r.wert)) {
        it.text = 'Kastration entfällt';
        it.same = !!a.keineKastration;
        it.flag = 'keineKastration';
      } else {
        it.text = `Kastriert am ${fmtDate(r.date)}`;
        it.same = evs.some(e => e.type === 'kastration');
        it.ev = { type: 'kastration', date: r.date, note };
      }
      if (a.sex !== 'M') it.warn = 'Laut App kein männliches Tier.';
    } else if (r.art === 'schlachttermin') {
      it.text = `Schlachttermin ${kwDate(r.date)}${note ? ' · ' + note : ''}`;
      it.same = a.schlachtDatum === r.date;
      if (a.schlachtDatum && !it.same) it.warn = `Ersetzt den bisherigen Termin ${kwDate(a.schlachtDatum)}.`;
      if (a.role === 'kalb' && a.birth && daysBetween(a.birth, r.date) > 365) it.warn = `Das Kalb ist dann über 1 Jahr alt (${daysBetween(a.birth, r.date)} Tage).`;
      it.flag = 'schlacht';
    } else if (r.art === 'behandlung') {
      const kv = nachKv(r.wert);
      const mitKv = /=/.test(r.wert);
      const wz = Math.max(0, parseInt(mitKv ? kv.wartezeit : r.wert, 10) || 0);
      const mittel = mitKv ? kv.mittel || '' : note;
      const art = BEHANDLUNG_ARTEN.find(x => x.toLowerCase() === (kv.art || '').toLowerCase()) || 'Medikament';
      const durch = /^tier/i.test(kv.durch || '') ? 'tierarzt' : /^eigen/i.test(kv.durch || '') ? 'eigen' : '';
      it.text = `${mitKv ? art : 'Behandlung'} ${fmtDate(r.date)}${mittel ? ': ' + mittel : ''}${wz ? ` · Wartezeit ${wz} Tage` : ''}${mitKv && note ? ' · ' + note : ''}`;
      it.same = evs.some(e => e.type === 'behandlung' && e.date === r.date && (e.mittel || '') === mittel);
      it.ev = { type: 'behandlung', date: r.date, art, mittel, wartezeit: wz, note: mitKv ? note : '', quelle: 'nachtrag', ...(durch ? { durch } : {}) };
    }
    if (it.warn && /wird nicht übernommen/.test(it.warn)) it.blocked = true;
    if (a.virtual && it.flag === 'schlacht' && it.warn) it.warn = '';
    items.push(it);
  }
  return { items, skipped };
}

function drawNachtragPreview() {
  setTitle('Nachtrag einlesen');
  const st = nachState;
  const { items, skipped } = nachItems();
  const neu = items.filter(i => !i.same && !i.blocked);
  const same = items.filter(i => i.same);
  const blocked = items.filter(i => i.blocked);
  const groups = {};
  neu.forEach(i => (groups[i.a.id] = groups[i.a.id] || []).push(i));
  main().innerHTML = `
    ${neu.length ? '' : noChangeHtml(st.fileName || 'Nachtrag-Datei')}
    <div class="card"><p><b>${esc(st.fileName || 'Nachtrag')}</b>: ${st.parsed.rows.length} Angaben gelesen.</p>
      <p>${neu.length} neu · ${same.length} schon in der App${blocked.length ? ` · ${blocked.length} nicht möglich` : ''}</p></div>
    ${neu.length > 40 ? '<p class="muted small">Tier antippen, um die einzelnen Angaben zu sehen und abzuwählen.</p>' : ''}
    ${Object.values(groups).map(list => `<div class="imp">${neu.length > 40 ? '<details><summary>' : '<div>'}<b>${esc(list[0].a.name || '(ohne Name)')}</b> ${omHtml(list[0].a.om)}${neu.length > 40
      ? ` <span class="muted small">${list.some(i => i.flag === 'abgang') ? 'Archiv · ' : ''}${list.length} ${list.length === 1 ? 'Angabe' : 'Angaben'}</span></summary>` : '</div>'}
      ${list.map(i => `<label class="check"><input type="checkbox" data-nach="${i.r.line}" ${i.take ? 'checked' : ''}>
        <span>${esc(i.text)}${i.warn ? `<small class="warn-text">${esc(i.warn)}</small>` : ''}</span></label>`).join('')}${neu.length > 40 ? '</details>' : ''}</div>`).join('')}
    ${blocked.length ? `<p class="warn-text small">Nicht übernommen: ${blocked.map(i => esc(`${i.a.name || shortOm(i.a.om)}: ${i.text} – ${i.warn}`)).join('<br>')}</p>` : ''}
    ${same.length ? `<p class="muted small">Schon in der App: ${same.map(i => esc(`${i.a.name || shortOm(i.a.om)} (${i.text})`)).join(', ')}</p>` : ''}
    ${skipped.length ? `<p class="warn-text small">${skipped.map(esc).join('<br>')}</p>` : ''}
    <p class="muted small">Der Nachtrag ergänzt nur und löscht nichts. Jede Angabe lässt sich danach beim Tier ändern oder löschen.</p>
    ${neu.length ? `<div class="btn-row sticky"><button class="btn" id="cancel">Abbrechen</button><button class="btn btn-primary" id="apply">Übernehmen</button></div>`
      : `<div class="btn-row sticky"><button class="btn btn-primary btn-block" id="cancel">Zurück</button></div>`}`;
  $$('[data-nach]').forEach(c => c.addEventListener('change', () => {
    const n = Number(c.dataset.nach);
    if (c.checked) st.off.delete(n); else st.off.add(n);
  }));
  $('#cancel').addEventListener('click', () => { nachState = null; location.hash = '#/mehr'; });
  if (neu.length) $('#apply').addEventListener('click', applyNachtrag);
}

async function applyNachtrag() {
  const now = Date.now();
  const { items } = nachItems();
  const evOut = [];
  const anOut = {};
  let n = 0;
  // Reihenfolge nach Datum, damit z. B. Belegung vor TU steht
  for (const i of items.filter(x => !x.same && !x.blocked && x.take).sort((x, y) => (y.isNew ? 1 : 0) - (x.isNew ? 1 : 0) || (x.r.date || '').localeCompare(y.r.date || ''))) {
    if (i.isNew) {
      const { virtual, ...a } = i.a;
      anOut[a.id] = { ...a, created: now, updated: now };
      n++;
      continue;
    }
    if (i.patch) {
      anOut[i.a.id] = { ...(anOut[i.a.id] || i.a), ...i.patch, updated: now };
      n++;
      continue;
    }
    if (i.update) evOut.push({ ...i.update, updated: now });
    else if (i.ev) evOut.push({ ...i.ev, id: db.newId(), animalId: i.a.id, created: now, updated: now });
    if (i.flag) {
      const a = anOut[i.a.id] || { ...i.a };
      if (i.flag === 'keineKastration') a.keineKastration = true;
      if (i.flag === 'schlacht') { a.schlachtDatum = i.r.date; if (i.r.note) a.schlachtNotiz = i.r.note; }
      if (i.flag === 'abgang') { a.status = 'archiv'; a.abgang = i.abgang; }
      delete a.virtual;
      a.updated = now;
      anOut[i.a.id] = a;
    }
    n++;
  }
  await db.putMany('events', evOut);
  await db.putMany('animals', Object.values(anOut));
  const label = `Nachtrag: ${n} Angaben übernommen`;
  await db.journal('import', null, null, null, label);
  requestPersist();
  await reload();
  nachState = null;
  toast(label);
  location.hash = '#/tiere';
}

// Datei, die über "Teilen" an die App geschickt wurde
async function checkSharedFile() {
  if (!location.search.includes('shared=1') || !('caches' in window)) return;
  try {
    const cache = await caches.open('share-inbox');
    const res = await cache.match('shared-file');
    history.replaceState(null, '', location.pathname + '#/import');
    if (!res) return;
    const name = decodeURIComponent(res.headers.get('X-File-Name') || 'geteilte-datei.csv');
    const type = res.headers.get('X-File-Type') || '';
    const blob = await res.blob();
    await cache.delete('shared-file');
    if (/\.pdf$/i.test(name) || type === 'application/pdf') {
      history.replaceState(null, '', location.pathname + '#/abrechnung');
      route();
      await loadAbrechnung(new File([blob], name, { type: 'application/pdf' }));
      return;
    }
    await loadImportFile(new File([blob], name));
  } catch (e) {
    toast('Geteilte Datei konnte nicht gelesen werden');
  }
}

// ==================== Etappe 2: Fruchtbarkeit, Behandlungen, Termine ====================

function stateOf(cow) {
  return cowState(cow, animals, events, settings);
}

// Trocken: kein Kalb (leiblich oder Amme) mehr bei der Kuh. Endet von selbst mit der nächsten Kalbung oder einem Ammenkalb.
function isTrocken(cow) {
  return cow.role === 'kuh' && cow.status !== 'archiv' && calvesOf(cow).length === 0;
}

function cowStatusBadge(cow) {
  const b = cowFertBadge(cow);
  return b + (isTrocken(cow) ? (b ? ' ' : '') + badge('trocken', 'b-trocken') : '');
}

// Status nach dem letzten Ereignis: gekalbt → belegt → trächtig (bzw. nicht belegt nach negativer TU)
function cowFertBadge(cow) {
  const st = stateOf(cow);
  const n = st.versucheZyklus; // Belegungsversuche seit der letzten Kalbung, platzsparend vorne im Schild
  // Eigene Farbe: Kuh wird nicht mehr belegt (z. B. aus Altersgründen)
  if (cow.keineBelegung) return badge(`wird nicht mehr belegt${st.expectedCalving ? ' · Kalbung ' + fmtShort(st.expectedCalving) : ''}`, 'b-ende');
  // Rot = belegt, TU offen; grün = trächtig; nach negativer TU kein Belegt-Schild, nur „nicht belegt“
  if (st.status === 'traechtig') return badge(`${n ? n + '× · ' : ''}trächtig · Kalbung ${fmtShort(st.expectedCalving)}`, 'b-ok');
  if (st.status === 'belegt') return badge(`${n ? n + '× ' : ''}belegt · Tag ${daysBetween(st.lastBel.date, todayIso())} · Kalbung ${fmtShort(st.expectedCalving)}`, 'b-stop');
  if (st.dpp !== null) return badge(`${n ? n + '× · ' : ''}${st.negTu ? 'nicht belegt' : 'gekalbt'} · Tag ${st.dpp}`, st.dpp >= settings.belegAb ? 'b-warn' : 'b-arch');
  return '';
}

function sollHtml(st) {
  return `<b class="${st.status === 'traechtig' ? 'soll-ok' : 'soll-open'}">${fmtDate(st.expectedCalving)}</b>`;
}

function eventTitle(e) {
  switch (e.type) {
    case 'brunst': return `Brunst nicht genutzt${e.quelle === 'smaxtec' ? ' (smaXtec)' : ''}`;
    case 'belegung': return `Belegung${e.stier ? ': ' + e.stier : ''}${e.sollKalbung ? ' · Soll-Kalbung ' + fmtShort(e.sollKalbung) : ''}`;
    case 'tu': return e.result === 'negativ' ? 'TU negativ – leer' : 'TU positiv – trächtig';
    case 'kalbung': return `Kalbung${e.verlauf ? ' · ' + e.verlauf : ''}`;
    case 'behandlung': return `${e.art || 'Behandlung'}${BEHANDLUNG_DURCH[e.durch] ? ' (' + BEHANDLUNG_DURCH[e.durch] + ')' : ''}${e.mittel ? ': ' + e.mittel : ''}${Number(e.wartezeit) > 0 ? ` · Wartezeit ${e.wartezeit} T.` : ''}`;
    case 'kastration': return `Kastration${e.methode ? ' · ' + e.methode : ''}`;
    case 'termin': return e.text || 'Termin';
    default: return e.type;
  }
}

function eventRowHtml(e, failed) {
  const t = EVENT_TYPES[e.type] || {};
  return `<button class="row ${failed ? 'ev-failed' : ''}" data-ev="${esc(e.id)}"><span class="row-icon">${t.icon || '•'}</span>
    <span class="row-main"><b>${esc(eventTitle(e))}</b>${failed ? ' ' + badge('gescheitert', 'b-arch') : ''}<small>${fmtDate(e.date)}${e.uhrzeit ? ' ' + esc(e.uhrzeit) : ''}${e.betrag ? ` · ${esc(e.betrag)} €` : ''}${e.quelle === 'rdv' ? ' · aus RDV-Liste' : ''}${e.geschaetzt ? ' · Datum geschätzt' : ''}${e.quelle === 'nachtrag' ? ' · aus Nachtrag' : ''}</small>
    ${e.note ? `<span class="pre small">${esc(e.note)}</span>` : ''}</span><span class="row-go">›</span></button>`;
}

// Karteikarte: Wartezeit-Sperre und Fruchtbarkeit
function reproHtml(a) {
  let html = '';
  const wz = wartezeitBis(a.id, events);
  if (wz) html += `<div class="card stop"><b>⛔ Wartezeit bis ${fmtDate(wz)}</b><p class="small">In dieser Zeit nicht schlachten. Noch ${daysBetween(todayIso(), wz)} Tage.</p></div>`;
  if (a.role === 'kuh') {
    const st = stateOf(a);
    const facts = [];
    if (a.keineBelegung) facts.push(['Stand', `<b class="ende-text">wird nicht mehr belegt</b>`]);
    else facts.push(['Stand', `<b>${st.status === 'offen' && st.lastCalving && !st.negTu ? 'gekalbt' : STATUS_TEXT[st.status]}</b>${st.status === 'belegt' ? ` <span class="muted">(Tag ${daysBetween(st.lastBel.date, todayIso())}, TU offen)</span>` : ''}`]);
    if (st.lastCalving) facts.push(['Letzte Kalbung', `${fmtDate(st.lastCalving)} <span class="muted">(Tag ${st.dpp})</span>`]);
    if (st.belegungen.length) facts.push(['Belegungen seit Kalbung', `${st.belegungen.length}${st.failedIds.size ? ` (${st.failedIds.size} gescheitert)` : ''}${st.lastBel ? ', laufend vom ' + fmtDate(st.lastBel.date) : ''}`]);
    if (st.belegungenGesamt > st.belegungen.length) facts.push(['Belegungen gesamt', `${st.belegungenGesamt}${st.failedAll.size ? ` (${st.failedAll.size} gescheitert)` : ''}`]);
    if (st.expectedCalving) facts.push(['Soll-Kalbedatum', `${sollHtml(st)}${st.vorlaeufig ? ' <span class="muted">(noch keine positive TU)</span>' : ''}`]);
    if (st.status === 'offen' && st.zielDate && !a.keineBelegung) {
      const diff = daysBetween(todayIso(), st.zielDate);
      facts.push(['Belegung', `ab ${fmtDate(st.belegAbDate)}, Zieltag ${fmtDate(st.zielDate)} <span class="${diff < 0 ? 'warn-text' : 'muted'}">(${diff >= 0 ? 'in ' + diff : Math.abs(diff) + ' Tage vorbei,'} ${diff >= 0 ? 'Tagen' : 'ZKZ wird länger'})</span>`]);
    }
    if (st.nextBrunst && !a.keineBelegung) facts.push([st.status === 'belegt' ? 'Nachstieren möglich am' : 'Nächste Brunst', fmtDate(st.nextBrunst)]);
    if (st.zkzLast !== null) facts.push(['Zwischenkalbezeit', `zuletzt ${st.zkzLast} Tage${st.zkz.length > 1 ? `, Ø ${st.zkzAvg} Tage (${st.zkz.length}×)` : ''}`]);
    if (st.versucheAvg !== null) facts.push(['Belegungen je Trächtigkeit', `Ø ${st.versucheAvg.toFixed(1).replace('.', ',')}`]);
    if (st.fruchtbBehGesamt) facts.push(['Fruchtbarkeitsbehandlungen', `${st.fruchtbBehZyklus} seit Kalbung, ${st.fruchtbBehGesamt} gesamt`]);
    const own = [];
    if (a.brunstIntervall) own.push(`Brunstintervall ${a.brunstIntervall} Tage`);
    if (a.tragezeit) own.push(`Trächtigkeit ${a.tragezeit} Tage`);
    html += `<div class="card"><h3>Fruchtbarkeit</h3>
      <dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
      <div class="ev-btns">
        <button class="btn" data-new="brunst">💗 Brunst</button>
        <button class="btn" data-new="belegung">💉 Belegung</button>
        <button class="btn" data-new="tu">🔍 TU</button>
        <button class="btn" data-new="kalbung">🐣 Kalbung</button>
        <button class="btn" data-new="behandlung">🩺 Behandlung</button>
        <button class="btn" data-new="termin">📌 Termin</button>
      </div>
      <label class="check-line small ende-line"><input type="checkbox" id="keine-belegung" ${a.keineBelegung ? 'checked' : ''}> Wird nicht mehr belegt${a.keineBelegungDatum ? ` <span class="muted">(seit ${fmtDate(a.keineBelegungDatum)})</span>` : ''}</label>
      <button class="btn-link" id="cow-own">⚙ Werte für diese Kuh${own.length ? ': ' + esc(own.join(', ')) : ' (Standard)'}</button></div>`;
    // Schlachtung einer Kuh ist selten: Karte nur bei „wird nicht mehr belegt“ (oder wenn schon ein Termin steht)
    if (a.keineBelegung || a.schlachtDatum) html += schlachtCardHtml(a);
  } else {
    const kastr = a.role === 'kalb' && a.sex === 'M';
    if (a.role === 'kalb') html += schlachtCardHtml(a);
    html += `<div class="card"><h3>Eintragen</h3><div class="ev-btns">
      <button class="btn" data-new="behandlung">🩺 Behandlung</button>
      ${kastr ? '<button class="btn" data-new="kastration">✂️ Kastration</button>' : ''}
      <button class="btn" data-new="termin">📌 Termin</button></div>
      ${kastr && !events.some(e => e.animalId === a.id && e.type === 'kastration') ? `<label class="check-line small"><input type="checkbox" id="no-kastr" ${a.keineKastration ? 'checked' : ''}> Kastration entfällt (z. B. Ammenkalb, geht bald weg)</label>` : ''}
      </div>`;
  }
  return html;
}

// Schlachttermin von Kalb oder Kuh (Kuh nur, wenn sie nicht mehr belegt wird). Es wird nur gewarnt, Speichern bleibt möglich.
// Ergebnis: [{ text, animalId? }] – animalId: Knopf „zum Kalb“ bzw. „zur Kuh“
function schlachtWarnings(a, date) {
  const w = datumWarnungen(a, date, schlachtCtx()).map(text => ({ text }));
  if (a.role === 'kalb') {
    const m = a.damId ? byId[a.damId] : null;
    const mw = a.damType === 'amme' ? 'Amme' : 'Mutter';
    if (m && m.status !== 'archiv' && m.schlachtDatum) {
      w.push(date >= m.schlachtDatum
        ? { text: `Die ${mw} ${m.name || shortOm(m.om)} wird schon am ${kwDate(m.schlachtDatum)} geschlachtet. Das Kalb muss vorher weg.`, animalId: m.id }
        : { text: `Hinweis: Die ${mw} ${m.name || shortOm(m.om)} hat einen Schlachttermin am ${kwDate(m.schlachtDatum)}.`, animalId: m.id });
    } else if (m && m.status !== 'archiv' && m.keineBelegung) {
      w.push({ text: `Hinweis: Die ${mw} ${m.name || shortOm(m.om)} wird nicht mehr belegt.`, animalId: m.id });
    }
  }
  if (a.role === 'kuh') {
    const st = stateOf(a);
    if (st.expectedCalving && date < st.expectedCalving) {
      w.push({ text: st.status === 'traechtig'
        ? `Die Kuh ist am Schlachttag TRÄCHTIG (Kalbung erwartet ${fmtDate(st.expectedCalving)}).`
        : `Die Kuh ist am Schlachttag BELEGT, eine Trächtigkeit ist möglich (TU offen, Soll-Kalbung ${fmtDate(st.expectedCalving)}).` });
    }
    for (const k of calvesOf(a)) {
      const name = `${k.name || shortOm(k.om)}${k.damType === 'amme' ? ' (Ammenkalb)' : ''}`;
      if (!k.schlachtDatum) w.push({ text: `Das Kalb ${name} hat noch KEINEN Schlachttermin. Es muss vor der Kuh weg.`, animalId: k.id });
      else if (k.schlachtDatum >= date) w.push({ text: `Das Kalb ${name} wird erst am ${kwDate(k.schlachtDatum)} geschlachtet, also nicht vor der Kuh.`, animalId: k.id });
      else w.push({ text: `Hinweis: Das Kalb ${name} hat den Schlachttermin ${kwDate(k.schlachtDatum)}.`, animalId: k.id });
    }
  }
  return w;
}

function warnListHtml(warn) {
  return warn.map(x => `<div class="warn-item"><b>⚠ ${esc(x.text)}</b>${x.animalId ? ` <a class="btn btn-small" href="#/tier/${encodeURIComponent(x.animalId)}">${byId[x.animalId] && byId[x.animalId].role === 'kuh' ? 'Zur Kuh' : 'Zum Kalb'} ›</a>` : ''}</div>`).join('');
}

function schlachtCardHtml(a) {
  const d = a.schlachtDatum;
  const warn = d ? schlachtWarnings(a, d) : [];
  return `<div class="card ${warn.length ? 'stop' : ''}"><h3>Schlachtung</h3>
    ${d ? `<p><b>Schlachttermin: ${tagText(d)}</b>${a.birth && a.role === 'kalb' ? ` <span class="muted">(Alter dann ${ageText(a.birth, d)})</span>` : ''}</p>
      ${a.schlachtNotiz ? `<p class="pre small">${esc(a.schlachtNotiz)}</p>` : ''}
      ${warnListHtml(warn)}`
      : a.role === 'kalb' ? vorschlagHtml(a) : '<p class="muted">Noch kein Schlachttermin vergeben.</p>'}
    ${!d && a.role === 'kalb' && planOf(a).proposal ? '<button class="btn btn-primary btn-block" id="schlacht-take">✓ Vorschlag übernehmen</button>' : ''}
    <button class="btn btn-block" id="schlacht-edit">${d ? 'Schlachttermin ändern' : a.role === 'kalb' ? 'Anderen Tag wählen' : 'Schlachttermin eintragen'}</button>
    ${d ? '<button class="btn btn-block" id="schlacht-done">📦 Geschlachtet: Abrechnung / Abgang eintragen</button>' : ''}</div>`;
}

function editSchlacht(a, after) {
  const done = after || (() => viewTier(a.id));
  const vorschlag = !a.schlachtDatum && a.role === 'kalb' ? planOf(a).proposal : '';
  modal(`<h2>Schlachttermin: ${esc(a.name || shortOm(a.om))}</h2><form id="slf" class="form">
    <label>Datum<input type="date" name="datum" value="${esc(a.schlachtDatum || vorschlag || '')}"></label>
    <p class="small" id="sl-kw"></p>
    ${vorschlag ? `<p class="muted small">Vorgeschlagen: ${tagText(vorschlag)}. Jeder andere Tag ist möglich, die App warnt nur.</p>` : ''}
    <label>Notiz (optional)<textarea name="notiz" rows="2" placeholder="z. B. Sammeltransport, Schlachthof${a.role === 'kuh' ? ', Grund' : ''}">${esc(a.schlachtNotiz || '')}</textarea></label>
    <div id="sl-warn"></div>
    <div class="btn-row">${a.schlachtDatum ? '<button type="button" class="btn btn-danger-outline" id="sl-del">Entfernen</button>' : ''}
      <button type="button" class="btn" data-close="">Abbrechen</button><button class="btn btn-primary">Speichern</button></div>
  </form>`, (wrap, close) => {
    const inp = $('input[name="datum"]', wrap);
    const showWarn = () => {
      const w = inp.value ? schlachtWarnings(a, inp.value) : [];
      $('#sl-kw', wrap).textContent = inp.value ? tagText(inp.value) : '';
      $('#sl-warn', wrap).innerHTML = w.length ? `<div class="card stop">${warnListHtml(w)}</div>` : '';
    };
    inp.addEventListener('change', showWarn);
    inp.addEventListener('input', showWarn);
    showWarn();
    $('#slf', wrap).addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(e.target);
      const datum = f.get('datum') || '';
      const w = datum ? schlachtWarnings(a, datum).filter(x => !x.text.startsWith('Hinweis')) : [];
      // Nur warnen, aber unmissverständlich: Speichern erst nach ausdrücklicher Bestätigung
      if (w.length && !await confirmDlg(`ACHTUNG – ${w.map(x => x.text).join(' ')} Trotzdem speichern (z. B. Notschlachtung)?`, 'Trotzdem speichern', true)) return;
      a.schlachtDatum = datum;
      a.schlachtNotiz = String(f.get('notiz') || '').trim();
      await saveAnimal(a, a.schlachtDatum ? `Schlachttermin ${kwDate(a.schlachtDatum)}` : 'Schlachttermin entfernt');
      close();
      toast(a.schlachtDatum ? 'Gespeichert – bitte auch in der RZapp anmelden' : 'Gespeichert');
      done();
      if (a.role === 'kuh' && a.schlachtDatum) await kalbHinweis(a, `${a.name || shortOm(a.om)} hat jetzt einen Schlachttermin (${kwDate(a.schlachtDatum)}).`);
    });
    if ($('#sl-del', wrap)) $('#sl-del', wrap).addEventListener('click', async () => {
      a.schlachtDatum = '';
      a.schlachtNotiz = '';
      await saveAnimal(a, 'Schlachttermin entfernt');
      close();
      done();
    });
  });
}

function eventsCardHtml(a) {
  const list = eventsOf(events, a.id).reverse();
  const failed = a.role === 'kuh' ? stateOf(a).failedAll : new Set(); // auch aus früheren Zyklen
  return `<div class="card"><h3>Ereignisse</h3>
    <div class="list">${list.map(e => eventRowHtml(e, failed.has(e.id))).join('') || '<p class="muted">Noch keine Ereignisse.</p>'}</div></div>`;
}

function bindRepro(a) {
  $$('[data-new]').forEach(b => b.addEventListener('click', () => editEvent({ animalId: a.id, type: b.dataset.new }, () => viewTier(a.id))));
  $$('[data-ev]').forEach(b => b.addEventListener('click', () => editEvent(events.find(e => e.id === b.dataset.ev), () => viewTier(a.id))));
  if ($('#cow-own')) $('#cow-own').addEventListener('click', () => editCowOwn(a));
  if ($('#schlacht-edit')) $('#schlacht-edit').addEventListener('click', () => editSchlacht(a));
  if ($('#schlacht-take')) $('#schlacht-take').addEventListener('click', () => takeVorschlag(a, planOf(a).proposal, '', () => viewTier(a.id)));
  if ($('#schlacht-done')) $('#schlacht-done').addEventListener('click', () => editAbgang(a));
  if ($('#keine-belegung')) $('#keine-belegung').addEventListener('change', async e => {
    const on = e.target.checked;
    if (on && !await confirmDlg(`${a.name || shortOm(a.om)} wird nicht mehr belegt? Die Termine für Belegung und Brunst entfallen. Das lässt sich jederzeit wieder ausschalten.`, 'Ja')) { e.target.checked = false; return; }
    a.keineBelegung = on;
    a.keineBelegungDatum = on ? todayIso() : '';
    await saveAnimal(a, on ? 'Wird nicht mehr belegt' : 'Wird wieder belegt');
    toast(on ? 'Gespeichert: wird nicht mehr belegt' : 'Gespeichert: wird wieder belegt');
    viewTier(a.id);
    if (on) await kalbHinweis(a, `${a.name || shortOm(a.om)} wird nicht mehr belegt.`);
  });
  if ($('#no-kastr')) $('#no-kastr').addEventListener('change', async e => {
    a.keineKastration = e.target.checked;
    await saveAnimal(a, e.target.checked ? 'Kastration entfällt' : 'Kastration geplant');
    toast('Gespeichert');
  });
}

function editCowOwn(a) {
  modal(`<h2>Werte für ${esc(a.name || shortOm(a.om))}</h2><form id="cof" class="form">
    <p class="muted small">Leer lassen = Standard aus den Einstellungen.</p>
    <label>Brunstintervall (Tage)<input type="number" name="brunstIntervall" min="15" max="30" inputmode="numeric" value="${esc(a.brunstIntervall || '')}" placeholder="${settings.brunstIntervall}"></label>
    <label>Trächtigkeitsdauer (Tage)<input type="number" name="tragezeit" min="270" max="300" inputmode="numeric" value="${esc(a.tragezeit || '')}" placeholder="${settings.tragezeit}"></label>
    <div class="btn-row"><button type="button" class="btn" data-close="">Abbrechen</button><button class="btn btn-primary">Speichern</button></div>
  </form>`, (wrap, close) => {
    $('#cof', wrap).addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(e.target);
      a.brunstIntervall = Number(f.get('brunstIntervall')) || '';
      a.tragezeit = Number(f.get('tragezeit')) || '';
      await saveAnimal(a, 'Werte für die Kuh geändert');
      close();
      viewTier(a.id);
    });
  });
}

// Frühere Notizen zum gleichen Ereignis bei derselben Kuh (Muster erkennen)
function earlierNotesHtml(ev) {
  if (!ev.animalId || !['brunst', 'kalbung', 'belegung'].includes(ev.type)) return '';
  const list = eventsOf(events, ev.animalId).filter(e => e.type === ev.type && e.note && e.id !== ev.id).reverse().slice(0, 3);
  if (!list.length) return '';
  return `<details class="earlier"><summary>Frühere Notizen (${list.length})</summary>
    ${list.map(e => `<p class="small"><b>${fmtDate(e.date)}</b> ${esc(e.note)}</p>`).join('')}</details>`;
}

function editEvent(ev, after) {
  if (!ev) return;
  const isNew = !ev.id;
  const a = ev.animalId ? byId[ev.animalId] : null;
  const t = EVENT_TYPES[ev.type];
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
  const st = a && a.role === 'kuh' ? stateOf(a) : null;
  const quelle = `<label>Erkannt durch<select name="quelle">${opt('beobachtet', 'selbst beobachtet', ev.quelle)}${opt('smaxtec', 'smaXtec-Sensor', ev.quelle)}</select></label>`;
  let fields = '';
  switch (ev.type) {
    case 'brunst':
      fields = `<p class="muted small">Hier eine Brunst eintragen, die <b>nicht genutzt</b> wurde. Wird besamt, bitte „Belegung“ eintragen.</p>${quelle}`;
      break;
    case 'belegung':
      fields = `<label>Stier (Name oder Nummer)<input name="stier" value="${esc(ev.stier)}"></label>
        ${quelle}
        <label>Betrag (€, optional)<input name="betrag" inputmode="decimal" value="${esc(ev.betrag)}"></label>`;
      break;
    case 'tu': {
      const res = ev.result || 'positiv';
      fields = `${st && st.lastBel ? `<p class="muted small">Belegung vom ${fmtDate(st.lastBel.date)}</p>` : ''}
        <input type="hidden" name="result" value="${res}">
        <div class="seg seg-text" id="tu-res"><button type="button" data-v="positiv" class="${res === 'positiv' ? 'on' : ''}">trächtig</button>
        <button type="button" data-v="negativ" class="${res === 'negativ' ? 'on' : ''}">leer</button></div>`;
      break;
    }
    case 'kalbung':
      fields = `<label>Uhrzeit (optional)<input type="time" name="uhrzeit" value="${esc(ev.uhrzeit)}"></label>
        <label>Verlauf<select name="verlauf">${opt('', '–', ev.verlauf)}${['ohne Hilfe', 'leichte Geburtshilfe', 'schwere Geburtshilfe', 'Tierarzt', 'Kaiserschnitt', 'Totgeburt'].map(v => opt(v, v, ev.verlauf)).join('')}</select></label>
        ${isNew ? `<fieldset class="calf-new"><legend>Kalb gleich anlegen (optional)</legend>
          <label>Ohrmarke<input name="k_om" placeholder="leer lassen, wenn sie noch fehlt" autocapitalize="characters"></label>
          <label>Name<input name="k_name"></label>
          <label>Geschlecht<select name="k_sex">${opt('W', 'weiblich ♀', '')}${opt('M', 'männlich ♂', '')}</select></label>
          <label>Vater<input name="k_vater" value="${esc(st && st.lastBel ? st.lastBel.stier || '' : '')}"></label>
          <p class="muted small">Ohne Ohrmarke wird kein Kalb angelegt. Es kommt dann mit dem nächsten AMA-Import.</p></fieldset>` : ''}`;
      break;
    case 'behandlung': {
      const durch = BEHANDLUNG_DURCH[ev.durch] ? ev.durch : 'tierarzt';
      const art = BEHANDLUNG_ARTEN.includes(ev.art) ? ev.art : 'Medikament';
      fields = `<input type="hidden" name="durch" value="${durch}">
        <div class="seg seg-text" id="beh-durch">${Object.entries(BEHANDLUNG_DURCH).map(([v, l]) => `<button type="button" data-v="${v}" class="${durch === v ? 'on' : ''}">${l}</button>`).join('')}</div>
        <label>Art<select name="art">${BEHANDLUNG_ARTEN.map(v => opt(v, v, art)).join('')}</select></label>
        <label>Mittel / Diagnose<input name="mittel" value="${esc(ev.mittel)}"></label>
        <label>Wartezeit essbares Gewebe (Tage)<input type="number" name="wartezeit" min="0" max="999" inputmode="numeric" value="${esc(ev.wartezeit || '')}" placeholder="0"></label>
        <label>Betrag (€, optional)<input name="betrag" inputmode="decimal" value="${esc(ev.betrag)}"></label>`;
      break;
    }
    case 'kastration':
      fields = `<label>Methode (optional)<input name="methode" value="${esc(ev.methode)}" placeholder="z. B. Gummiring, Zange, Tierarzt"></label>`;
      break;
    case 'termin': {
      const list = sortAnimals(active());
      fields = `<label>Was?<input name="text" required value="${esc(ev.text)}" placeholder="z. B. Klauenpflege, Tierarzt anrufen"></label>
        <label>Tier (optional)<select name="animalId">${opt('', '– kein bestimmtes Tier –', ev.animalId)}${list.map(x => opt(x.id, animalLabel(x), ev.animalId)).join('')}</select></label>
        ${isNew ? '' : `<label class="check-line"><input type="checkbox" name="erledigt" ${ev.erledigt ? 'checked' : ''}> erledigt</label>`}`;
      break;
    }
  }
  modal(`<h2>${t.icon} ${esc(t.label)}${a ? ': ' + esc(a.name || shortOm(a.om)) : ''}</h2>
    <form id="ef" class="form">
      <label>${ev.type === 'termin' ? 'Wann?' : 'Datum'}<input type="date" name="date" value="${esc(ev.date || todayIso())}" required></label>
      ${fields}
      <label>Notiz (optional)<textarea name="note" rows="3">${esc(ev.note)}</textarea></label>
      ${earlierNotesHtml(ev)}
      <div class="btn-row">${isNew ? '' : '<button type="button" class="btn btn-danger-outline" id="edel">Löschen</button>'}
        <button type="button" class="btn" data-close="">Abbrechen</button><button class="btn btn-primary">Speichern</button></div>
    </form>`, (wrap, close) => {
    $$('#tu-res button', wrap).forEach(b => b.addEventListener('click', () => {
      $$('#tu-res button', wrap).forEach(x => x.classList.toggle('on', x === b));
      $('input[name="result"]', wrap).value = b.dataset.v;
    }));
    $$('#beh-durch button', wrap).forEach(b => b.addEventListener('click', () => {
      $$('#beh-durch button', wrap).forEach(x => x.classList.toggle('on', x === b));
      $('input[name="durch"]', wrap).value = b.dataset.v;
    }));
    $('#ef', wrap).addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(e.target);
      const obj = { ...ev, date: f.get('date'), note: (f.get('note') || '').trim() };
      if (ev.type === 'tu' && st && st.lastBel && f.get('result') === 'positiv' && daysBetween(st.lastBel.date, obj.date) < TU_MIN_TAGE) {
        toast(`Eine positive TU ist frühestens ${TU_MIN_TAGE} Tage nach der Belegung möglich (ab ${fmtDate(addDays(st.lastBel.date, TU_MIN_TAGE))}).`);
        return;
      }
      ['quelle', 'stier', 'result', 'uhrzeit', 'verlauf', 'art', 'durch', 'mittel', 'methode'].forEach(k => { if (f.has(k)) obj[k] = String(f.get(k)).trim(); });
      if (f.has('betrag')) obj.betrag = String(f.get('betrag')).trim().replace(',', '.');
      if (f.has('wartezeit')) obj.wartezeit = Math.max(0, Number(f.get('wartezeit')) || 0);
      if (ev.type === 'termin') {
        obj.text = String(f.get('text')).trim();
        obj.animalId = f.get('animalId') || '';
        obj.erledigt = f.get('erledigt') === 'on';
        if (!obj.text) return;
      }
      if (ev.type === 'kalbung' && isNew && String(f.get('k_om') || '').trim()) {
        const om = normOm(f.get('k_om'));
        const dup = animals.find(x => x.om === om);
        if (dup) { toast(`Ohrmarke ${om} gibt es schon (${dup.name || shortOm(dup.om)}).`); return; }
        const calf = { id: db.newId(), om, name: String(f.get('k_name')).trim(), sex: f.get('k_sex'), birth: obj.date, role: 'kalb',
          status: 'aktiv', source: 'hand', origin: 'nachzucht', damId: a.id, damType: 'leiblich', motherOm: a.om,
          vater: String(f.get('k_vater')).trim(), breed: '' };
        await saveAnimal(calf, 'Kalb angelegt (Kalbung)');
        obj.calfId = calf.id;
      }
      const now = Date.now();
      if (isNew) { obj.id = db.newId(); obj.created = now; }
      obj.updated = now;
      await db.put('events', obj);
      await db.journal('ereignis', 'events', obj.id, obj.animalId || null, isNew ? eventTitle(obj) : eventTitle(obj) + ' (geändert)');
      await reload();
      requestPersist();
      close();
      toast('Gespeichert');
      after && after();
    });
    const d = $('#edel', wrap);
    if (d) d.addEventListener('click', async () => {
      if (!await confirmDlg(`„${eventTitle(ev)}“ vom ${fmtDate(ev.date)} löschen?`, 'Löschen', true)) return;
      await db.del('events', ev.id);
      await reload();
      close();
      toast('Gelöscht');
      after && after();
    });
  });
}

// ---------- Termine ----------
const RANGE_LABEL = { heute: 'Heute', morgen: 'Morgen', woche: '7 Tage', monat: '30 Tage' };
const ACTION_LABEL = { belegung: '💉 Belegung eintragen', tu: '🔍 TU eintragen', kalbung: '🐣 Kalbung eintragen', brunst: '💗 Brunst eintragen', kastration: '✂️ Kastration eintragen',
  schlachtplan: '🚚 Zur Schlachtplanung', futter: '🌾 Zum Futter: bezahlt eintragen', abgang: '📦 Geschlachtet: Abrechnung / Abgang eintragen' };

function terminRowHtml(t, today) {
  const a = t.animalId ? byId[t.animalId] : null;
  const diff = daysBetween(today, t.date);
  const when = diff < 0 ? `<span class="warn-text">seit ${-diff} ${-diff === 1 ? 'Tag' : 'Tagen'}</span>` : diff === 0 ? 'heute' : diff === 1 ? 'morgen' : `${weekday(t.date)} ${fmtShort(t.date)}`;
  return `<button class="row" data-t="${esc(t.key)}"><span class="row-icon">${termIcon(t)}</span>
    <span class="row-main"><b>${esc(t.title)}</b>${a ? ` · ${esc(a.name || '')} ${omHtml(a.om)}` : ''}
    <small>${when}${t.kind === 'belegung' ? '<br>' : ' · '}${esc(t.detail)}</small></span><span class="row-go">›</span></button>`;
}

function termIcon(t) {
  return { belegung: '💉', 'neu-belegen': '💉', brunst: '💗', tu: '🔍', 'kalb-vor': '🐣', kalbung: '🐣', kastration: '✂️', wartezeit: '⛔', termin: '📌', schlachtung: '🚚', 'schlacht-vor': '🚚', 'schlacht-planen': '🗓', 'zwei-kaelber': '👥', zahlung: '💶' }[t.kind] || '📅';
}

function currentTermine() {
  const all = allTermine();
  return { all, ...termineInRange(all, doneTermine, termRange) };
}

function viewTermine() {
  setTitle('Termine');
  const today = todayIso();
  const { all, overdue, list } = currentTermine();
  // Liste nach Tagen gruppieren
  const groups = {};
  list.forEach(t => { (groups[t.date] = groups[t.date] || []).push(t); });
  const dayHead = d => { const diff = daysBetween(today, d); return `${diff === 0 ? 'Heute, ' : diff === 1 ? 'Morgen, ' : ''}${weekday(d)} ${fmtDate(d)}`; };
  main().innerHTML = `
    ${tuDueCows().length ? `<a class="btn btn-primary btn-block" href="#/sammeltu">🔍 TU eintragen (${tuDueCows().length} ${tuDueCows().length === 1 ? 'Kuh' : 'Kühe'})</a>` : ''}
    <div class="chips">${Object.entries(RANGE_LABEL).map(([k, l]) => `<button class="chip ${termRange === k ? 'on' : ''}" data-range="${k}">${l}</button>`).join('')}</div>
    ${overdue.length ? `<h3 class="sec warn-text">Überfällig / noch offen (${overdue.length})</h3><div class="list">${overdue.map(t => terminRowHtml(t, today)).join('')}</div>` : ''}
    ${Object.keys(groups).length ? Object.entries(groups).map(([d, l]) => `<h3 class="sec">${dayHead(d)}</h3><div class="list">${l.map(t => terminRowHtml(t, today)).join('')}</div>`).join('')
      : `<p class="muted">${termRange === 'heute' ? 'Heute steht nichts an.' : 'In diesem Zeitraum steht nichts an.'}</p>`}
    <div class="btn-row"><button class="btn" id="t-pdf">📄 Als PDF</button><a class="btn" href="#/kalbeliste">🐣 Kalbeliste</a><a class="btn" href="#/schlachtplan">🚚 Schlachtplanung</a></div>
    <p class="muted small">Termine entstehen von selbst aus Kalbungen, Belegungen, TUs, Behandlungen, Kälbern und offenen Futter-Zahlungen. Abstände unter Mehr → Einstellungen.</p>
    <button class="fab" id="add-term" aria-label="Eigenen Termin anlegen">＋</button>`;
  $$('[data-range]').forEach(c => c.addEventListener('click', () => { termRange = c.dataset.range; viewTermine(); }));
  $$('[data-t]').forEach(b => b.addEventListener('click', () => openTermin(all.find(t => t.key === b.dataset.t))));
  $('#t-pdf').addEventListener('click', () => termPdf(overdue, list));
  $('#add-term').addEventListener('click', () => editEvent({ type: 'termin', animalId: '' }, () => viewTermine()));
}

function openTermin(t) {
  if (!t) return;
  const a = t.animalId ? byId[t.animalId] : null;
  modal(`<h2>${termIcon(t)} ${esc(t.title)}</h2>
    <p>${a ? `<b>${esc(a.name || '')}</b> ${omHtml(a.om)}<br>` : ''}${fmtDate(t.date)} · ${esc(t.detail)}</p>
    <div class="form">
      ${t.kind === 'schlacht-planen' && a && planOf(a).proposal ? `<button class="btn btn-primary btn-block" id="t-take">✓ Vorschlag übernehmen: ${tagText(planOf(a).proposal)}</button>` : ''}
      ${t.action ? `<button class="btn ${t.kind === 'schlacht-planen' ? '' : 'btn-primary'} btn-block" id="t-do">${ACTION_LABEL[t.action]}</button>` : ''}
      ${t.eventId ? '<button class="btn btn-block" id="t-edit">Termin bearbeiten</button>' : ''}
      ${a ? '<button class="btn btn-block" id="t-animal">Zum Tier</button>' : ''}
      ${t.kind === 'kastration' ? '<button class="btn btn-block" id="t-nok">Kastration entfällt</button>' : ''}
      <button class="btn btn-block" id="t-done">✓ Erledigt, ausblenden</button>
      <button class="btn btn-block" data-close="">Schließen</button>
    </div>`, (wrap, close) => {
    const back = () => route();
    if ($('#t-take', wrap)) $('#t-take', wrap).addEventListener('click', () => { close(); takeVorschlag(a, planOf(a).proposal, '', back); });
    if ($('#t-do', wrap)) $('#t-do', wrap).addEventListener('click', () => {
      close();
      if (t.action === 'futter') location.hash = '#/futter';
      else if (t.action === 'schlachtplan') location.hash = '#/schlachtplan';
      else if (t.action === 'abgang') editAbgang(a);
      else editEvent({ animalId: t.animalId, type: t.action }, back);
    });
    if ($('#t-edit', wrap)) $('#t-edit', wrap).addEventListener('click', () => { close(); editEvent(events.find(e => e.id === t.eventId), back); });
    if ($('#t-animal', wrap)) $('#t-animal', wrap).addEventListener('click', () => { close(); location.hash = '#/tier/' + encodeURIComponent(a.id); });
    if ($('#t-nok', wrap)) $('#t-nok', wrap).addEventListener('click', async () => {
      a.keineKastration = true;
      await saveAnimal(a, 'Kastration entfällt');
      close();
      toast('Kastration entfällt');
      back();
    });
    $('#t-done', wrap).addEventListener('click', async () => {
      if (t.eventId) {
        const e = events.find(x => x.id === t.eventId);
        e.erledigt = true; e.updated = Date.now();
        await db.put('events', e);
      } else {
        // alte Einträge (älter als 1 Jahr) aufräumen
        const limit = addDays(todayIso(), -365);
        Object.keys(doneTermine).forEach(k => { if ((k.split(':')[2] || '') < limit) delete doneTermine[k]; });
        doneTermine[t.key] = Date.now();
        await db.setMeta('termineErledigt', doneTermine);
      }
      await reload();
      close();
      toast('Erledigt');
      back();
    });
  });
}

function terminPdfRow(t) {
  const a = t.animalId ? byId[t.animalId] : null;
  return [`${weekday(t.date)} ${fmtDate(t.date)}`, a ? shortOm(a.om) : '', a ? a.name || '' : '', t.title, t.detail];
}

async function termPdf(overdue, list) {
  if (!window.jspdf) { toast('PDF-Baustein fehlt. App einmal mit Internet öffnen.'); return; }
  const today = todayIso();
  const end = { heute: today, morgen: addDays(today, 1), woche: addDays(today, 7), monat: addDays(today, 30) }[termRange];
  const head = ['Datum', 'Nr.', 'Name', 'Termin', 'Hinweis'];
  const sections = [];
  if (overdue.length) sections.push({ title: 'Überfällig / noch offen', head, body: overdue.map(terminPdfRow) });
  sections.push({ title: termRange === 'heute' ? 'Heute' : termRange === 'morgen' ? 'Morgen' : `${fmtDate(today)} bis ${fmtDate(end)}`, head,
    body: list.length ? list.map(terminPdfRow) : [['', '', '', 'keine Termine', '']] });
  const blob = buildTablePdf({ title: `Terminvorschau ${RANGE_LABEL[termRange]}`, subtitle: `Stand ${fmtDate(today)}`, sections });
  const file = new File([blob], `Termine-${today}.pdf`, { type: 'application/pdf' });
  const r = await shareOrDownload(file, 'Terminvorschau');
  if (r === 'downloaded') toast('PDF gespeichert (Downloads)');
}

// ---------- Sammel-TU: nach dem Tierarztbesuch mehrere Kühe auf einmal ----------
// Fällig: belegt, noch keine TU, Belegung mindestens 30 Tage her
function tuDueCows(today = todayIso()) {
  return cowsActive().map(c => ({ c, st: stateOf(c) }))
    .filter(x => x.st.status === 'belegt' && daysBetween(x.st.lastBel.date, today) >= TU_MIN_TAGE)
    .sort((x, y) => x.st.lastBel.date.localeCompare(y.st.lastBel.date));
}

function viewSammelTu() {
  setTitle('TU eintragen');
  const list = tuDueCows();
  const choice = {};
  main().innerHTML = `
    <a class="back" href="#/termine">‹ Termine</a>
    ${list.length ? `<div class="card form">
      <label>Datum der Untersuchung<input type="date" id="tu-date" value="${todayIso()}"></label>
      <p class="muted small">Bei jeder untersuchten Kuh „trächtig“ oder „leer“ antippen. Kühe ohne Auswahl bleiben offen.</p></div>
    <div class="list">${list.map(({ c, st }) => `<div class="card tu-row">
      <div><b>${esc(c.name || '')}</b> ${omHtml(c.om)}</div>
      <small class="muted">belegt ${fmtDate(st.lastBel.date)} (Tag ${daysBetween(st.lastBel.date, todayIso())})${st.expectedCalving ? ' · Soll-Kalbung ' + fmtDate(st.expectedCalving) : ''}</small>
      <div class="seg seg-text" data-cow="${esc(c.id)}">
        <button type="button" data-v="positiv">trächtig</button>
        <button type="button" data-v="negativ">leer</button>
        <button type="button" data-v="" class="on">–</button></div></div>`).join('')}</div>
    <div class="btn-row sticky"><a class="btn" href="#/termine">Abbrechen</a><button class="btn btn-primary" id="tu-save">Speichern</button></div>`
    : '<p class="muted">Gerade ist bei keiner Kuh eine TU fällig. Fällig ist sie ab Tag 30 nach der Belegung.</p>'}`;
  $$('.tu-row .seg').forEach(seg => $$('button', seg).forEach(b => b.addEventListener('click', () => {
    $$('button', seg).forEach(x => x.classList.toggle('on', x === b));
    choice[seg.dataset.cow] = b.dataset.v;
  })));
  if (!$('#tu-save')) return;
  $('#tu-save').addEventListener('click', async () => {
    const date = $('#tu-date').value || todayIso();
    const picked = list.filter(({ c }) => choice[c.id]);
    if (!picked.length) { toast('Bitte bei mindestens einer Kuh „trächtig“ oder „leer“ antippen.'); return; }
    const tooEarly = picked.filter(({ st }) => daysBetween(st.lastBel.date, date) < TU_MIN_TAGE);
    if (tooEarly.length) {
      toast(`Zu früh für eine TU (unter ${TU_MIN_TAGE} Tagen nach Belegung): ${tooEarly.map(({ c }) => c.name || shortOm(c.om)).join(', ')}`);
      return;
    }
    const now = Date.now();
    for (const { c } of picked) {
      const ev = { id: db.newId(), animalId: c.id, type: 'tu', date, result: choice[c.id], note: '', created: now, updated: now };
      await db.put('events', ev);
      await db.journal('ereignis', 'events', ev.id, c.id, eventTitle(ev));
    }
    await reload();
    requestPersist();
    const pos = picked.filter(({ c }) => choice[c.id] === 'positiv').length;
    toast(`TU gespeichert: ${pos} trächtig, ${picked.length - pos} leer`);
    location.hash = '#/termine';
  });
}

// ---------- Gebuchte Behandlungen umstellen: Tierarzt oder Eigenbehandlung (ab v4.1.0) ----------
// Früher gab es die Art „Tierarzt-Behandlung“. Sie wird zu „Tierarzt“ + Art „Medikament“ vorgeschlagen,
// bei allen anderen Behandlungen wählt Michael Tierarzt oder Eigenbehandlung selbst.
function viewBehandlungenNachtragen() {
  setTitle('Behandlungen umstellen');
  const list = events.filter(behandlungOffen).sort((x, y) => (x.date || '').localeCompare(y.date || ''));
  const pick = {};
  list.forEach(e => { pick[e.id] = { durch: BEHANDLUNG_DURCH[e.durch] ? e.durch : (e.art === 'Tierarzt-Behandlung' ? 'tierarzt' : ''),
    art: BEHANDLUNG_ARTEN.includes(e.art) ? e.art : 'Medikament' }; });
  const opt = (v, cur) => `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(v)}</option>`;
  main().innerHTML = `
    <a class="back" href="#/tiere">‹ Tiere</a>
    ${list.length ? `<div class="card"><p class="small">Bei jeder Behandlung <b>Tierarzt</b> oder <b>Eigenbehandlung</b> antippen und die Art prüfen. Die frühere Art „Tierarzt-Behandlung“ ist schon auf „Tierarzt“ gestellt. Behandlungen ohne Auswahl bleiben offen.</p></div>
    <div class="list">${list.map(e => { const a = byId[e.animalId]; const p = pick[e.id]; return `<div class="card tu-row" data-ev="${esc(e.id)}">
      <div><b>${esc(a ? a.name || shortOm(a.om) : 'Tier unbekannt')}</b> ${a ? omHtml(a.om) : ''}</div>
      <small class="muted">${fmtDate(e.date)} · bisher: ${esc(e.art || 'Behandlung')}${e.mittel ? ' · ' + esc(e.mittel) : ''}${Number(e.wartezeit) > 0 ? ` · Wartezeit ${e.wartezeit} T.` : ''}${e.note ? ' · ' + esc(e.note) : ''}</small>
      <div class="seg seg-text">${Object.entries(BEHANDLUNG_DURCH).map(([v, l]) => `<button type="button" data-v="${v}" class="${p.durch === v ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="form"><label>Art<select data-art>${BEHANDLUNG_ARTEN.map(v => opt(v, p.art)).join('')}</select></label></div></div>`; }).join('')}</div>
    <div class="btn-row sticky"><a class="btn" href="#/tiere">Abbrechen</a><button class="btn btn-primary" id="beh-save">Speichern</button></div>`
    : '<p class="muted">Alle Behandlungen haben schon Tierarzt oder Eigenbehandlung.</p>'}`;
  $$('[data-ev]').forEach(row => {
    const p = pick[row.dataset.ev];
    $$('.seg button', row).forEach(b => b.addEventListener('click', () => {
      $$('.seg button', row).forEach(x => x.classList.toggle('on', x === b));
      p.durch = b.dataset.v;
    }));
    $('[data-art]', row).addEventListener('change', ev => { p.art = ev.target.value; });
  });
  if (!$('#beh-save')) return;
  $('#beh-save').addEventListener('click', async () => {
    const done = list.filter(e => pick[e.id].durch);
    if (!done.length) { toast('Bitte bei mindestens einer Behandlung Tierarzt oder Eigenbehandlung antippen.'); return; }
    const now = Date.now();
    for (const e of done) {
      const obj = { ...e, durch: pick[e.id].durch, art: pick[e.id].art, updated: now };
      await db.put('events', obj);
      await db.journal('ereignis', 'events', obj.id, obj.animalId || null, eventTitle(obj) + ' (geändert)');
    }
    await reload();
    requestPersist();
    const rest = list.length - done.length;
    toast(`${done.length} ${done.length === 1 ? 'Behandlung' : 'Behandlungen'} umgestellt${rest ? `, ${rest} noch offen` : ''}`);
    location.hash = rest ? '#/behandlungen' : '#/tiere';
    if (rest) viewBehandlungenNachtragen();
  });
}

// ---------- Kalbeliste und Fruchtbarkeit ----------
function kalbelisteData() {
  const rows = cowsActive().map(c => ({ c, st: stateOf(c), kalb: currentCalf(c) }));
  const mit = rows.filter(r => r.st.expectedCalving).sort((x, y) => x.st.expectedCalving.localeCompare(y.st.expectedCalving));
  const ohne = rows.filter(r => !r.st.expectedCalving).sort((x, y) => (x.st.lastCalving || '').localeCompare(y.st.lastCalving || ''));
  const allZkz = rows.flatMap(r => r.st.zkz);
  const lastZkz = rows.map(r => r.st.zkzLast).filter(x => x !== null);
  const vers = rows.flatMap(r => r.st.versuche);
  return {
    mit, ohne,
    herd: {
      zkzAvg: allZkz.length ? Math.round(allZkz.reduce((s, x) => s + x, 0) / allZkz.length) : null,
      zkzLastAvg: lastZkz.length ? Math.round(lastZkz.reduce((s, x) => s + x, 0) / lastZkz.length) : null,
      versAvg: vers.length ? vers.reduce((s, x) => s + x, 0) / vers.length : null,
      count: { traechtig: rows.filter(r => r.st.status === 'traechtig').length, belegt: rows.filter(r => r.st.status === 'belegt').length,
        offen: rows.filter(r => r.st.status === 'offen' && !r.c.keineBelegung).length,
        ende: rows.filter(r => r.c.keineBelegung).length }
    }
  };
}

function viewKalbeliste() {
  setTitle('Kalbeliste');
  const { mit, ohne, herd } = kalbelisteData();
  const calfTxt = k => k ? `${esc(k.name || shortOm(k.om))}${k.damType === 'amme' ? ' (Amme)' : ''}` : '–';
  const row = ({ c, st, kalb }) => `<a class="row" href="#/tier/${encodeURIComponent(c.id)}"><span class="row-icon">🐄</span>
    <span class="row-main"><b>${esc(c.name || '')}</b> ${omHtml(c.om)} ${cowStatusBadge(c)}
    <small>${st.expectedCalving ? `Kalbung ${sollHtml(st)} · belegt ${fmtDate(st.lastBel.date)}`
      : st.lastCalving ? `letzte Kalbung ${fmtDate(st.lastCalving)}` : 'keine Kalbung erfasst'}
      · Kalb: ${calfTxt(kalb)}${st.zkzLast !== null ? ` · ZKZ ${st.zkzLast} T.` : ''}</small></span><span class="row-go">›</span></a>`;
  main().innerHTML = `
    <a class="back" href="#/termine">‹ Termine</a>
    <div class="card"><h3>Herde</h3><dl class="facts">
      <dt>Trächtig (TU positiv)</dt><dd><b class="soll-ok">${herd.count.traechtig}</b></dd>
      <dt>Belegt, TU offen</dt><dd><b class="soll-open">${herd.count.belegt}</b></dd>
      <dt>Nicht belegt</dt><dd><b>${herd.count.offen}</b></dd>
      ${herd.count.ende ? `<dt>Wird nicht mehr belegt</dt><dd><b class="ende-text">${herd.count.ende}</b></dd>` : ''}
      <dt>Ø Zwischenkalbezeit</dt><dd>${herd.zkzLastAvg !== null ? `<b>${herd.zkzLastAvg} Tage</b> (letzte je Kuh)` : '–'}${herd.zkzAvg !== null && herd.zkzAvg !== herd.zkzLastAvg ? `, alle: ${herd.zkzAvg} Tage` : ''}</dd>
      <dt>Ø Belegungen je Trächtigkeit</dt><dd>${herd.versAvg !== null ? herd.versAvg.toFixed(1).replace('.', ',') : '–'}</dd>
    </dl><p class="muted small">Ziel: ${settings.zielZkz} Tage. Die Zwischenkalbezeit rechnet die App aus den Kalbungen und den Geburtsdaten der Kälber.</p></div>
    <h3 class="sec">Erwartete Kalbungen (${mit.length})</h3>
    <div class="list">${mit.map(row).join('') || '<p class="muted">Noch keine Belegung erfasst.</p>'}</div>
    ${ohne.length ? `<h3 class="sec">Noch nicht trächtig (${ohne.length})</h3><div class="list">${ohne.map(row).join('')}</div>` : ''}
    <div class="btn-row"><button class="btn" id="k-pdf">📄 Kalbeliste als PDF</button></div>`;
  $('#k-pdf').addEventListener('click', async () => {
    if (!window.jspdf) { toast('PDF-Baustein fehlt. App einmal mit Internet öffnen.'); return; }
    const pr = ({ c, st, kalb }) => [shortOm(c.om), c.name || '', st.lastBel ? fmtDate(st.lastBel.date) : '',
      st.expectedCalving ? sollCell(st) : '', STATUS_TEXT[st.status] + (st.vorlaeufig ? ' (TU offen)' : ''),
      kalb ? (kalb.name || shortOm(kalb.om)) + (kalb.damType === 'amme' ? ' (Amme)' : '') : '–', st.zkzLast !== null ? String(st.zkzLast) : ''];
    const head = ['Nr.', 'Name', 'Belegt', 'Soll-Kalbung', 'Stand', 'Kalb (geht vorher ab)', 'ZKZ'];
    const sections = [{ title: 'Erwartete Kalbungen', head, body: mit.length ? mit.map(pr) : [['', '', '', '', 'keine', '', '']] }];
    if (ohne.length) sections.push({ title: 'Noch nicht trächtig', head, body: ohne.map(pr) });
    const blob = buildTablePdf({ title: 'Kalbeliste', subtitle: `Stand ${fmtDate(todayIso())} · Ø ZKZ ${herd.zkzLastAvg ?? '–'} Tage`, sections });
    const r = await shareOrDownload(new File([blob], `Kalbeliste-${todayIso()}.pdf`, { type: 'application/pdf' }), 'Kalbeliste');
    if (r === 'downloaded') toast('PDF gespeichert (Downloads)');
  });
}

// PDF-Zelle für das Soll-Kalbedatum: rot bis zur positiven TU, danach grün
function sollCell(st) {
  return { content: fmtDate(st.expectedCalving), styles: { textColor: st.status === 'traechtig' ? [46, 110, 58] : [179, 38, 30], fontStyle: 'bold' } };
}

// Nächster Termin eines Tieres (für die Tierliste)
function nextTerminOf(animalId, all) {
  const today = todayIso();
  const t = all.find(x => x.animalId === animalId && x.kind !== 'wartezeit' && x.kind !== 'schlachtung' && !doneTermine[x.key] && (x.date >= today || x.open));
  return t ? `${t.title.replace('Trächtigkeitsuntersuchung', 'TU')} ${fmtShort(t.date)}` : '';
}

// ==================== Etappe 3: Schlachtplanung, Abrechnung, Archiv-Export ====================

function schlachtCtx() {
  return { byId, events, set: settings, today: todayIso(), stateOf, calvesOf };
}

function planOf(k) {
  return planCalf(k, schlachtCtx());
}

const tagText = d => `${weekday(d)} ${fmtDate(d)} (${kwText(d)})`;
const kwDate = d => `${fmtDate(d)} (${kwText(d)})`;
const devText = n => n === 0 ? 'genau am Zieltermin' : `${Math.abs(n)} ${Math.abs(n) === 1 ? 'Tag' : 'Tage'} ${n > 0 ? 'nach' : 'vor'} dem Zieltermin`;

// Mehrere Kälber an der Mutter / Amme dieses Kalbes, noch keines mit Termin?
function zwillingHinweis(k) {
  const m = k.damId ? byId[k.damId] : null;
  if (!m || m.status === 'archiv') return '';
  const kids = calvesOf(m);
  if (kids.length < 2 || kids.some(x => x.schlachtDatum)) return '';
  return `${kids.length} Kälber bei ${m.name || shortOm(m.om)}: Eines geht meist mit 2–3 Monaten früher weg (je nach Kondition). Dafür ist jeder Wochentag möglich – „Anderen Tag wählen“.`;
}

// Vorschlag auf der Karteikarte eines Kalbes ohne Termin
function vorschlagHtml(k) {
  const p = planOf(k);
  if (!p.proposal) return `<p class="muted">Noch kein Schlachttermin. ${esc(p.basisText || '')}</p>`;
  const w = [...p.warnings, ...datumWarnungen(k, p.proposal, schlachtCtx())];
  const zw = zwillingHinweis(k);
  const mHint = schlachtWarnings(k, p.proposal).filter(x => x.animalId);
  return `<p>Vorschlag: <b>${tagText(p.proposal)}</b> <span class="muted">(Alter dann ${ageText(k.birth, p.proposal)})</span>
      ${p.vorlaeufig ? badge('vorläufig', 'b-warn') : ''}</p>
    <p class="muted small">${esc(p.basisText)}.<br>${p.basis === 'alter' ? 'Spätester Vorschlag vor dem 1. Geburtstag' : `Zieltermin ${fmtDate(p.ideal)} (6 Wochen vor der Kalbung), gut von ${fmtDate(p.von)} bis ${fmtDate(p.bis)}`}.<br>1. Geburtstag: ${fmtDate(p.geburtstag)}</p>
    ${w.length ? `<div class="card stop">${w.map(x => `<div class="warn-item"><b>⚠ ${esc(x)}</b></div>`).join('')}</div>` : ''}
    ${mHint.length ? warnListHtml(mHint) : ''}
    ${zw ? `<div class="card warn small">👥 ${esc(zw)}</div>` : ''}`;
}

// Ein Tipp übernimmt den Vorschlag
async function takeVorschlag(k, date, notiz, after) {
  if (!k || !date) return;
  k.schlachtDatum = date;
  k.schlachtNotiz = notiz || k.schlachtNotiz || '';
  await saveAnimal(k, `Schlachttermin ${kwDate(date)}`);
  toast(`Schlachttermin ${tagText(date)} gespeichert – bitte auch in der RZapp anmelden`);
  after && after();
}

// Hinweis auf die Kälber, wenn die Kuh nicht mehr belegt wird oder einen Schlachttermin bekommt
function kalbHinweis(cow, grund) {
  const kids = calvesOf(cow);
  if (!kids.length) return Promise.resolve();
  return modal(`<h2>👥 Kalb beachten</h2><p>${esc(grund)}</p>
    <div class="list">${kids.map(k => `<a class="row" href="#/tier/${encodeURIComponent(k.id)}">${sexIcon(k)}
      <span class="row-main"><b>${esc(k.name || '(ohne Name)')}</b> ${omHtml(k.om)}${k.damType === 'amme' ? ' ' + badge('Ammenkalb', 'b-amme') : ''}
      <small>${k.schlachtDatum ? `Schlachttermin ${tagText(k.schlachtDatum)}` : '<b class="warn-text">noch kein Schlachttermin</b>'}</small></span><span class="row-go">›</span></a>`).join('')}</div>
    <div class="btn-row"><button class="btn btn-primary" data-close="">OK</button></div>`, wrap => {
    $$('a.row', wrap).forEach(x => x.addEventListener('click', () => closeAllModals()));
  });
}

// ---------- Schlachtplanung ----------
function viewSchlachtplan() {
  setTitle('Schlachtplanung');
  const ctx = schlachtCtx();
  const act = active();
  const calves = act.filter(a => a.role === 'kalb');
  const open = calves.filter(k => !k.schlachtDatum).map(k => planCalf(k, ctx)).sort((x, y) => (x.proposal || '9').localeCompare(y.proposal || '9'));
  const booked = act.filter(a => a.schlachtDatum).sort((x, y) => x.schlachtDatum.localeCompare(y.schlachtDatum));
  // Kälber einer Kuh mit zwei Kälbern (noch keines vergeben) bleiben aus dem Sammeltransport, eines geht ohnehin früher
  const twinIds = new Set(mehrereKaelber(cowsActive(), ctx).filter(g => !g.erledigt).flatMap(g => g.kids.map(k => k.id)));
  const groups = sammelVorschlaege(open.filter(p => p.basis !== 'ohne' && !twinIds.has(p.calf.id)), booked.filter(a => a.schlachtDatum > todayIso()).map(a => ({ date: a.schlachtDatum, animal: a })), ctx);
  const twins = mehrereKaelber(cowsActive(), ctx).filter(g => !g.erledigt);
  const nm = a => `<b>${esc(a.name || '(ohne Name)')}</b> ${omHtml(a.om)}`;
  const groupHtml = (g, i) => `<div class="card">
    <h3>🚚 ${tagText(g.date)} – ${g.members.length + g.booked.length} Tiere gemeinsam</h3>
    ${g.booked.map(a => `<p class="small">✓ ${nm(a)} <span class="muted">schon vergeben</span></p>`).join('')}
    ${g.members.map(m => `<p class="small">${nm(m.plan.calf)} <span class="muted">· ${devText(m.dev)}${m.devVorschlag ? ` · statt ${fmtShort(m.plan.proposal)} (${kwText(m.plan.proposal)})` : ''}</span></p>`).join('')}
    ${[...new Set(g.members.flatMap(m => datumWarnungen(m.plan.calf, g.date, ctx)))].map(x => `<p class="small warn-text">⚠ ${esc(x)}</p>`).join('')}
    <button class="btn btn-primary btn-block" data-group="${i}">✓ ${g.members.length === 1 ? 'Übernehmen' : `Alle ${g.members.length} übernehmen`}</button></div>`;
  const openRow = p => {
    const k = p.calf;
    const w = p.proposal ? [...p.warnings, ...datumWarnungen(k, p.proposal, ctx)] : p.warnings;
    return `<div class="card">
      <div>${sexIcon(k)}${nm(k)}${k.damType === 'amme' ? ' ' + badge('Ammenkalb', 'b-amme') : ''} ${p.vorlaeufig ? badge('vorläufig', 'b-warn') : ''}</div>
      ${p.proposal ? `<p>Vorschlag <b>${tagText(p.proposal)}</b> <span class="muted">(Alter dann ${ageText(k.birth, p.proposal)})</span></p>` : `<p class="muted">Noch kein Vorschlag.</p>`}
      <p class="muted small">${esc(p.basisText || '')}${p.ideal && p.basis !== 'alter' ? ` · Zieltermin ${fmtDate(p.ideal)}` : ''}${p.geburtstag ? ` · 1. Geburtstag ${fmtDate(p.geburtstag)}` : ''}</p>
      ${w.map(x => `<p class="small warn-text">⚠ ${esc(x)}</p>`).join('')}
      <div class="btn-row">${p.proposal ? `<button class="btn btn-primary" data-take="${esc(k.id)}">✓ Übernehmen</button>` : ''}<button class="btn" data-other="${esc(k.id)}">Anderer Tag</button></div></div>`;
  };
  const bookedRow = a => {
    const w = schlachtWarnings(a, a.schlachtDatum);
    return `<a class="row" href="#/tier/${encodeURIComponent(a.id)}">${a.role === 'kuh' ? '<span class="row-icon">🐄</span>' : sexIcon(a)}
      <span class="row-main">${nm(a)}<small>${tagText(a.schlachtDatum)}${a.birth && a.role === 'kalb' ? ` · Alter dann ${ageText(a.birth, a.schlachtDatum)}` : ''}${a.schlachtNotiz ? ' · ' + esc(a.schlachtNotiz) : ''}</small>
      ${w.map(x => `<small class="warn-text">⚠ ${esc(x.text)}</small>`).join('')}</span><span class="row-go">›</span></a>`;
  };
  main().innerHTML = `
    <a class="back" href="#/termine">‹ Termine</a>
    <p class="muted small">Ziel: Kalb 6 Wochen vor der nächsten Kalbung der Mutter weg (±2 Wochen), Vorschläge immer ${wochentagName(settings.schlachtWochentag)}s und mindestens ${settings.schlachtPuffer} Tage vor dem 1. Geburtstag. Jeder Vorschlag lässt sich übersteuern.</p>
    ${groups.length ? `<h3 class="sec">Sammeltransport (${groups.length})</h3>${groups.map(groupHtml).join('')}` : ''}
    ${twins.length ? `<h3 class="sec">Zwei Kälber bei einer Kuh</h3>${twins.map(g => `<div class="card warn">
      <p>👥 <b>${esc(g.cow.name || shortOm(g.cow.om))}</b> hat ${g.kids.length} Kälber. Eines geht meist mit 2–3 Monaten früher weg, jeder Wochentag möglich.</p>
      <div class="btn-row">${g.kids.map(k => `<button class="btn" data-other="${esc(k.id)}">Termin für ${esc(k.name || shortOm(k.om))}</button>`).join('')}</div></div>`).join('')}` : ''}
    <h3 class="sec">Noch ohne Termin (${open.length})</h3>
    ${open.map(openRow).join('') || '<p class="muted">Alle Kälber haben einen Schlachttermin.</p>'}
    <h3 class="sec">Vergebene Termine (${booked.length})</h3>
    <div class="list">${booked.map(bookedRow).join('') || '<p class="muted">Noch keine.</p>'}</div>
    <div class="btn-row"><button class="btn" id="sp-pdf">📄 Als PDF</button></div>`;
  const back = () => viewSchlachtplan();
  $$('[data-take]').forEach(b => b.addEventListener('click', () => { const k = byId[b.dataset.take]; takeVorschlag(k, planOf(k).proposal, '', back); }));
  $$('[data-other]').forEach(b => b.addEventListener('click', () => editSchlacht(byId[b.dataset.other], back)));
  $$('[data-group]').forEach(b => b.addEventListener('click', async () => {
    const g = groups[Number(b.dataset.group)];
    for (const m of g.members) {
      m.plan.calf.schlachtDatum = g.date;
      m.plan.calf.schlachtNotiz = m.plan.calf.schlachtNotiz || 'Sammeltransport';
      await saveAnimal(m.plan.calf, `Schlachttermin ${fmtDate(g.date)} (Sammeltransport)`);
    }
    toast(`${g.members.length} ${g.members.length === 1 ? 'Termin' : 'Termine'} am ${tagText(g.date)} gespeichert – bitte auch in der RZapp anmelden`);
    back();
  }));
  $('#sp-pdf').addEventListener('click', async () => {
    if (!window.jspdf) { toast('PDF-Baustein fehlt. App einmal mit Internet öffnen.'); return; }
    const sections = [];
    sections.push({ title: 'Vergebene Termine', head: ['Datum', 'Nr.', 'Name', 'Alter dann', 'Hinweis'],
      body: booked.length ? booked.map(a => [tagText(a.schlachtDatum), shortOm(a.om), a.name || '', a.birth && a.role === 'kalb' ? ageText(a.birth, a.schlachtDatum) : 'Kuh',
        schlachtWarnings(a, a.schlachtDatum).map(x => x.text).join(' ') || a.schlachtNotiz || '']) : [['', '', '', '', 'keine']] });
    sections.push({ title: 'Vorschläge (noch nicht vergeben)', head: ['Vorschlag', 'Nr.', 'Name', 'Alter dann', 'Grundlage'],
      body: open.length ? open.map(p => [p.proposal ? tagText(p.proposal) : '–', shortOm(p.calf.om), p.calf.name || '', p.proposal ? ageText(p.calf.birth, p.proposal) : '',
        (p.basisText || '') + (p.vorlaeufig ? ' (vorläufig)' : '')]) : [['', '', '', '', 'keine']] });
    if (groups.length) sections.push({ title: 'Sammeltransport-Vorschläge', head: ['Datum', 'Tiere'],
      body: groups.map(g => [tagText(g.date), [...g.booked.map(a => (a.name || shortOm(a.om)) + ' (vergeben)'), ...g.members.map(m => m.plan.calf.name || shortOm(m.plan.calf.om))].join(', ')]) });
    const blob = buildTablePdf({ title: 'Schlachtplanung', subtitle: `Stand ${fmtDate(todayIso())}`, sections });
    const r = await shareOrDownload(new File([blob], `Schlachtplanung-${todayIso()}.pdf`, { type: 'application/pdf' }), 'Schlachtplanung');
    if (r === 'downloaded') toast('PDF gespeichert (Downloads)');
  });
}

// ---------- Schlachtabrechnung einlesen ----------
let abrState = null;

function viewAbrechnung() {
  setTitle('Schlachtabrechnung');
  const st = abrState;
  if (!st) {
    main().innerHTML = `
      <a class="back" href="#/archiv">‹ Archiv</a>
      <div class="card"><p>Die Abrechnung („Gutschrift - Schlachttiere“) als PDF aus dem Portal laden und hier auswählen, oder in der Download-Liste antippen und über „Teilen“ an den Herdenmanager schicken.</p>
      <p class="muted small">Die App liest Ohrmarke, Kategorie, Gewicht, Handels- und Fettklasse, Preis und Wert aus und hängt die PDF an jedes Tier. Die Tiere kommen als „Schlachtung“ ins Archiv. Alles bleibt am Handy.</p>
      <button class="btn btn-primary btn-block" id="ab-pick">📄 PDF auswählen</button></div>
      <p class="muted small">Ohne PDF (z. B. privater Händler): beim Tier „Abgang eintragen“ und die Werte von Hand eingeben.</p>`;
    $('#ab-pick').addEventListener('click', async () => { const f = await pickFile('application/pdf,.pdf'); if (f) loadAbrechnung(f); });
    return;
  }
  const { res } = st;
  // Auswahl: alle Tiere außer Kühen im Bestand, Kälber zuerst (auch im Archiv)
  const choices = animals.filter(a => !(a.role === 'kuh' && a.status !== 'archiv'))
    .sort((x, y) => (x.role === 'kalb' ? 0 : 1) - (y.role === 'kalb' ? 0 : 1) || (x.name || x.om).localeCompare(y.name || y.om, 'de'));
  const rows = res.tiere.map((t, i) => {
    const neu = st.match[i] === 'neu';
    const a = st.match[i] && !neu ? byId[st.match[i]] : null;
    const dup = a && a.abgang && a.abgang.schlacht && a.abgang.schlacht.nummer && a.abgang.schlacht.nummer === res.nummer;
    return `<div class="imp">
      <label class="check"><input type="checkbox" data-i="${i}" ${(a || neu) && st.sel[i] ? 'checked' : ''} ${a || neu ? '' : 'disabled'}>
      <span>Abrechnung: ${omHtml(t.om)} <span class="muted small">${esc(t.om)}</span>
      <small>${esc(t.kategorie)}${t.geb ? ' · geb. ' + fmtDate(t.geb) : ''}</small>
      <small>${schlachtKurz(t)}</small></span></label>
      <label class="inline">Tier<select data-m="${i}"><option value="">– Tier wählen –</option><option value="neu" ${st.match[i] === 'neu' ? 'selected' : ''}>➕ Neu im Archiv anlegen (${esc(shortOm(t.om))})</option>${choices.map(c => `<option value="${esc(c.id)}" ${a && a.id === c.id ? 'selected' : ''}>${esc(animalLabel(c))}${c.status === 'archiv' ? ' (Archiv)' : ''}${c.birth ? ' · geb. ' + fmtDate(c.birth) : ''}</option>`).join('')}</select></label>
      ${a && a.om !== t.om ? `<small class="warn-text">Ohrmarke weicht ab: in der App ${esc(a.om)}. Bitte prüfen.</small>` : ''}
      ${a && a.status === 'archiv' ? `<small class="warn-text">Steht schon im Archiv (${esc(a.abgang ? a.abgang.art : '')}) – die Daten werden ergänzt.</small>` : ''}
      ${dup ? '<small class="warn-text">Diese Gutschrift ist bei dem Tier schon eingetragen.</small>' : ''}
      ${neu ? `<small>Wird als ${{ M: 'männliches ', W: 'weibliches ' }[sexAusKategorie(t.kategorie)] || ''}Kalb mit Ohrmarke ${esc(t.om)}${t.geb ? ', geb. ' + fmtDate(t.geb) : ''} direkt im Archiv angelegt. Name, Mutter/Amme danach in der Karteikarte ergänzen.</small>` : ''}
      ${a || neu ? '' : '<small class="warn-text">Diese Ohrmarke wurde in der App nicht gefunden. Bitte das Tier auswählen oder „Neu im Archiv anlegen“.</small>'}</div>`;
  }).join('');
  main().innerHTML = `
    <a class="back" href="#/archiv">‹ Archiv</a>
    <div class="card"><h3>Gutschrift ${esc(res.nummer || '')}</h3><dl class="facts">
      <dt>Gutschriftsdatum</dt><dd>${fmtDate(res.gutschriftDatum) || '–'}</dd>
      <dt>Lieferdatum</dt><dd>${fmtDate(res.lieferDatum) || '–'}</dd>
      <dt>Tiere</dt><dd>${res.tiere.length}</dd>
      ${res.netto !== null ? `<dt>Netto</dt><dd>${euro(res.netto)}</dd>` : ''}
      ${res.gutschrift !== null ? `<dt>Gutschriftsbetrag</dt><dd><b>${euro(res.gutschrift)}</b></dd>` : ''}
      ${res.abzuege.length ? `<dt>Abzüge</dt><dd>${euro(res.abzugSumme)}</dd>` : ''}</dl>
      ${res.fehler.map(x => `<p class="warn-text">⚠ ${esc(x)}</p>`).join('')}</div>
    ${rows}
    <div class="btn-row sticky"><button class="btn" id="ab-cancel">Abbrechen</button>${res.tiere.length ? '<button class="btn btn-primary" id="ab-save">Übernehmen</button>' : ''}</div>`;
  $$('[data-i]').forEach(c => c.addEventListener('change', () => { st.sel[c.dataset.i] = c.checked; }));
  $$('[data-m]').forEach(c => c.addEventListener('change', () => { st.match[c.dataset.m] = c.value; st.sel[c.dataset.m] = !!c.value; viewAbrechnung(); }));
  $('#ab-cancel').addEventListener('click', () => { abrState = null; location.hash = '#/archiv'; });
  if ($('#ab-save')) $('#ab-save').addEventListener('click', saveAbrechnung);
}

async function loadAbrechnung(file) {
  try {
    toast('Abrechnung wird gelesen …');
    const res = await readAbrechnung(file);
    const match = res.tiere.map(t => (findByOm(t.om) || {}).id || '');
    abrState = { res, file, match, sel: match.map(Boolean) };
  } catch (e) {
    abrState = null;
    toast(e && e.message && e.message.includes('Text') ? e.message : 'Die PDF konnte nicht gelesen werden. Bitte beim Tier „Abgang eintragen“ und von Hand ausfüllen.');
  }
  if (location.hash !== '#/abrechnung') location.hash = '#/abrechnung'; else viewAbrechnung();
}

async function saveAbrechnung() {
  const { res, file, sel, match } = abrState;
  const datum = res.lieferDatum || res.gutschriftDatum || todayIso();
  let n = 0;
  for (let i = 0; i < res.tiere.length; i++) {
    const t = res.tiere[i];
    if (!sel[i] || !match[i]) continue;
    let a = match[i] === 'neu' ? null : byId[match[i]];
    if (match[i] === 'neu') {
      // Tier fehlt in der App: aus der Abrechnung neu anlegen (Abrechnung kommt oft erst Wochen nach dem Abgang)
      a = { id: db.newId(), om: t.om, name: '', role: 'kalb', sex: sexAusKategorie(t.kategorie), birth: t.geb || '', status: 'archiv',
        source: 'abrechnung', breed: '', created: Date.now() };
    }
    if (!a) continue;
    const old = a.abgang || {};
    a.status = 'archiv';
    a.abgang = { ...old, datum: old.art === 'Schlachtung' && old.datum ? old.datum : datum, art: 'Schlachtung', notiz: old.notiz || '',
      schlacht: { kategorie: t.kategorie, warmG: t.warmG, kaltG: t.kaltG, hk: t.hk, fk: t.fk, preisKg: t.preisKg, wert: t.wert,
        bruttoKg: t.bruttoKg ?? null, bruttoWert: t.bruttoWert ?? null, ...abrechnungExtra(res, t) } };
    a.updated = Date.now();
    await db.put('animals', a);
    const have = (await db.byIndex('files', 'animalId', a.id)).some(x => x.kind === 'abrechnung' && x.nummer && x.nummer === res.nummer);
    if (!have) await saveBeleg(a.id, { kind: 'abrechnung', name: file.name || `Abrechnung-${res.nummer}.pdf`, type: 'application/pdf', blob: file, nummer: res.nummer }, datum);
    await db.journal('abgang', 'animals', a.id, a.id, `Schlachtabrechnung ${res.nummer}`);
    n++;
  }
  await reload();
  requestPersist();
  abrState = null;
  toast(n ? `${n} ${n === 1 ? 'Tier' : 'Tiere'} mit Schlachtdaten im Archiv` : 'Nichts übernommen');
  location.hash = '#/archiv';
}

// Geschlecht aus der Kategorie der Abrechnung: letzter Buchstabe O = Ochse, S/ST = Stier, K = Kalbin
function sexAusKategorie(k) {
  const last = String(k || '').trim().split(/\s+/).pop().toUpperCase();
  if (['O', 'S', 'ST', 'M'].includes(last)) return 'M';
  if (['K', 'KA', 'W', 'KU'].includes(last)) return 'W';
  return '';
}

// Ohrmarke suchen: genau, sonst nur nach den Ziffern (Leerzeichen, Ländercode, Schreibweise egal)
function findByOm(om) {
  const n = normOm(om);
  const exact = animals.find(a => normOm(a.om) === n);
  if (exact) return exact;
  const dig = n.replace(/\D/g, '');
  if (dig.length < 6) return null;
  const hits = animals.filter(a => (a.om || '').replace(/\D/g, '') === dig);
  return hits.length === 1 ? hits[0] : null;
}

const kg = v => v === null || v === undefined ? '' : `${Number(v).toLocaleString('de-AT', { maximumFractionDigits: 1 })} kg`;

function schlachtKurz(s) {
  const p = [];
  if (s.kaltG) p.push(`${kg(s.kaltG)} kalt`);
  if (klasse(s)) p.push(klasse(s));
  if (s.preisKg) p.push(`${String(s.preisKg.toFixed(2)).replace('.', ',')} €/kg`);
  if (s.bruttoWert) p.push(`brutto ${euro(s.bruttoWert)}`);
  else if (s.wert) p.push(`Wert ${euro(s.wert)}`);
  return p.join(' · ');
}

// Kurztext für Listen im Archiv
function abgangKurz(a) {
  const ab = a.abgang;
  if (!ab) return '';
  if (ab.schlacht) return schlachtKurz(ab.schlacht);
  if (ab.verkauf) return [ab.verkauf.haendler, kg(ab.verkauf.gewicht), ab.verkauf.preis ? euro(ab.verkauf.preis) : ''].filter(Boolean).join(' · ');
  return '';
}

// Kennzahlen der angezeigten Schlachtungen (Alter, Gewicht, Preis) – ohne Kostenrechnung
function archivKennzahlenHtml(list) {
  const sl = list.filter(a => a.abgang && a.abgang.art === 'Schlachtung' && a.abgang.schlacht && a.role === 'kalb');
  if (!sl.length) return '';
  const avg = arr => arr.length ? arr.reduce((s, x) => s + x, 0) / arr.length : null;
  const alter = avg(sl.filter(a => a.birth).map(a => daysBetween(a.birth, a.abgang.datum)));
  const kalt = avg(sl.map(a => a.abgang.schlacht.kaltG).filter(Boolean));
  const preis = avg(sl.map(a => a.abgang.schlacht.preisKg).filter(Boolean));
  const kl = {};
  sl.forEach(a => { const k = klasse(a.abgang.schlacht); if (k) kl[k] = (kl[k] || 0) + 1; });
  return `<div class="card"><h3>Geschlachtete Kälber (${sl.length})</h3><dl class="facts">
    ${alter !== null ? `<dt>Ø Schlachtalter</dt><dd>${Math.round(alter)} Tage (${(alter / 30.44).toFixed(1).replace('.', ',')} Mon)</dd>` : ''}
    ${kalt !== null ? `<dt>Ø Kaltgewicht</dt><dd>${kg(kalt)}</dd>` : ''}
    ${preis !== null ? `<dt>Ø Preis netto</dt><dd>${preis.toFixed(2).replace('.', ',')} €/kg</dd>` : ''}
    ${Object.keys(kl).length ? `<dt>Klassen</dt><dd>${Object.entries(kl).sort().map(([k, n]) => `${k}: ${n}`).join(', ')}</dd>` : ''}
  </dl><p class="muted small">Gilt für die Auswahl oben (Suche, Filter). Kosten und Erlös je Kalb wertet Claude am PC aus.</p></div>`;
}

// Karteikarte im Archiv: Schlacht- bzw. Verkaufsdaten und Belege
function abgangCardHtml(a) {
  const ab = a.abgang || {};
  const s = ab.schlacht;
  const v = ab.verkauf;
  const f = [];
  if (a.birth && ab.datum) f.push(['Alter beim Abgang', `${daysBetween(a.birth, ab.datum)} Tage (${ageText(a.birth, ab.datum)})`]);
  if (s) {
    if (s.kategorie) f.push(['Kategorie', esc(s.kategorie)]);
    if (s.warmG || s.kaltG) f.push(['Gewicht', `${s.warmG ? kg(s.warmG) + ' warm' : ''}${s.warmG && s.kaltG ? ', ' : ''}${s.kaltG ? '<b>' + kg(s.kaltG) + ' kalt</b>' : ''}`]);
    if (klasse(s)) f.push(['Klasse', `<b>${esc(klasse(s))}</b> <span class="muted">(Handelsklasse ${esc(s.hk || '–')}, Fettklasse ${esc(s.fk || '–')})</span>`]);
    if (s.preisKg) f.push(['Preis netto', `${s.preisKg.toFixed(2).replace('.', ',')} €/kg${s.wert ? ` · Wert ${euro(s.wert)}` : ''}`]);
    if (s.bruttoKg || s.bruttoWert) f.push(['Preis brutto', `${s.bruttoKg ? s.bruttoKg.toFixed(2).replace('.', ',') + ' €/kg · ' : ''}<b>${euro(s.bruttoWert)}</b>`]);
    if (s.abzuege && s.abzuege.length) f.push(['Abzüge', `<details><summary>${euro(s.abzugSumme)}</summary>${s.abzuege.map(x => `<span class="small">${esc(x.text)}: ${euro(x.wert)}</span>`).join('<br>')}</details>`]);
    if (s.nummer) f.push(['Gutschrift', `Nr. ${esc(s.nummer)}${s.gutschriftDatum ? ' vom ' + fmtDate(s.gutschriftDatum) : ''}${s.tiereAufGutschrift > 1 ? ` (${s.tiereAufGutschrift} Tiere)` : ''}`]);
  }
  if (v) {
    f.push(['Händler', esc(v.haendler)]);
    f.push(['Gewicht', kg(v.gewicht)]);
    f.push(['Gesamtpreis', `<b>${euro(v.preis)}</b>${v.gewicht && v.preis ? ` <span class="muted">(${(v.preis / v.gewicht).toFixed(2).replace('.', ',')} €/kg)</span>` : ''}`]);
  }
  return `<div class="card"><h3>${esc(ab.art || 'Abgang')}</h3>
    ${f.length ? `<dl class="facts">${f.map(([k, x]) => `<dt>${k}</dt><dd>${x}</dd>`).join('')}</dl>` : '<p class="muted">Keine weiteren Daten erfasst.</p>'}
    <div class="list" id="belege"></div>
    <button class="btn btn-block" id="ab-edit">Abgangsdaten ändern${ab.art === 'Schlachtung' && !s ? ' / Abrechnung einlesen' : ''}</button></div>`;
}

async function bindAbgangCard(a) {
  if (!$('#ab-edit')) return;
  $('#ab-edit').addEventListener('click', () => editAbgang(a));
  const files = (await db.byIndex('files', 'animalId', a.id)).sort((x, y) => (x.date || '').localeCompare(y.date || ''));
  const el = $('#belege');
  if (!el || !files.length) return;
  el.innerHTML = files.map(x => `<button class="row" data-file="${esc(x.id)}"><span class="row-icon">${x.type === 'application/pdf' ? '📄' : '🧾'}</span>
    <span class="row-main"><b>${x.kind === 'abrechnung' ? 'Schlachtabrechnung' : 'Beleg'}</b><small>${esc(x.name)} · ${fmtDate(x.date)}</small></span><span class="row-go">›</span></button>`).join('');
  $$('[data-file]', el).forEach(b => b.addEventListener('click', () => openBeleg(files.find(x => x.id === b.dataset.file), a)));
}

function openBeleg(x, a) {
  modal(`<h2>${x.kind === 'abrechnung' ? '📄 Schlachtabrechnung' : '🧾 Beleg'}</h2><p>${esc(x.name)}<br><span class="muted">${fmtDate(x.date)}</span></p>
    <div class="form"><button class="btn btn-primary btn-block" id="b-open">Öffnen / Teilen</button>
    <button class="btn btn-block btn-danger-outline" id="b-del">Löschen</button>
    <button class="btn btn-block" data-close="">Schließen</button></div>`, (wrap, close) => {
    $('#b-open', wrap).addEventListener('click', () => shareOrDownload(new File([x.blob], x.name, { type: x.type }), x.name));
    $('#b-del', wrap).addEventListener('click', async () => {
      if (!await confirmDlg(`„${x.name}“ löschen?`, 'Löschen', true)) return;
      await db.del('files', x.id);
      close();
      viewTier(a.id);
    });
  });
}

// ---------- Archiv exportieren (ZIP) ----------
function viewArchivExport() {
  setTitle('Archiv exportieren');
  const arch = animals.filter(a => a.status === 'archiv');
  const years = [...new Set(arch.map(a => (a.abgang && a.abgang.datum || '').slice(0, 4)).filter(Boolean))].sort().reverse();
  const y = years[0] || todayIso().slice(0, 4);
  main().innerHTML = `
    <a class="back" href="#/archiv">‹ Archiv</a>
    <div class="card form">
      <p>Die ZIP-Datei enthält eine Tabelle aller Tiere (Excel/CSV) mit Abgangs- und Schlachtdaten, ihre Ereignisse und Notizen sowie Fotos und Abrechnungen, geordnet nach Tier.</p>
      <div class="chips">${years.map(x => `<button class="chip ${x === y ? 'on' : ''}" data-y="${x}">${x}</button>`).join('')}</div>
      <div class="two"><label>Abgang von<input type="date" id="x-von" value="${y}-01-01"></label>
        <label>bis<input type="date" id="x-bis" value="${y}-12-31"></label></div>
      <p id="x-count" class="muted"></p>
      <button class="btn btn-primary btn-block" id="x-go">🗜 ZIP erstellen</button>
    </div>
    <p class="muted small">Die ZIP-Datei landet in den Downloads (bzw. im Teilen-Menü). Von dort auf den PC kopieren.</p>`;
  const sel = () => arch.filter(a => a.abgang && a.abgang.datum >= $('#x-von').value && a.abgang.datum <= $('#x-bis').value);
  const count = () => { const n = sel().length; $('#x-count').textContent = `${n} ${n === 1 ? 'Tier' : 'Tiere'} im Zeitraum.`; };
  $$('[data-y]').forEach(b => b.addEventListener('click', () => {
    $$('[data-y]').forEach(x => x.classList.toggle('on', x === b));
    $('#x-von').value = `${b.dataset.y}-01-01`; $('#x-bis').value = `${b.dataset.y}-12-31`; count();
  }));
  ['#x-von', '#x-bis'].forEach(id => $(id).addEventListener('change', count));
  count();
  $('#x-go').addEventListener('click', async () => {
    const list = sel();
    if (!list.length) { toast('Im Zeitraum ist kein Tier.'); return; }
    toast('ZIP wird erstellt …');
    const von = $('#x-von').value, bis = $('#x-bis').value;
    const blob = await buildArchivZip(list);
    const file = new File([blob], `Herdenmanager-Archiv_${von}_bis_${bis}.zip`, { type: 'application/zip' });
    const r = await shareOrDownload(file, 'Archiv');
    if (r === 'aborted') return;
    toast(r === 'shared' ? 'ZIP übergeben' : 'ZIP gespeichert (Downloads)');
    const nFiles = (await Promise.all(list.map(a => db.byIndex('photos', 'animalId', a.id)))).flat().length
      + (await Promise.all(list.map(a => db.byIndex('files', 'animalId', a.id)))).flat().length;
    if (nFiles && await confirmDlg(`Exportiert. Sollen die ${nFiles} Fotos und Belege dieser ${list.length} Tiere jetzt vom Handy entfernt werden, um Platz zu sparen? Tierdaten, Schlachtdaten und Kennzahlen bleiben in der App. Nur machen, wenn die ZIP-Datei sicher am PC liegt.`, 'Fotos und Belege entfernen', true)) {
      for (const a of list) {
        for (const p of await db.byIndex('photos', 'animalId', a.id)) await db.del('photos', p.id);
        for (const x of await db.byIndex('files', 'animalId', a.id)) await db.del('files', x.id);
        a.exportiert = todayIso();
        await db.put('animals', a);
      }
      await reload();
      toast('Fotos und Belege entfernt');
    }
  });
}

async function buildArchivZip(list) {
  const files = [];
  const head = ['Ohrmarke', 'Nr.', 'Name', 'Rolle', 'Geschlecht', 'Geburt', 'Rasse', 'Herkunft', 'Zugang', 'Mutter/Amme', 'Ammenkalb', 'Zukaufpreis (€)',
    'Abgangsart', 'Abgangsdatum', 'Alter beim Abgang (Tage)', 'Kategorie', 'Warmgewicht (kg)', 'Kaltgewicht (kg)', 'Handelsklasse', 'Fettklasse',
    'Preis netto (€/kg)', 'Wert netto (€)', 'Preis brutto (€/kg)', 'Wert brutto (€)', 'Gutschrift-Nr.', 'Händler', 'Verkaufsgewicht (kg)', 'Verkaufspreis (€)',
    'Notiz Abgang', 'Notiz Tier', 'Ordner'];
  const folder = a => safeName(`${shortOm(a.om)}_${a.name || 'ohne-Name'}`);
  const rows = list.map(a => {
    const ab = a.abgang || {}, s = ab.schlacht || {}, v = ab.verkauf || {};
    const m = a.damId ? byId[a.damId] : null;
    return [a.om, shortOm(a.om), a.name || '', ROLLEN[a.role] || a.role, sexText(a.sex), fmtDate(a.birth), a.breed || '',
      a.origin === 'nachzucht' ? 'Nachzucht' : a.origin === 'zukauf' ? 'Zukauf' : '', fmtDate(a.zugang),
      m ? m.om : a.motherOm || '', a.damType === 'amme' ? 'ja' : '', a.ammePreis ? Number(a.ammePreis) : '',
      ab.art || '', fmtDate(ab.datum), a.birth && ab.datum ? daysBetween(a.birth, ab.datum) : '', s.kategorie || '', s.warmG ?? '', s.kaltG ?? '',
      s.hk || '', s.fk || '', s.preisKg ?? '', s.wert ?? '', s.bruttoKg ?? '', s.bruttoWert ?? '', s.nummer || '',
      v.haendler || '', v.gewicht ?? '', v.preis ?? '', ab.notiz || '', a.notiz || '', folder(a)];
  });
  files.push({ name: 'Tiere.csv', data: toCsv(head, rows) });
  const ids = new Set(list.map(a => a.id));
  const evs = events.filter(e => ids.has(e.animalId)).sort((x, y) => (x.date || '').localeCompare(y.date || ''));
  files.push({ name: 'Ereignisse.csv', data: toCsv(['Ohrmarke', 'Name', 'Datum', 'Ereignis', 'Wartezeit (Tage)', 'Betrag (€)', 'Notiz'],
    evs.map(e => { const a = byId[e.animalId]; return [a.om, a.name || '', fmtDate(e.date), eventTitle(e), e.wartezeit || '', e.betrag ? Number(e.betrag) : '', e.note || '']; })) });
  const notes = (await Promise.all(list.map(a => db.byIndex('notes', 'animalId', a.id)))).flat();
  files.push({ name: 'Notizen.csv', data: toCsv(['Ohrmarke', 'Name', 'Datum', 'Notiz'], notes.map(n => { const a = byId[n.animalId]; return [a.om, a.name || '', fmtDate(n.date), n.text]; })) });
  for (const a of list) {
    const dir = folder(a);
    const photos = (await db.byIndex('photos', 'animalId', a.id)).sort((x, y) => (x.date || '').localeCompare(y.date || ''));
    photos.forEach((p, i) => { if (p.blob) files.push({ name: `${dir}/Foto_${p.date || 'ohne-Datum'}_${i + 1}.jpg`, data: p.blob }); });
    const belege = await db.byIndex('files', 'animalId', a.id);
    belege.forEach((x, i) => {
      const ext = (x.name.match(/\.[a-z0-9]{2,4}$/i) || [x.type === 'application/pdf' ? '.pdf' : '.jpg'])[0];
      if (x.blob) files.push({ name: `${dir}/${x.kind === 'abrechnung' ? 'Abrechnung' : 'Beleg'}_${x.date || ''}_${i + 1}${ext}`, data: x.blob });
    });
  }
  return makeZip(files);
}

// ---------- Futter und Lohnunternehmer (Etappe 4) ----------
function futterYears() {
  const ys = new Set([todayIso().slice(0, 4)]);
  futter.forEach(r => r.date && ys.add(yearOf(r)));
  Object.keys(felderMeta).forEach(y => ys.add(y));
  return [...ys].sort().reverse();
}

function yearChips(cur, attr = 'data-fy') {
  const ys = futterYears().slice(0, 4);
  if (!ys.includes(cur)) ys.push(cur);
  return `<div class="chips">${ys.map(y => `<button class="chip ${y === cur ? 'on' : ''}" ${attr}="${y}">${y}</button>`).join('')}</div>`;
}

function futterRowHtml(r) {
  const b = betragOf(r, preiseMeta);
  let sub = [fmtDate(r.date)];
  if (r.typ === 'ernte') {
    const f = felderOf(r, felderMeta);
    if (f.length) sub.push(f.map(x => x.name).join(' + '));
    if (r.lager) sub.push('Lager: ' + r.lager);
    if ((r.qualitaet || []).length) sub.push(r.qualitaet.join(', '));
  }
  if (r.typ === 'zukauf' && r.groesse) sub.push(r.groesse);
  sub.push(b === null ? 'Ballenpreis fehlt' : (r.typ === 'lu' && r.richtung === 'bekomme' ? '+ ' : '') + euro(b));
  const paid = r.typ === 'verkauf' ? (r.bezahlt ? badge('Geld erhalten', 'b-ok') : badge('Geld offen', 'b-stop'))
    : r.typ === 'lu' && r.richtung === 'bekomme' ? (r.bezahlt ? badge('erhalten', 'b-ok') : badge('offen', 'b-stop'))
    : r.bezahlt ? badge('bezahlt', 'b-ok') : badge('offen', 'b-stop');
  return `<button class="row" data-fid="${esc(r.id)}"><span class="row-icon">${TYP[r.typ].icon}</span>
    <span class="row-main"><b>${esc(futterTitle(r).replace(/^(Ernte|Zukauf|Verkauf|LU): /, ''))}</b> ${paid}<small>${esc(sub.join(' · '))}</small></span><span class="row-go">›</span></button>`;
}

function viewFutter(arg) {
  const y = arg || futterYear || todayIso().slice(0, 4);
  futterYear = y;
  setTitle('Futter');
  const list = futter.filter(r => yearOf(r) === y);
  const s = jahresSumme(list, preiseMeta, felderMeta);
  const offen = offenLu(futter, preiseMeta);
  const offenZuk = futter.filter(r => r.typ === 'zukauf' && !r.bezahlt);
  const offenVer = futter.filter(r => r.typ === 'verkauf' && !r.bezahlt);
  const sec = (typ, title) => {
    const l = list.filter(r => r.typ === typ).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    return l.length ? `<h3 class="sec">${title} (${l.length})</h3><div class="list">${l.map(futterRowHtml).join('')}</div>` : '';
  };
  const artZeilen = Object.entries(s.artSchnitt).sort().map(([k, n]) => { const [art, sch] = k.split('|'); return `<tr><td>${esc(art)}${sch ? ` · ${sch}. Schnitt` : ''}</td><td class="r">${n} Ballen</td></tr>`; }).join('');
  main().innerHTML = `
    ${yearChips(y)}
    ${offen.items.length ? `<div class="card warn"><p><b>Beim Lohnunternehmer offen: ${offen.ballen ? offen.ballen + ' Ballen · ' : ''}${euro(offen.betrag)}</b>${offen.ohnePreis ? '<br><span class="small">Bei einigen Ernten fehlt noch der Ballenpreis.</span>' : ''}<br><span class="small">ältester Posten vom ${fmtDate(offen.oldest)}</span></p>
      <button class="btn btn-primary btn-block" id="f-pay">✓ Bezahlt eintragen</button></div>` : ''}
    ${offenZuk.length || offenVer.length ? `<div class="card warn">${offenZuk.length ? `<p>Zukauf noch nicht bezahlt: <b>${offenZuk.length} ${offenZuk.length === 1 ? 'Buchung' : 'Buchungen'}</b></p>` : ''}${offenVer.length ? `<p>Verkauf, Geld noch offen: <b>${offenVer.length} ${offenVer.length === 1 ? 'Buchung' : 'Buchungen'}</b></p>` : ''}<p class="small muted">Zum Abhaken die Buchung antippen.</p></div>` : ''}
    <div class="card">
      <h3>Übersicht ${y}</h3>
      ${s.ernteBallen ? `<table class="ftab">${artZeilen}<tr class="sum"><td>Eigene Ernte gesamt</td><td class="r">${s.ernteBallen} Ballen</td></tr></table>
        <p>Lohnunternehmer: <b>${euro(s.luGesamt)}</b> · bezahlt ${euro(s.luBezahlt)} · offen ${euro(s.luOffen)}</p>
        ${s.ohnePreis.length ? `<p class="warn-text small">Ballenpreis ${y} fehlt für: ${esc(s.ohnePreis.join(', '))}. <a href="#/felder/${y}">Jetzt eintragen ›</a></p>` : ''}`
        : '<p class="muted">Noch keine Ernte in diesem Jahr.</p>'}
      ${s.sonstZahle || s.sonstBekomme ? `<p>LU sonstiges: ${euro(s.sonstZahle)}${s.sonstBekomme ? ` · Gutschriften ${euro(s.sonstBekomme)}` : ''}${s.sonstOffen ? ` · offen ${euro(s.sonstOffen)}` : ''}</p>` : ''}
      ${s.zukBallen ? `<p>Zukauf: <b>${s.zukBallen} Ballen · ${euro(s.zukBetrag)}</b><br><span class="small">${Object.entries(s.zukArt).map(([a, z]) => `${esc(a)} ${z.ballen}`).join(' · ')}</span></p>` : ''}
      ${s.verBallen ? `<p>Verkauf: <b>${s.verBallen} Ballen · ${euro(s.verBetrag)}</b></p>` : ''}
    </div>
    ${s.gruppen.length ? `<div class="card"><h3>Ballen je Feldstück ${y}</h3><table class="ftab">${s.gruppen.map(g => `<tr><td>${esc(g.name)}${g.ha ? ` <span class="muted small">(${String(Math.round(g.ha * 100) / 100).replace('.', ',')} ha)</span>` : ''}<br><span class="small muted">${Object.entries(g.arten).map(([a, n]) => `${esc(a)} ${n}`).join(' · ')}</span></td><td class="r">${g.gesamt}</td></tr>`).join('')}</table></div>` : ''}
    <div class="btn-row"><button class="btn" id="f-zuk">🛒 Zukauf</button><button class="btn" id="f-ver">💶 Verkauf</button><button class="btn" id="f-lu">🧾 LU sonstiges</button></div>
    ${sec('ernte', 'Ernten')}${sec('zukauf', 'Zukauf')}${sec('verkauf', 'Verkauf')}${sec('lu', 'Lohnunternehmer sonstiges')}
    <div class="list" style="margin-top:14px">
      <a class="row" href="#/felder/${y}"><span class="row-icon">🗺</span><span class="row-main"><b>Feldstücke und Ballenpreise ${y}</b><small>${feldListe(felderMeta, y).list.length} Feldstücke · Preise je Ballen des Lohnunternehmers</small></span><span class="row-go">›</span></a>
      <a class="row" href="#/futterexport/${y}"><span class="row-icon">📤</span><span class="row-main"><b>Jahresliste ${y} (PDF, CSV, ZIP)</b><small>Ernte, Zukauf und Verkauf für Claude am PC und zum Archivieren</small></span><span class="row-go">›</span></a>
    </div>
    <button class="fab" id="f-add" aria-label="Ernte eintragen">＋</button>`;
  $$('[data-fy]').forEach(b => b.addEventListener('click', () => { location.hash = '#/futter/' + b.dataset.fy; }));
  $$('[data-fid]').forEach(b => b.addEventListener('click', () => editFutter(futter.find(r => r.id === b.dataset.fid), () => viewFutter(y))));
  const neu = typ => {
    const d = y === todayIso().slice(0, 4) ? todayIso() : `${y}-12-31`;
    editFutter({ typ, date: d }, () => viewFutter(y));
  };
  $('#f-add').addEventListener('click', () => neu('ernte'));
  $('#f-zuk').addEventListener('click', () => neu('zukauf'));
  $('#f-ver').addEventListener('click', () => neu('verkauf'));
  $('#f-lu').addEventListener('click', () => neu('lu'));
  if ($('#f-pay')) $('#f-pay').addEventListener('click', () => markLuPaid(() => viewFutter(y)));
}

// Mehrere offene Posten beim Lohnunternehmer auf einmal als bezahlt eintragen
function markLuPaid(after) {
  const { items } = offenLu(futter, preiseMeta);
  modal(`<h2>✓ Lohnunternehmer bezahlt</h2>
    <form id="pf" class="form">
      <label>Bezahlt am<input type="date" name="am" value="${todayIso()}" required></label>
      <p class="muted small">Bezahlte Posten anhaken:</p>
      ${items.map(r => { const b = betragOf(r, preiseMeta); return `<label class="check-line"><input type="checkbox" name="id" value="${esc(r.id)}"> <span>${fmtDate(r.date)} · ${esc(futterTitle(r).replace(/^(Ernte|LU): /, ''))} · ${b === null ? 'Preis fehlt' : euro(b)}</span></label>`; }).join('')}
      <button type="button" class="btn btn-block" id="p-all">Alle anhaken</button>
      <div class="btn-row"><button type="button" class="btn" data-close="">Abbrechen</button><button class="btn btn-primary">Speichern</button></div>
    </form>`, (wrap, close) => {
    $('#p-all', wrap).addEventListener('click', () => $$('input[name="id"]', wrap).forEach(c => { c.checked = true; }));
    $('#pf', wrap).addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(e.target);
      const ids = f.getAll('id');
      if (!ids.length) { toast('Nichts angehakt.'); return; }
      for (const id of ids) {
        const r = futter.find(x => x.id === id);
        r.bezahlt = true; r.bezahltAm = f.get('am'); r.updated = Date.now();
        await db.put('futter', r);
      }
      await db.journal('futter', null, null, null, `${ids.length} ${ids.length === 1 ? 'Posten' : 'Posten'} beim Lohnunternehmer bezahlt`);
      await reload();
      close();
      toast('Als bezahlt eingetragen');
      after && after();
    });
  });
}

function dtFields(key, label, v, required = false) {
  v = v || {};
  return `<div class="two"><label>${label}${required ? '' : ' (optional)'}<input type="date" name="${key}_d" value="${esc(v.date || '')}" ${required ? 'required' : ''}></label>
    <label>Uhrzeit (optional)<input type="time" name="${key}_t" value="${esc(v.time || '')}"></label></div>`;
}

function segHtml(name, values, cur) {
  return `<input type="hidden" name="${name}" value="${esc(cur ?? '')}"><div class="seg seg-text" data-seg="${name}">${values.map(([v, l]) => `<button type="button" data-v="${esc(v)}" class="${String(cur) === String(v) ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>`;
}

function bindSegs(wrap, onChange) {
  $$('[data-seg]', wrap).forEach(seg => $$('button', seg).forEach(b => b.addEventListener('click', () => {
    $$('button', seg).forEach(x => x.classList.toggle('on', x === b));
    $(`input[name="${seg.dataset.seg}"]`, wrap).value = b.dataset.v;
    onChange && onChange(seg.dataset.seg, b.dataset.v);
  })));
}

async function editFutter(r, after) {
  if (!r) return;
  const isNew = !r.id;
  const y = (r.date || todayIso()).slice(0, 4);
  const yearList = futter.filter(x => yearOf(x) === y && x.typ === 'ernte' && x.id !== r.id).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const partners = typ => [...new Set(futter.filter(x => x.typ === typ && x.partner).map(x => x.partner))];
  const belege = r.id ? (await db.getAll('files')).filter(x => x.futterId === r.id) : [];
  let fields = '';
  if (r.typ === 'ernte') {
    const last = yearList[0];
    const art = r.art || (last ? last.art : 'Silo');
    const schnitt = r.schnitt || (last ? last.schnitt : 1);
    const felder = feldListe(felderMeta, y).list;
    const sel = new Set(r.felder || []);
    fields = `
      ${dtFields('pressen', 'Pressen (Datum)', { date: r.date || todayIso(), time: r.time }, true)}
      <label>Ballenart</label>${segHtml('art', ERNTE_ARTEN.map(a => [a, a]), art)}
      <label>Schnitt</label>${segHtml('schnitt', [1, 2, 3, 4].map(n => [n, n + '.']), schnitt)}
      <label>Anzahl Ballen<input type="number" name="anzahl" min="1" max="9999" inputmode="numeric" required value="${esc(r.anzahl ?? '')}"></label>
      <p class="muted small" id="f-cost"></p>
      <fieldset><legend>Feldstücke</legend>
        ${felder.length ? felder.map(f => `<label class="check-line"><input type="checkbox" name="feld" value="${esc(f.id)}" ${sel.has(f.id) ? 'checked' : ''}> <span>${esc(f.name)}${f.ha ? ` <span class="muted small">${String(f.ha).replace('.', ',')} ha</span>` : ''}</span></label>`).join('')
          : `<p class="muted small">Für ${y} sind noch keine Feldstücke angelegt. <a href="#/felder/${y}">Feldstücke anlegen ›</a></p>`}
      </fieldset>
      <label>Lagerort (optional)<input name="lager" value="${esc(r.lager)}" placeholder="z. B. 2. Haufen links, Markierung EL"></label>
      <label>Futterqualität (optional)</label>
      <div class="chips wrap" id="f-qual">${QUALITAET.map(q => `<button type="button" class="chip ${(r.qualitaet || []).includes(q) ? 'on' : ''}" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
      ${dtFields('maehen', 'Mähen', r.maehen)}
      ${dtFields('kreiseln', 'Kreiseln', r.kreiseln)}
      ${dtFields('schwaden', 'Schwaden', r.schwaden)}`;
  } else if (r.typ === 'zukauf') {
    const art = r.art || 'Silo';
    fields = `<label>Datum<input type="date" name="date" value="${esc(r.date || todayIso())}" required></label>
      <label>Ballenart</label>${segHtml('art', ZUKAUF_ARTEN.map(a => [a, a]), art)}
      <label>Form</label>${segHtml('form', [['rund', 'rund'], ['eckig', 'eckig']], r.form || (art === 'Stroh' ? 'eckig' : 'rund'))}
      <label>Größe / Gewicht (optional)<input name="groesse" value="${esc(r.groesse)}" placeholder="z. B. klein, ca. 300 kg"></label>
      <div class="two"><label>Anzahl Ballen<input type="number" name="anzahl" min="1" max="9999" inputmode="numeric" required value="${esc(r.anzahl ?? '')}"></label>
        <label>Preis je Ballen (€)<input name="preis" inputmode="decimal" required value="${esc(r.preis ?? '')}"></label></div>
      <p class="muted small" id="f-cost"></p>
      <label>Verkäufer<input name="partner" list="f-partner" value="${esc(r.partner)}"></label>
      <datalist id="f-partner">${partners('zukauf').map(p => `<option value="${esc(p)}">`).join('')}</datalist>`;
  } else if (r.typ === 'verkauf') {
    fields = `<label>Datum<input type="date" name="date" value="${esc(r.date || todayIso())}" required></label>
      <label>Ballenart</label>${segHtml('art', VERKAUF_ARTEN.map(a => [a, a]), r.art || 'Silo')}
      <div class="two"><label>Anzahl Ballen<input type="number" name="anzahl" min="1" max="9999" inputmode="numeric" required value="${esc(r.anzahl ?? '')}"></label>
        <label>Preis je Ballen (€)<input name="preis" inputmode="decimal" required value="${esc(r.preis ?? '')}"></label></div>
      <p class="muted small" id="f-cost"></p>
      <label>Käufer<input name="partner" list="f-partner" value="${esc(r.partner)}"></label>
      <datalist id="f-partner">${partners('verkauf').map(p => `<option value="${esc(p)}">`).join('')}</datalist>`;
  } else {
    fields = `<label>Datum<input type="date" name="date" value="${esc(r.date || todayIso())}" required></label>
      <label>Was?<input name="text" required value="${esc(r.text)}" placeholder="z. B. Rechnung Ballen transportieren"></label>
      ${segHtml('richtung', [['zahle', 'ich zahle'], ['bekomme', 'ich bekomme']], r.richtung || 'zahle')}
      <label>Betrag (€)<input name="betrag" inputmode="decimal" required value="${esc(r.betrag ?? '')}"></label>`;
  }
  const paidLabel = r.typ === 'verkauf' || (r.typ === 'lu' && r.richtung === 'bekomme') ? 'Geld erhalten' : 'bezahlt';
  modal(`<h2>${TYP[r.typ].icon} ${esc(TYP[r.typ].label)}${isNew ? '' : ' ändern'}</h2>
    <form id="ff" class="form">
      ${fields}
      <label class="check-line"><input type="checkbox" name="bezahlt" ${r.bezahlt ? 'checked' : ''}> <span id="f-paidl">${paidLabel}</span></label>
      <label id="f-am" ${r.bezahlt ? '' : 'style="display:none"'}>am<input type="date" name="bezahltAm" value="${esc(r.bezahltAm || todayIso())}"></label>
      <label>Notiz (optional)<textarea name="note" rows="3">${esc(r.note)}</textarea></label>
      ${r.typ !== 'ernte' ? `<div id="f-bel">${belege.map(x => `<div class="beleg-line"><button type="button" class="btn" data-bopen="${esc(x.id)}">🧾 ${esc(x.name)}</button><button type="button" class="btn btn-danger-outline" data-bdel="${esc(x.id)}">✕</button></div>`).join('')}</div>
        <label>Beleg / Rechnung als Foto oder PDF (optional)<input type="file" name="beleg" accept="image/*,application/pdf"></label>` : ''}
      <div class="btn-row">${isNew ? '' : '<button type="button" class="btn btn-danger-outline" id="fdel">Löschen</button>'}
        <button type="button" class="btn" data-close="">Abbrechen</button><button class="btn btn-primary">Speichern</button></div>
    </form>`, (wrap, close) => {
    const cost = () => {
      const el = $('#f-cost', wrap);
      if (!el) return;
      const anzahl = Number($('input[name="anzahl"]', wrap).value) || 0;
      if (r.typ === 'ernte') {
        const art = $('input[name="art"]', wrap).value;
        const p = ballenPreis(preiseMeta, ($('input[name="pressen_d"]', wrap).value || todayIso()).slice(0, 4), art);
        el.innerHTML = p === null ? `Ballenpreis für ${esc(art)} fehlt noch (Futter → Feldstücke und Ballenpreise).` : `Kosten Lohnunternehmer: ${anzahl} × ${euro(p)} = <b>${euro(anzahl * p)}</b>`;
      } else {
        const p = Number(String($('input[name="preis"]', wrap).value).replace(',', '.')) || 0;
        el.innerHTML = anzahl && p ? `Summe: <b>${euro(anzahl * p)}</b>` : '';
      }
    };
    bindSegs(wrap, (name, v) => {
      if (name === 'art' && r.typ === 'zukauf' && v === 'Stroh') {
        const seg = $('[data-seg="form"]', wrap);
        $$('button', seg).forEach(x => x.classList.toggle('on', x.dataset.v === 'eckig'));
        $('input[name="form"]', wrap).value = 'eckig';
      }
      if (name === 'richtung') $('#f-paidl', wrap).textContent = v === 'bekomme' ? 'Geld erhalten' : 'bezahlt';
      cost();
    });
    $$('input[name="anzahl"], input[name="preis"], input[name="pressen_d"]', wrap).forEach(i => i.addEventListener('input', cost));
    cost();
    $$('#f-qual [data-q]', wrap).forEach(b => b.addEventListener('click', () => b.classList.toggle('on')));
    $('input[name="bezahlt"]', wrap).addEventListener('change', e => { $('#f-am', wrap).style.display = e.target.checked ? '' : 'none'; });
    $$('[data-bopen]', wrap).forEach(b => b.addEventListener('click', () => {
      const x = belege.find(z => z.id === b.dataset.bopen);
      shareOrDownload(new File([x.blob], x.name, { type: x.type }), x.name);
    }));
    $$('[data-bdel]', wrap).forEach(b => b.addEventListener('click', async () => {
      const x = belege.find(z => z.id === b.dataset.bdel);
      if (!await confirmDlg(`Beleg „${x.name}“ löschen?`, 'Löschen', true)) return;
      await db.del('files', x.id);
      b.parentElement.remove();
    }));
    $('#ff', wrap).addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(e.target);
      const t = k => String(f.get(k) ?? '').trim();
      const obj = { ...r, note: t('note'), bezahlt: f.get('bezahlt') === 'on' };
      obj.bezahltAm = obj.bezahlt ? t('bezahltAm') || todayIso() : '';
      const dtv = k => t(k + '_d') ? { date: t(k + '_d'), time: t(k + '_t') } : null;
      if (r.typ === 'ernte') {
        obj.date = t('pressen_d'); obj.time = t('pressen_t');
        obj.art = t('art'); obj.schnitt = Number(t('schnitt')) || 1; obj.anzahl = Number(t('anzahl')) || 0;
        const fl = feldListe(felderMeta, obj.date.slice(0, 4)).list;
        obj.felder = f.getAll('feld');
        obj.felderInfo = obj.felder.map(id => { const x = fl.find(z => z.id === id); return x ? { id, name: x.name, ha: x.ha } : { id, name: '?', ha: '' }; });
        obj.lager = t('lager');
        obj.qualitaet = $$('#f-qual .chip.on', wrap).map(b => b.dataset.q);
        obj.maehen = dtv('maehen'); obj.kreiseln = dtv('kreiseln'); obj.schwaden = dtv('schwaden');
        if (!obj.date || !obj.anzahl) return;
      } else {
        obj.date = t('date');
        if (r.typ === 'lu') {
          obj.text = t('text'); obj.richtung = t('richtung') || 'zahle'; obj.betrag = t('betrag').replace(',', '.');
        } else {
          obj.art = t('art'); obj.anzahl = Number(t('anzahl')) || 0; obj.preis = t('preis').replace(',', '.'); obj.partner = t('partner');
          if (r.typ === 'zukauf') { obj.form = t('form'); obj.groesse = t('groesse'); }
        }
      }
      const now = Date.now();
      if (isNew) { obj.id = db.newId(); obj.created = now; }
      obj.updated = now;
      await db.put('futter', obj);
      const file = f.get('beleg');
      if (file && file.size) {
        let blob = file, name = file.name || 'Beleg', type = file.type;
        if (file.type.startsWith('image/')) { blob = await resizeImage(file, 1800); name = name.replace(/\.[a-z0-9]+$/i, '') + '.jpg'; type = 'image/jpeg'; }
        await db.put('files', { id: db.newId(), futterId: obj.id, kind: 'futterbeleg', name, type, blob, date: obj.date, created: now });
      }
      await db.journal('futter', 'futter', obj.id, null, futterTitle(obj) + (isNew ? '' : ' (geändert)'));
      await reload();
      requestPersist();
      close();
      toast('Gespeichert');
      after && after();
    });
    const d = $('#fdel', wrap);
    if (d) d.addEventListener('click', async () => {
      if (!await confirmDlg(`„${futterTitle(r)}“ vom ${fmtDate(r.date)} löschen?`, 'Löschen', true)) return;
      await db.del('futter', r.id);
      for (const x of belege) await db.del('files', x.id);
      await reload();
      close();
      toast('Gelöscht');
      after && after();
    });
  });
}

// Feldstücke (je Jahr) und Ballenpreise des Lohnunternehmers (je Jahr und Ballenart)
function viewFelder(arg) {
  const y = arg || futterYear || todayIso().slice(0, 4);
  setTitle('Feldstücke ' + y);
  const { list, from } = feldListe(felderMeta, y);
  let rows = list.map(f => ({ ...f }));
  const preise = preiseMeta[y] || {};
  const prevY = String(Number(y) - 1);
  const draw = () => {
    const sum = rows.reduce((s, f) => s + (Number(String(f.ha).replace(',', '.')) || 0), 0);
    $('#fl-rows').innerHTML = rows.map((f, i) => `<div class="feld-line"><input data-i="${i}" data-k="name" value="${esc(f.name)}" placeholder="Name">
      <input data-i="${i}" data-k="ha" value="${esc(String(f.ha ?? '').replace('.', ','))}" inputmode="decimal" placeholder="ha"><button type="button" class="btn btn-danger-outline" data-del="${i}">✕</button></div>`).join('')
      || '<p class="muted">Noch keine Feldstücke.</p>';
    $('#fl-sum').textContent = rows.length ? `${rows.length} Feldstücke · ${String(Math.round(sum * 100) / 100).replace('.', ',')} ha` : '';
    $$('#fl-rows input').forEach(inp => inp.addEventListener('input', () => { rows[inp.dataset.i][inp.dataset.k] = inp.value; }));
    $$('#fl-rows [data-del]').forEach(b => b.addEventListener('click', async () => {
      const f = rows[b.dataset.del];
      const used = futter.filter(r => yearOf(r) === y && (r.felder || []).includes(f.id)).length;
      if (used && !await confirmDlg(`„${f.name}“ steckt in ${used} ${used === 1 ? 'Ernte' : 'Ernten'} von ${y}. Trotzdem entfernen? Die Ernten behalten den Namen.`, 'Entfernen', true)) return;
      rows.splice(b.dataset.del, 1); draw();
    }));
  };
  main().innerHTML = `
    <a class="back" href="#/futter/${y}">‹ Futter</a>
    ${yearChips(y, 'data-ly')}
    <div class="card form">
      <h3>Feldstücke ${y}</h3>
      ${from ? `<p class="muted small">Übernommen aus ${from}. Änderungen gelten nur für ${y}, alte Ernten behalten ihre Werte.</p>` : ''}
      <p class="muted small">Name und Fläche in Hektar laut AMA-Mehrfachantrag.</p>
      <div id="fl-rows"></div>
      <p class="muted small" id="fl-sum"></p>
      <button type="button" class="btn btn-block" id="fl-add">＋ Feldstück</button>
      <button type="button" class="btn btn-primary btn-block" id="fl-save">Feldstücke speichern</button>
    </div>
    <form class="card form" id="pr">
      <h3>Ballenpreise Lohnunternehmer ${y}</h3>
      <p class="muted small">Preis je Ballen fürs Pressen und Wickeln. Kosten einer Ernte = Anzahl × Preis.</p>
      ${ERNTE_ARTEN.map(a => `<label>${a} (€ je Ballen)<input name="${a}" inputmode="decimal" value="${esc(String(preise[a] ?? '').replace('.', ','))}"></label>`).join('')}
      ${!preiseMeta[y] && preiseMeta[prevY] ? `<button type="button" class="btn btn-block" id="pr-prev">Preise von ${prevY} übernehmen</button>` : ''}
      <button class="btn btn-primary btn-block">Preise speichern</button>
    </form>`;
  draw();
  $$('[data-ly]').forEach(b => b.addEventListener('click', () => { location.hash = '#/felder/' + b.dataset.ly; }));
  $('#fl-add').addEventListener('click', () => { rows.push({ id: db.newId(), name: '', ha: '' }); draw(); const l = $$('#fl-rows input[data-k="name"]'); l[l.length - 1].focus(); });
  $('#fl-save').addEventListener('click', async () => {
    const clean = rows.filter(f => String(f.name).trim()).map(f => ({ id: f.id, name: String(f.name).trim(), ha: String(f.ha ?? '').trim().replace(',', '.') }));
    felderMeta[y] = clean;
    await db.setMeta('feldstuecke', felderMeta);
    await db.journal('futter', null, null, null, `Feldstücke ${y} gespeichert (${clean.length})`);
    await reload();
    toast('Feldstücke gespeichert');
    viewFelder(y);
  });
  if ($('#pr-prev')) $('#pr-prev').addEventListener('click', () => {
    ERNTE_ARTEN.forEach(a => { $(`#pr input[name="${a}"]`).value = String(preiseMeta[prevY][a] ?? '').replace('.', ','); });
  });
  $('#pr').addEventListener('submit', async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    const p = {};
    ERNTE_ARTEN.forEach(a => { const v = String(f.get(a) || '').trim().replace(',', '.'); if (v !== '' && Number.isFinite(Number(v))) p[a] = Number(v); });
    preiseMeta[y] = p;
    await db.setMeta('ballenpreise', preiseMeta);
    await reload();
    toast('Ballenpreise gespeichert');
    viewFelder(y);
  });
}

// Jahresliste: PDF und CSV für Claude am PC, ZIP mit Belegen zum Archivieren
function viewFutterExport(arg) {
  const y = arg || futterYear || todayIso().slice(0, 4);
  setTitle('Jahresliste Futter ' + y);
  const list = () => futter.filter(r => yearOf(r) === y);
  main().innerHTML = `
    <a class="back" href="#/futter/${y}">‹ Futter</a>
    ${yearChips(y, 'data-ey')}
    <div class="card form">
      <p>${list().length} Buchungen in ${y}: Ernte, Zukauf, Verkauf und Sonstiges mit dem Lohnunternehmer, je Zeile mit Datum, Ballen, Preis, Betrag und ob bezahlt.</p>
      <button class="btn btn-primary btn-block" id="e-pdf">📄 Jahresliste als PDF</button>
      <button class="btn btn-block" id="e-csv">📊 Jahresliste als CSV (Excel, für Claude am PC)</button>
      <button class="btn btn-block" id="e-zip">🗜 ZIP zum Archivieren (Liste, PDF und Belege)</button>
    </div>
    <p class="muted small">Die Datei landet im Teilen-Menü (Mail, Drive) bzw. in den Downloads.</p>`;
  $$('[data-ey]').forEach(b => b.addEventListener('click', () => { location.hash = '#/futterexport/' + b.dataset.ey; }));
  const csv = () => toCsv(LISTE_HEAD, listeRows(list(), preiseMeta, felderMeta));
  $('#e-pdf').addEventListener('click', async () => {
    if (!list().length) { toast(`In ${y} gibt es keine Buchungen.`); return; }
    const blob = futterPdf(y, list());
    if (!blob) return;
    const r = await shareOrDownload(new File([blob], `Futter-Jahresliste_${y}.pdf`, { type: 'application/pdf' }), 'Futter ' + y);
    if (r === 'downloaded') toast('PDF gespeichert (Downloads)');
  });
  $('#e-csv').addEventListener('click', async () => {
    if (!list().length) { toast(`In ${y} gibt es keine Buchungen.`); return; }
    const r = await shareOrDownload(new File([csv()], `Futter-Jahresliste_${y}.csv`, { type: 'text/csv' }), 'Futter ' + y);
    if (r === 'downloaded') toast('CSV gespeichert (Downloads)');
  });
  $('#e-zip').addEventListener('click', async () => {
    const l = list();
    if (!l.length) { toast(`In ${y} gibt es keine Buchungen.`); return; }
    toast('ZIP wird erstellt …');
    const ids = new Set(l.map(r => r.id));
    const belege = (await db.getAll('files')).filter(x => ids.has(x.futterId));
    const files = [{ name: `Futter-Jahresliste_${y}.csv`, data: csv() }];
    const pdf = futterPdf(y, l, true);
    if (pdf) files.push({ name: `Futter-Jahresliste_${y}.pdf`, data: pdf });
    belege.forEach((x, i) => {
      const r = l.find(z => z.id === x.futterId);
      const ext = (x.name.match(/\.[a-z0-9]{2,4}$/i) || [x.type === 'application/pdf' ? '.pdf' : '.jpg'])[0];
      if (x.blob) files.push({ name: `Belege/${r.date}_${safeName(TYP[r.typ].label)}_${i + 1}${ext}`, data: x.blob });
    });
    const res = await shareOrDownload(new File([await makeZip(files)], `Herdenmanager-Futter_${y}.zip`, { type: 'application/zip' }), 'Futter ' + y);
    if (res === 'aborted') return;
    toast(res === 'shared' ? 'ZIP übergeben' : 'ZIP gespeichert (Downloads)');
    if (belege.length && await confirmDlg(`Exportiert. Sollen die ${belege.length} Belege von ${y} jetzt vom Handy entfernt werden, um Platz zu sparen? Die Buchungen und die Jahresübersicht bleiben in der App. Nur machen, wenn die ZIP-Datei sicher am PC liegt.`, 'Belege entfernen', true)) {
      for (const x of belege) await db.del('files', x.id);
      toast('Belege entfernt');
    }
  });
}

function futterPdf(y, list, silent = false) {
  if (!window.jspdf) { if (!silent) toast('PDF-Baustein fehlt. App einmal mit Internet öffnen.'); return null; }
  const s = jahresSumme(list, preiseMeta, felderMeta);
  const sorted = sortListe(list);
  const rows = listeRows(sorted, preiseMeta, felderMeta);
  const cut = typ => rows.filter((_, i) => sorted[i].typ === typ);
  const n = v => v === '' || v === null || v === undefined ? '' : typeof v === 'number' ? v.toLocaleString('de-AT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : v;
  const sections = [];
  const e = cut('ernte');
  if (e.length) sections.push({ title: `Eigene Ernte (${s.ernteBallen} Ballen · ${euro(s.luGesamt)})`, head: ['Pressen', 'Art', 'Schn.', 'Ballen', '€/Ballen', 'Betrag', 'bezahlt', 'Feldstücke', 'Lager / Qualität'],
    body: e.map(r => [r[1], r[2], r[3], r[5], n(r[6]), n(r[7]), r[8] === 'ja' ? r[9] || 'ja' : 'offen', r[11], [r[13], r[14]].filter(Boolean).join(' · ')]) });
  const z = cut('zukauf');
  if (z.length) sections.push({ title: `Zukauf (${s.zukBallen} Ballen · ${euro(s.zukBetrag)})`, head: ['Datum', 'Art', 'Form', 'Ballen', '€/Ballen', 'Betrag', 'bezahlt', 'Verkäufer', 'Notiz'],
    body: z.map(r => [r[1], r[2], [r[4], r[19]].filter(Boolean).join(', '), r[5], n(r[6]), n(r[7]), r[8] === 'ja' ? r[9] || 'ja' : 'offen', r[10], r[20]]) });
  const v = cut('verkauf');
  if (v.length) sections.push({ title: `Verkauf (${s.verBallen} Ballen · ${euro(s.verBetrag)})`, head: ['Datum', 'Art', 'Ballen', '€/Ballen', 'Betrag', 'Geld erh.', 'Käufer', 'Notiz'],
    body: v.map(r => [r[1], r[2], r[5], n(r[6]), n(r[7]), r[8] === 'ja' ? r[9] || 'ja' : 'offen', r[10], r[20]]) });
  const l = cut('lu');
  if (l.length) sections.push({ title: 'Lohnunternehmer sonstiges', head: ['Datum', 'Was', 'Betrag', 'bezahlt', 'Art', 'Notiz'],
    body: l.map(r => [r[1], r[2], n(r[7]), r[8] === 'ja' ? r[9] || 'ja' : 'offen', r[0].includes('Gutschrift') ? 'Gutschrift' : 'Rechnung', r[20]]) });
  if (s.gruppen.length) sections.push({ title: 'Ballen je Feldstück', head: ['Feldstück(e)', 'Fläche (ha)', 'Ballen je Art', 'Ballen gesamt'],
    body: s.gruppen.map(g => [g.name, g.ha ? String(Math.round(g.ha * 100) / 100).replace('.', ',') : '', Object.entries(g.arten).map(([a, c]) => `${a} ${c}`).join(', '), g.gesamt]) });
  return buildTablePdf({ title: `Futter-Jahresliste ${y}`, subtitle: `Stand ${fmtDate(todayIso())} · Lohnunternehmer offen: ${euro(s.luOffen + s.sonstOffen)}`, sections });
}

// ---------- Start ----------
async function init() {
  await reload();
  window.addEventListener('hashchange', route);
  route();
  await checkSharedFile();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(reg => {
      reg.update().catch(() => {});
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        nw && nw.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) {
            const bar = $('#update');
            bar.hidden = false;
            bar.querySelector('button').onclick = () => location.reload();
          }
        });
      });
    }).catch(() => {});
  }
}

init();

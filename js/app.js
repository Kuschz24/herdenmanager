// Herdenmanager – Etappe 1: Tierkartei, AMA-Import, Notizen, Fotos, Tierliste (PDF), Sicherung, Zuletzt erfasst
import * as db from './db.js';
import { esc, todayIso, fmtDate, fmtDateTime, ageText, daysBetween, omParts, normOm, shortOm, animalLabel, sexText, parseDate } from './util.js';
import { decodeBytes, parseAmaCsv } from './csv.js';
import { buildTierlistePdf } from './pdf.js';
import { createBackupFile, markBackupDone, lastBackup, readBackupFile, restoreBackup } from './backup.js';

export const APP_VERSION = '1.2.2';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const main = () => $('#main');

const ABGANG_ARTEN = ['Schlachtung', 'Verkauf zur Weitermast', 'Verendung', 'Sonstiges'];
const ROLLEN = { kuh: 'Kuh', kalb: 'Kalb', sonstige: 'Sonstiges Tier' };

let animals = [];
let byId = {};
let listFilter = { text: '', role: 'alle', order: 'alt' };
let archFilter = { text: '', von: '', bis: '', kuh: '', order: 'neu' };
let importState = null;

// ---------- Daten ----------
async function reload() {
  animals = await db.getAll('animals');
  byId = Object.fromEntries(animals.map(a => [a.id, a]));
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

function confirmDlg(text, okLabel = 'Ja', danger = false) {
  return modal(`<p class="dlg-text">${esc(text)}</p>
    <div class="btn-row"><button class="btn" data-close="">Abbrechen</button>
    <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-close="ok">${esc(okLabel)}</button></div>`)
    .then(v => v === 'ok');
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
  $$('.nav a').forEach(a => a.classList.toggle('active', a.dataset.nav === (name === 'tier' || name === 'start' ? 'tiere' : name)));
  window.scrollTo(0, 0);
  const views = { buchungen: viewBuchungen, start: viewTiere, tiere: viewTiere, archiv: viewArchiv, tier: viewTier, mehr: viewMehr,
    import: viewImport, sicherung: viewSicherung, einstellungen: viewEinstellungen };
  (views[name] || viewTiere)(arg ? decodeURIComponent(arg) : undefined);
}

function setTitle(t) { $('#title').textContent = t; }

// ---------- Start: Zuletzt erfasst + Sicherungs-Erinnerung ----------
// Letzte Buchungen (früher Startseite): die zuletzt erfassten Einträge
async function viewBuchungen() {
  setTitle('Letzte Buchungen');
  const count = await db.getMeta('recentCount', 5);
  const recent = await recentEntries(count);
  main().innerHTML = `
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

const KIND_ICON = { tier: '🐄', notiz: '📝', foto: '📷', import: '📥', abgang: '📦' };

function recentHtml(j) {
  const a = j.animalId ? byId[j.animalId] : null;
  let text = j.label;
  if (j.kind === 'notiz' && j.ref) text = `Notiz: ${j.ref.text.slice(0, 60)}${j.ref.text.length > 60 ? '…' : ''}`;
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
    if (a.zitzen !== undefined && a.zitzen !== null && a.zitzen !== '' && Number(a.zitzen) < 4) sub.push(badge(`${a.zitzen} Zitzen`, 'b-warn'));
  } else if (a.role === 'kalb') {
    // Mutter/Amme stehen im Datenblatt; in der Übersicht nur das Schild „Ammenkalb“
    sub.push(ageText(a.birth, ageAt));
  } else {
    sub.push(ageText(a.birth, ageAt));
  }
  if (a.status === 'archiv') sub.push(badge(a.abgang ? `${a.abgang.art} ${fmtDate(a.abgang.datum)}` : 'Archiv', 'b-arch'));
  return `<a class="row" href="#/tier/${encodeURIComponent(a.id)}">
    ${a.role === 'kuh' ? '<span class="row-icon">🐄</span>' : sexIcon(a)}
    <span class="row-main"><b>${esc(a.name || '(ohne Name)')}</b> ${omHtml(a.om)}${a.role === 'kalb' && a.damType === 'amme' ? ' ' + badge('Ammenkalb', 'b-amme') : ''}
      <small>${sub.join(' · ')}</small></span>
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
    ${animals.length === 0 ? `<div class="card empty">
      <p><b>Noch keine Tiere erfasst.</b></p>
      <p>Am schnellsten geht es mit der AMA-Tierliste.</p>
      <a class="btn btn-primary btn-block" href="#/import">AMA-Tierliste importieren</a></div>` : ''}
    <div class="chips">
      ${['kuh', 'kalb', 'alle'].map(r => `<button class="chip ${listFilter.role === r ? 'on' : ''}" data-role="${r}">${r === 'alle' ? 'Alle' : r === 'kuh' ? 'Kühe' : 'Kälber'} <b>${cnt[r]}</b></button>`).join('')}
    </div>
    <div class="toolbar">
      <input type="search" id="q" placeholder="Suchen: Name oder Nummer" value="${esc(listFilter.text)}">
    </div>
    <div class="sortbar">${orderButton(listFilter.order, [['alt', 'Älteste zuerst'], ['jung', 'Jüngste zuerst']])}</div>
    <div class="list" id="tlist"></div>
    <button class="fab" id="add" aria-label="Tier hinzufügen">＋</button>`;
  const draw = () => {
    let list = active().filter(a => matches(a, listFilter.text));
    if (listFilter.role !== 'alle') list = list.filter(a => a.role === listFilter.role);
    const groups = listFilter.role === 'alle'
      ? [['Kühe', list.filter(a => a.role === 'kuh')], ['Kälber', list.filter(a => a.role === 'kalb')], ['Weitere', list.filter(a => a.role !== 'kuh' && a.role !== 'kalb')]]
      : [['', list]];
    $('#tlist').innerHTML = list.length ? groups.filter(g => g[1].length).map(([t, l]) =>
      (t ? `<h3>${t} (${l.length})</h3>` : '') + sortByAge(l, listFilter.order).map(animalRow).join('')).join('')
      : `<p class="muted">${animals.length ? 'Kein Tier gefunden.' : 'Noch keine Tiere. Unter Mehr → AMA-Import einlesen.'}</p>`;
  };
  draw();
  $('#q').addEventListener('input', e => { listFilter.text = e.target.value; draw(); });
  $$('.chip').forEach(c => c.addEventListener('click', () => { listFilter.role = c.dataset.role; viewTiere(); }));
  $('#order').addEventListener('click', () => { listFilter.order = listFilter.order === 'alt' ? 'jung' : 'alt'; viewTiere(); });
  $('#add').addEventListener('click', () => editAnimal(null));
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
    <div class="sortbar">${orderButton(f.order, [['neu', 'Neueste Abgänge zuerst'], ['alt', 'Älteste Abgänge zuerst']])}</div>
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

  const zitzen = a.role === 'kuh' ? `<div class="card ${a.zitzen !== undefined && a.zitzen !== null && a.zitzen !== '' && Number(a.zitzen) < 4 ? 'warn' : ''}">
    <h3>Intakte Zitzen</h3>
    <div class="seg" id="zitzen">${[0, 1, 2, 3, 4].map(n => `<button class="${String(a.zitzen) === String(n) ? 'on' : ''}" data-n="${n}">${n}</button>`).join('')}</div>
    <p class="muted small">${a.zitzenDatum ? 'Zuletzt geändert am ' + fmtDate(a.zitzenDatum) : 'Noch nicht erfasst.'}</p></div>` : '';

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
    ${zitzen}
    ${family}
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
    a.zitzen = Number(b.dataset.n);
    a.zitzenDatum = todayIso();
    await saveAnimal(a, `Zitzen: ${a.zitzen}`);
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
  return [[kids.length > 1 ? 'Kälber' : 'Kalb', kids.length ? kids.map(k => `${esc(k.name || '')} <span class="om"><b>${esc(shortOm(k.om))}</b></span>${k.damType === 'amme' ? ' ' + badge('Ammenkalb', 'b-amme') : ''}`).join('<br>') : '<span class="muted">kein Kalb</span>']];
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

function editAbgang(a) {
  modal(`<h2>Abgang: ${esc(a.name || shortOm(a.om))}</h2><form id="gf" class="form">
    <label>Datum<input type="date" name="datum" value="${todayIso()}" required></label>
    <label>Art<select name="art">${ABGANG_ARTEN.map(x => `<option>${x}</option>`).join('')}</select></label>
    <label>Notiz<textarea name="notiz" rows="3"></textarea></label>
    <p class="muted small">Das Tier wandert mit allen Notizen und Fotos ins Archiv.</p>
    <div class="btn-row"><button type="button" class="btn" data-close="">Abbrechen</button><button class="btn btn-primary">Ins Archiv</button></div>
  </form>`, (wrap, close) => {
    $('#gf', wrap).addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(e.target);
      a.status = 'archiv';
      a.abgang = { datum: f.get('datum'), art: f.get('art'), notiz: f.get('notiz').trim() };
      a.updated = Date.now();
      await db.put('animals', a);
      await db.journal('abgang', 'animals', a.id, a.id, `Abgang: ${a.abgang.art}`);
      await reload();
      close();
      toast('Ins Archiv verschoben');
      route();
    });
  });
}

async function deleteAnimal(a) {
  if (!await confirmDlg(`${a.name || a.om} mit allen Notizen und Fotos endgültig löschen? Das geht nicht rückgängig. Für geschlachtete oder verkaufte Tiere besser „Abgang eintragen“ verwenden.`, 'Endgültig löschen', true)) return;
  for (const n of await db.byIndex('notes', 'animalId', a.id)) await db.del('notes', n.id);
  for (const p of await db.byIndex('photos', 'animalId', a.id)) await db.del('photos', p.id);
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
      <a class="row" href="#/import"><span class="row-icon">📥</span><span class="row-main"><b>AMA-Tierliste importieren</b><small>CSV aus eAMA einlesen oder abgleichen</small></span><span class="row-go">›</span></a>
      <button class="row" id="pdf"><span class="row-icon">📄</span><span class="row-main"><b>Tierliste als PDF</b><small>tagesaktuell, zum Drucken oder Teilen</small></span><span class="row-go">›</span></button>
      <a class="row" href="#/sicherung"><span class="row-icon">💾</span><span class="row-main"><b>Datensicherung</b><small>${last ? 'Letzte Sicherung: ' + fmtDateTime(last) : 'Noch keine Sicherung'}</small></span><span class="row-go">›</span></a>
      <a class="row" href="#/archiv"><span class="row-icon">📦</span><span class="row-main"><b>Archiv</b><small>abgegangene Tiere</small></span><span class="row-go">›</span></a>
      <a class="row" href="#/einstellungen"><span class="row-icon">⚙️</span><span class="row-main"><b>Einstellungen</b></span><span class="row-go">›</span></a>
    </div>
    <p class="muted small">Herdenmanager Version ${APP_VERSION} · Etappe 1. Alle Daten liegen nur auf diesem Handy.</p>`;
  $('#pdf').addEventListener('click', makePdf);
}

async function makePdf() {
  if (!window.jspdf) { toast('PDF-Baustein fehlt. App einmal mit Internet öffnen.'); return; }
  const act = active();
  const blob = buildTierlistePdf({
    cows: cowsActive(),
    calves: sortAnimals(act.filter(a => a.role === 'kalb')).sort((a, b) => (b.birth || '').localeCompare(a.birth || '')),
    others: sortAnimals(act.filter(a => a.role !== 'kuh' && a.role !== 'kalb')),
    byId, currentCalf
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
    if (!await confirmDlg(`Sicherung vom ${fmtDateTime(Date.parse(data.created))} zurückspielen? Sie enthält ${c.animals} Tiere, ${c.notes} Notizen und ${c.photos} Fotos. ${check} Alle Daten auf diesem Handy werden ersetzt.`, 'Zurückspielen', true)) return;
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
    toast('Einstellungen gespeichert');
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
  st.neu.filter(n => n.role === 'kuh').forEach(n => list.push({ id: n.id, om: n.om, label: animalLabel(n) }));
  return list;
}

function viewImport() {
  setTitle('AMA-Import');
  if (!importState) {
    main().innerHTML = `
      <a class="back" href="#/mehr">‹ Mehr</a>
      <div class="card">
        <h3>So geht's</h3>
        <ol class="steps">
          <li>Im eAMA die Tierliste (Bestandsliste) als <b>CSV</b> herunterladen.</li>
          <li>Hier auf „Datei auswählen“ tippen und die CSV-Datei wählen (meist im Ordner Downloads). Oder in der Dateien-App die Datei über „Teilen“ an den Herdenmanager schicken.</li>
          <li>Die Vorschau prüfen und mit „Übernehmen“ bestätigen.</li>
        </ol>
        <button class="btn btn-primary btn-block" id="pick">Datei auswählen</button>
        <p class="muted small">Der Import ergänzt nur. Eigene Eingaben wie Namen, Notizen, Fotos oder Mutter-Zuordnungen werden nie still überschrieben.</p>
      </div>`;
    $('#pick').addEventListener('click', async () => {
      const file = await pickFile('.csv,.txt,text/csv,text/plain,text/comma-separated-values,application/vnd.ms-excel');
      if (file) await loadImportFile(file);
    });
    return;
  }
  drawImportPreview();
}

async function loadImportFile(file) {
  try {
    const text = decodeBytes(await file.arrayBuffer());
    if (/^\s*\{/.test(text) && text.includes('herdenmanager-sicherung')) { await askRestore(file); return; }
    const parsed = parseAmaCsv(text);
    if (!parsed.rows.length) throw new Error('In der Datei wurden keine Tiere gefunden.');
    importState = buildImportState(parsed);
    importState.fileName = file.name;
    location.hash = '#/import';
    drawImportPreview();
  } catch (e) {
    toast(e.message);
  }
}

function drawImportPreview() {
  const st = importState;
  setTitle('AMA-Import');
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

  main().innerHTML = `
    <div class="card">
      <p><b>${esc(st.fileName || 'AMA-Datei')}</b>: ${st.parsed.rows.length} Tiere gelesen.</p>
      <p>${st.neu.length} neu · ${changed.length} mit Änderungen · ${unchanged} unverändert · ${st.missing.length} Abgänge</p>
      ${st.parsed.problems.length ? `<p class="warn-text">${st.parsed.problems.map(esc).join('<br>')}</p>` : ''}
    </div>
    ${st.neu.length ? `<h2>Neue Tiere (${st.neu.length})</h2><p class="muted small">Die Rolle ist nach dem Alter vorgeschlagen (unter einem Jahr = Kalb) und lässt sich ändern.</p>${newHtml}` : ''}
    ${changed.length ? `<h2>Bekannte Tiere mit Änderungen (${changed.length})</h2>${knownHtml}` : ''}
    ${st.missing.length ? `<h2>Abgänge laut AMA (${st.missing.length})</h2><p class="muted small">Diese Tiere fehlen in der AMA-Liste. Bitte Art und Datum des Abgangs angeben, sie wandern dann ins Archiv.</p>${missHtml}` : ''}
    <div class="btn-row sticky"><button class="btn" id="cancel">Abbrechen</button><button class="btn btn-primary" id="apply">Übernehmen</button></div>`;

  $$('[data-role]').forEach(s => s.addEventListener('change', () => { st.neu[s.dataset.role].role = s.value; drawImportPreview(); }));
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
  $('#cancel').addEventListener('click', () => { importState = null; location.hash = '#/mehr'; });
  $('#apply').addEventListener('click', applyImport);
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
  for (const n of st.neu) {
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
  await db.putMany('animals', out);
  const label = `AMA-Import: ${st.neu.length} neu, ${filled} ergänzt, ${archived} ins Archiv`;
  await db.journal('import', null, null, null, label);
  requestPersist();
  await reload();
  importState = null;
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
    const blob = await res.blob();
    await cache.delete('shared-file');
    await loadImportFile(new File([blob], name));
  } catch (e) {
    toast('Geteilte Datei konnte nicht gelesen werden');
  }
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

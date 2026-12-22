// Einlesen der AMA-Tierliste (CSV, Semikolon). Erkennt die Spalten an der Kopfzeile.
import { parseDate, normOm } from './util.js';

export function decodeBytes(buf) {
  const bytes = new Uint8Array(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '');
  } catch (e) {
    // Excel speichert unter Windows oft in Windows-1252
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function splitLine(line, delim) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map(s => s.trim());
}

const norm = s => s.toLowerCase().replace(/[^a-zäöüß]/g, '');

function findCol(header, tests) {
  return header.findIndex(h => tests.some(t => norm(h).includes(t)));
}

export function parseAmaCsv(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim() !== '');
  if (!lines.length) throw new Error('Die Datei ist leer.');
  const first = lines[0];
  const delim = [';', '\t', ','].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const header = splitLine(first, delim);
  const col = {
    info: findCol(header, ['info']),
    om: findCol(header, ['ohrmarke', 'lom']),
    birth: findCol(header, ['geburt']),
    sex: findCol(header, ['geschl']),
    breed: findCol(header, ['rasse']),
    mother: findCol(header, ['ommutter', 'mutter']),
    zugang: findCol(header, ['zugang', 'nachzucht'])
  };
  if (col.om < 0) throw new Error('Keine Spalte „Ohrmarke“ gefunden. Ist das die Tierliste aus eAMA?');
  // "OM-Mutter" darf nicht als Ohrmarke erkannt werden
  if (col.om === col.mother) {
    col.om = header.findIndex((h, i) => i !== col.mother && norm(h).includes('ohrmarke'));
  }
  const rows = [];
  const problems = [];
  for (let i = 1; i < lines.length; i++) {
    const f = splitLine(lines[i], delim);
    const get = k => (col[k] >= 0 ? (f[col[k]] || '') : '');
    const omName = get('om');
    if (!omName) continue;
    const m = omName.match(/^\s*([A-Za-z]{2}\s*[\d\s]+)\s*(?:-\s*(.*))?$/);
    const om = normOm(m ? m[1] : omName);
    const name = m && m[2] ? m[2].trim() : '';
    if (!/^[A-Z]{2}\d{6,}$/.test(om)) { problems.push(`Zeile ${i + 1}: Ohrmarke „${omName}“ nicht erkannt`); continue; }
    const sexRaw = get('sex').toUpperCase();
    const zug = get('zugang');
    rows.push({
      line: i + 1,
      info: get('info'),
      om,
      name,
      birth: parseDate(get('birth')),
      sex: sexRaw.startsWith('M') ? 'M' : sexRaw.startsWith('W') ? 'W' : '',
      breed: get('breed'),
      motherOm: normOm(get('mother')),
      origin: /nachzucht/i.test(zug) ? 'nachzucht' : (parseDate(zug) ? 'zukauf' : ''),
      zugang: parseDate(zug)
    });
  }
  return { rows, problems, header };
}

// RDV-Liste (Spalten z. B. "Geb-Dat";"Datum letz. Kalbung";"Datum letz. Bel.";"Laktation";"Lebensnummer";"Name";"Sollkalbedatum")
export function isRdvCsv(text) {
  const first = norm((text.split(/\r?\n/)[0] || ''));
  return first.includes('letzbel') || first.includes('sollkalbe');
}

export function parseRdvCsv(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim() !== '');
  const first = lines[0];
  const delim = [';', '\t', ','].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const header = splitLine(first, delim);
  const col = {
    om: findCol(header, ['lebensnummer', 'ohrmarke']),
    name: findCol(header, ['name']),
    kalbung: findCol(header, ['letzkalb']),
    bel: findCol(header, ['letzbel']),
    lakt: findCol(header, ['laktation']),
    soll: findCol(header, ['sollkalbe'])
  };
  if (col.om < 0) throw new Error('Keine Spalte „Lebensnummer“ gefunden.');
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const f = splitLine(lines[i], delim);
    const get = k => (col[k] >= 0 ? (f[col[k]] || '').trim() : '');
    const om = normOm(get('om'));
    if (!/^[A-Z]{2}\d{6,}$/.test(om)) continue;
    rows.push({ om, name: get('name'), kalbung: parseDate(get('kalbung')), bel: parseDate(get('bel')),
      lakt: Number(get('lakt')) || 0, soll: parseDate(get('soll')) });
  }
  return { rows };
}

// Nachtrag-Datei: einzelne Angaben je Tier, z. B. von Claude aus Antworten im Chat erstellt.
// Erste Zeile „Herdenmanager-Nachtrag“, danach Kopfzeile Ohrmarke;Name;Art;Datum;Wert;Notiz
// Arten: TU (Wert positiv/negativ), Belegung (Wert „geschätzt“ möglich, Notiz = Stier/Herkunft; oder Wert „Stier=…“, dann bleibt die Notiz Notiz),
// Kalbung (Wert = Verlauf, z. B. Totgeburt), Brunst, Kastration (Wert „entfällt“ möglich), Schlachttermin,
// Behandlung (Wert = Wartezeit in Tagen, Notiz = Mittel; oder Wert „Art=Impfung|Durch=Tierarzt|Mittel=…|Wartezeit=0“),
// Tier (neues Tier oder fehlende Angaben ergänzen, Datum = Geburt, darf fehlen, Wert z. B. „Rolle=Kalb, Geschlecht=M, Rasse=PI, Amme=AT…, Zugang=29.03.2026“),
// Abgang (Wert = Schlachtung / Verkauf zur Weitermast / Verendung / Sonstiges, Notiz; oder mit Daten
// „Art=Schlachtung|Kategorie=…|Warm=…|Kalt=…|HK=U|FK=2|Preis=7,70|Wert=…|Brutto=…“ bzw. „Art=Verkauf zur Weitermast|Händler=…|Gewicht=…|Preis=…“)
// Mehrere Angaben im Wert mit „|“ trennen, wenn Kommazahlen vorkommen.
export function isNachtragCsv(text) {
  return /^\s*"?herdenmanager-nachtrag/i.test(text);
}

const NACH_ARTEN = { tu: 'tu', trachtigkeitsuntersuchung: 'tu', trächtigkeitsuntersuchung: 'tu', belegung: 'belegung', kalbung: 'kalbung',
  brunst: 'brunst', kastration: 'kastration', schlachttermin: 'schlachttermin', schlachtung: 'schlachttermin', behandlung: 'behandlung',
  tier: 'tier', neuestier: 'tier', abgang: 'abgang' };

export function parseNachtragCsv(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim() !== '').slice(1);
  // Zeile „Format;2“ (ab v4.3.0): ältere App-Versionen lehnen solche Dateien ab, statt sie falsch zu lesen
  const fmt = (lines[0] || '').match(/^\s*"?format"?\s*;\s*"?(\d+)/i);
  if (fmt) {
    if (Number(fmt[1]) > 2) throw new Error('Diese Nachtrag-Datei braucht eine neuere App-Version.');
    lines.shift();
  }
  if (!lines.length) throw new Error('Die Nachtrag-Datei ist leer.');
  const first = lines[0];
  const delim = [';', '\t', ','].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const header = splitLine(first, delim);
  const col = {
    om: findCol(header, ['ohrmarke', 'lebensnummer']),
    name: findCol(header, ['name']),
    art: findCol(header, ['art']),
    date: findCol(header, ['datum']),
    wert: findCol(header, ['wert', 'ergebnis']),
    note: findCol(header, ['notiz'])
  };
  if (col.om < 0 || col.art < 0) throw new Error('Nachtrag-Datei: Spalten „Ohrmarke“ und „Art“ fehlen.');
  const rows = [];
  const problems = [];
  for (let i = 1; i < lines.length; i++) {
    const f = splitLine(lines[i], delim);
    const get = k => (col[k] >= 0 ? (f[col[k]] || '').trim() : '');
    const om = normOm(get('om'));
    const artRaw = get('art');
    const art = NACH_ARTEN[artRaw.toLowerCase().replace(/[^a-zäöüß]/g, '')];
    const date = parseDate(get('date'));
    if (!/^[A-Z]{2}\d{6,}$/.test(om)) { problems.push(`Zeile ${i + 2}: Ohrmarke „${get('om')}“ nicht erkannt`); continue; }
    if (!art) { problems.push(`Zeile ${i + 2}: Art „${artRaw}“ unbekannt`); continue; }
    const wert = get('wert');
    if (!date && !(art === 'tier' && !get('date')) && !(art === 'kastration' && /entf/i.test(wert))) { problems.push(`Zeile ${i + 2}: Datum fehlt oder ist ungültig`); continue; }
    rows.push({ line: i + 2, om, name: get('name'), art, date, wert, note: get('note') });
  }
  return { rows, problems };
}

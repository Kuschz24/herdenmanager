// Etappe 3: Schlachtabrechnung (PDF „Gutschrift - Schlachttiere“) auslesen.
// Die PDF wird am Handy gelesen (pdf.js im Ordner vendor), nichts verlässt das Gerät.
// Aufbau laut Michaels Beispiel: Kopf mit Gutschriftsdatum, Lieferdatum, Gutschriftsnummer;
// Tabelle je Tier: SNR, Kategorie, Ohrmarke, Geb.Dat., LebG, WarmG, KaltG, %Aus, HK, FK, FF, Preis/kg(€), Wert (€), Mwst;
// Abzüge; Netto, Mwst., Gutschriftsbetrag; Bruttopreisinformation je Tier (Gewicht, Preis brutto, Wert brutto).
import { parseDate } from './util.js';

let pdfjsPromise = null;
function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('../vendor/pdfjs/pdf.min.mjs').then(m => {
      m.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
      return m;
    });
  }
  return pdfjsPromise;
}

// Text der PDF mit Position: [{ str, x, y, w }] – Seiten untereinander (y fällt nach unten)
export async function pdfItems(file) {
  const pdfjs = await loadPdfJs();
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const out = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      out.push({ str: it.str.trim(), x: it.transform[4], y: it.transform[5] - (p - 1) * 2000, w: it.width || 0 });
    }
  }
  await doc.destroy();
  return out;
}

export function num(s) {
  if (s === undefined || s === null) return null;
  const t = String(s).replace(/[€%\s]/g, '').replace(/kg$/i, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

const OM_RE = /\b([A-Z]{2})[\s\u00a0]?(\d(?:[\s\u00a0]?\d){7,13})\b/;
const normOm = s => s.toUpperCase().replace(/[\s\u00a0]+/g, '');
// Ohrmarke in einer Zeile finden, auch wenn sie mit anderem Text in einem Stück steht
function findOm(l) {
  for (const it of l.items) {
    const m = it.str.toUpperCase().match(OM_RE);
    if (m) return { it, om: normOm(m[0]), prefix: it.str.slice(0, m.index).trim() };
  }
  return null;
}

// Zeilen: Einträge mit (fast) gleicher Höhe, von oben nach unten, links nach rechts
function lines(items) {
  const sorted = items.slice().sort((a, b) => b.y - a.y || a.x - b.x);
  const out = [];
  for (const it of sorted) {
    const l = out.length ? out[out.length - 1] : null;
    if (l && Math.abs(l.y - it.y) <= 2.5) l.items.push(it);
    else out.push({ y: it.y, items: [it] });
  }
  out.forEach(l => { l.items.sort((a, b) => a.x - b.x); l.text = l.items.map(i => i.str).join(' '); });
  return out;
}

const center = it => it.x + it.w / 2;

// Wert rechts neben einer Beschriftung in derselben Zeile
function valueAfter(ls, label) {
  for (const l of ls) {
    const i = l.items.findIndex(it => it.str.replace(/\s+/g, '').toLowerCase().startsWith(label.toLowerCase()));
    if (i >= 0 && l.items[i + 1]) return { value: l.items[i + 1].str, line: l, rest: l.items.slice(i + 1) };
  }
  return null;
}

const COLS = { snr: /^SNR$/i, kategorie: /^Kategorie$/i, om: /^Ohrmarke$/i, geb: /^Geb/i, lebG: /^LebG$/i, warmG: /^WarmG$/i,
  kaltG: /^KaltG$/i, aus: /^%Aus$/i, hk: /^HK$/i, fk: /^FK$/i, ff: /^FF$/i, preisKg: /^Preis\/kg/i, wert: /^Wert/i, mwst: /^Mwst$/i };

export function parseAbrechnung(items) {
  const ls = lines(items);
  const res = { tiere: [], abzuege: [], fehler: [] };
  const vd = (lbl) => { const v = valueAfter(ls, lbl); return v ? v.value : ''; };
  res.gutschriftDatum = parseDate(vd('Gutschriftsdatum'));
  res.lieferDatum = parseDate(vd('Lieferdatum'));
  res.nummer = vd('Gutschriftsnummer');
  res.titel = (ls.find(l => /Gutschrift/i.test(l.text)) || {}).text || '';

  // Kopfzeile der Tiertabelle
  const hi = ls.findIndex(l => l.items.some(i => COLS.om.test(i.str)) && l.items.some(i => COLS.kategorie.test(i.str)));
  if (hi < 0) { res.fehler.push('Tabelle mit Ohrmarken nicht gefunden.'); return res; }
  const cols = [];
  for (const it of ls[hi].items) for (const [k, re] of Object.entries(COLS)) if (re.test(it.str) && !cols.some(c => c.k === k)) { cols.push({ k, c: center(it), x: it.x }); break; }
  const nearest = it => {
    // Ohrmarke und Kategorie stehen links, Zahlen meist rechtsbündig: nächste Spaltenmitte
    let best = null;
    for (const c of cols) { const d = Math.abs(center(it) - c.c); if (!best || d < best.d) best = { k: c.k, d }; }
    return best ? best.k : null;
  };
  const kat = cols.find(c => c.k === 'kategorie');
  const omCol = cols.find(c => c.k === 'om');

  let brutto = -1;
  for (let i = hi + 1; i < ls.length; i++) {
    const l = ls[i];
    if (/Bruttopreisinformation/i.test(l.text)) { brutto = i; break; }
    const found = findOm(l);
    if (!found) continue;
    const omIt = found.it;
    const t = { om: found.om };
    const katParts = found.prefix ? [found.prefix.replace(/^\d+\s+/, '')] : [];
    for (const it of l.items) {
      if (it === omIt) continue;
      // Kategorie: Text zwischen SNR und Ohrmarke
      if (kat && omCol && it.x >= kat.x - 4 && it.x + it.w <= omIt.x + 2 && !/^\d+$/.test(it.str)) { katParts.push(it.str); continue; }
      const k = nearest(it);
      if (!k || k === 'kategorie' || k === 'om') continue;
      t[k] = it.str;
    }
    const tier = {
      om: t.om, kategorie: katParts.join(' ').trim(), snr: t.snr || '', geb: parseDate(t.geb || ''),
      lebG: num(t.lebG), warmG: num(t.warmG), kaltG: num(t.kaltG), ausbeute: num(t.aus),
      hk: (t.hk || '').toUpperCase(), fk: t.fk || '', ff: t.ff || '',
      preisKg: num(t.preisKg), wert: num(t.wert), mwstSatz: num(t.mwst)
    };
    res.tiere.push(tier);
  }

  // Abzüge: Zeilen zwischen „Bezeichnung“ und „Netto“
  const bi = ls.findIndex(l => l.items.some(i => /^Bezeichnung$/i.test(i.str)));
  const ni = ls.findIndex(l => l.items.some(i => /^Netto:?$/i.test(i.str)));
  if (bi >= 0 && ni > bi) {
    for (let i = bi + 1; i < ni; i++) {
      const l = ls[i];
      const txt = l.items.filter(it => num(it.str) === null && !/^%$/.test(it.str)).map(it => it.str).join(' ').trim();
      const nums = l.items.map(it => num(it.str)).filter(n => n !== null);
      // Wert (€) ist die vorletzte Zahl (danach kommt der Mwst-Satz), bei fehlendem Satz die letzte
      const neg = nums.filter(n => n < 0);
      if (txt && neg.length) res.abzuege.push({ text: txt, wert: neg[neg.length - 1] });
    }
  }
  const lastNum = lbl => {
    const l = ls.find(x => x.items.some(i => i.str.replace(/\s/g, '').toLowerCase().startsWith(lbl.toLowerCase())));
    if (!l) return null;
    const nums = l.items.map(i => num(i.str)).filter(n => n !== null);
    return nums.length ? nums[nums.length - 1] : null;
  };
  res.netto = lastNum('Netto');
  res.mwst = lastNum('Mwst.');
  res.gutschrift = lastNum('Gutschriftsbetrag');
  res.abzugSumme = res.abzuege.reduce((s, a) => s + a.wert, 0);

  // Bruttopreisinformation je Tier
  if (brutto >= 0) {
    for (let i = brutto + 1; i < ls.length; i++) {
      const l = ls[i];
      const found = findOm(l);
      if (!found) continue;
      const omIt = found.it;
      const om = found.om;
      const nums = l.items.filter(it => it.x > omIt.x).map(it => num(it.str)).filter(n => n !== null);
      const t = res.tiere.find(x => x.om === om);
      if (t && nums.length >= 2) {
        t.bruttoGewicht = nums[0];
        t.bruttoKg = nums[1];
        t.bruttoWert = nums.length >= 3 ? nums[nums.length - 1] : Math.round(nums[0] * nums[1] * 100) / 100;
      }
    }
  }
  // Nur ein Tier: Gutschriftsbetrag gehört ganz zu ihm
  if (res.tiere.length === 1 && res.gutschrift !== null && !res.tiere[0].bruttoWert) res.tiere[0].bruttoWert = res.gutschrift;
  if (!res.tiere.length) res.fehler.push('Kein Tier mit Ohrmarke gefunden.');
  return res;
}

export async function readAbrechnung(file) {
  const items = await pdfItems(file);
  if (!items.length) throw new Error('In der PDF ist kein Text lesbar (eingescannt?). Bitte die Werte von Hand eintragen.');
  return parseAbrechnung(items);
}

// Fleischklasse kurz, z. B. „U2“ (Handelsklasse + Fettklasse)
export function klasse(s) {
  if (!s) return '';
  return `${s.hk || ''}${s.fk || ''}`;
}

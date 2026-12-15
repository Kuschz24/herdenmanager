// Etappe 4: Futter und Lohnunternehmer – Berechnungen ohne Oberfläche.
// Einheit ist immer „Ballen“. Eigene Ernte: immer Rundballen, gepresst und gewickelt vom Lohnunternehmer (LU).
import { addDays, fmtDate } from './util.js';

export const ERNTE_ARTEN = ['Heu', 'Grummet', 'Silo'];
export const ZUKAUF_ARTEN = ['Heu', 'Grummet', 'Silo', 'Stroh', 'Mais'];
export const VERKAUF_ARTEN = ['Silo', 'Heu', 'Grummet'];
export const QUALITAET = ['optimal', 'zu feucht', 'zu trocken', 'verregnet'];
export const TYP = {
  ernte: { label: 'Ernte', icon: '🌾' },
  zukauf: { label: 'Zukauf', icon: '🛒' },
  verkauf: { label: 'Verkauf', icon: '💶' },
  lu: { label: 'Lohnunternehmer sonstiges', icon: '🧾' }
};
export const FUTTER_DEFAULTS = { zahlTage: 30 };

export const yearOf = r => (r.date || '').slice(0, 4);
const num = v => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
const round2 = n => Math.round(n * 100) / 100;

export function euro(n) {
  if (n === null || n === undefined || n === '') return '–';
  return Number(n).toLocaleString('de-AT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
}

// Feldstücke je Jahr. Fehlt ein Jahr, gilt die Liste des letzten Jahres davor (Übernahme zu Jahresbeginn).
export function feldListe(meta, year) {
  if (meta[year]) return { list: meta[year], from: null };
  const prev = Object.keys(meta).filter(y => y < year && meta[y].length).sort().pop();
  if (prev) return { list: meta[prev].map(f => ({ ...f })), from: prev };
  return { list: [], from: null };
}

export function ballenPreis(preise, year, art) {
  const p = preise[year] && preise[year][art];
  return p === undefined || p === null || p === '' ? null : num(p);
}

// Betrag einer Buchung (positiv). null = Preis fehlt noch.
export function betragOf(r, preise) {
  if (r.typ === 'ernte') {
    const p = ballenPreis(preise, yearOf(r), r.art);
    return p === null ? null : round2(num(r.anzahl) * p);
  }
  if (r.typ === 'zukauf' || r.typ === 'verkauf') return round2(num(r.anzahl) * num(r.preis));
  if (r.typ === 'lu') return round2(num(r.betrag));
  return 0;
}

export function futterTitle(r) {
  if (r.typ === 'ernte') return `Ernte: ${r.anzahl} ${r.art}ballen${r.schnitt ? ` · ${r.schnitt}. Schnitt` : ''}`;
  if (r.typ === 'zukauf') return `Zukauf: ${r.anzahl} ${r.art}ballen${r.form ? ` (${r.form})` : ''}${r.partner ? ' · ' + r.partner : ''}`;
  if (r.typ === 'verkauf') return `Verkauf: ${r.anzahl} ${r.art}ballen${r.partner ? ' · ' + r.partner : ''}`;
  if (r.typ === 'lu') return `LU: ${r.text || 'Sonstiges'}`;
  return 'Futter';
}

// Feldstücke einer Ernte als Text (Namen wie zum Zeitpunkt der Ernte im jeweiligen Jahr)
export function felderOf(r, meta) {
  const { list } = feldListe(meta, yearOf(r));
  const byId = Object.fromEntries(list.map(f => [f.id, f]));
  return (r.felder || []).map((id, i) => byId[id] || (r.felderInfo && r.felderInfo[i]) || { id, name: '?', ha: '' });
}

// Offene Beträge beim Lohnunternehmer: Ernten und sonstige LU-Rechnungen, die ich noch zahlen muss
export function offenLu(list, preise) {
  const items = list.filter(r => !r.bezahlt && (r.typ === 'ernte' || (r.typ === 'lu' && r.richtung !== 'bekomme')))
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  let ballen = 0, betrag = 0, ohnePreis = 0;
  items.forEach(r => {
    if (r.typ === 'ernte') ballen += num(r.anzahl);
    const b = betragOf(r, preise);
    if (b === null) ohnePreis++; else betrag += b;
  });
  return { items, ballen, betrag: round2(betrag), ohnePreis, oldest: items.length ? items[0].date : null };
}

// Zahlungs-Erinnerungen: eine einzige für den LU (sobald der älteste offene Posten X Tage alt ist),
// dazu je Verkäufer (Zukauf) bzw. Käufer (Verkauf), wenn dort etwas offen ist.
export function futterTermine(list, preise, set) {
  const out = [];
  const tage = Number(set.zahlTage) || FUTTER_DEFAULTS.zahlTage;
  const push = t => { t.key = `${t.kind}::${t.date}:${t.ref || ''}`; t.animalId = ''; t.open = true; t.action = 'futter'; out.push(t); };
  const lu = offenLu(list, preise);
  if (lu.items.length) {
    const teile = [];
    if (lu.ballen) teile.push(`${lu.ballen} Ballen offen`);
    const sonst = lu.items.filter(r => r.typ === 'lu').length;
    if (sonst) teile.push(`${sonst} sonstige ${sonst === 1 ? 'Rechnung' : 'Rechnungen'}`);
    teile.push(euro(lu.betrag) + (lu.ohnePreis ? ' (ohne fehlende Ballenpreise)' : ''));
    push({ kind: 'zahlung', ref: 'lu', date: addDays(lu.oldest, tage), title: 'Lohnunternehmer bezahlen',
      detail: `${teile.join(' · ')} · ältester Posten vom ${fmtDate(lu.oldest)}` });
  }
  for (const typ of ['zukauf', 'verkauf']) {
    const groups = {};
    list.filter(r => r.typ === typ && !r.bezahlt).forEach(r => { const k = r.partner || '–'; (groups[k] = groups[k] || []).push(r); });
    for (const [p, items] of Object.entries(groups)) {
      items.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
      const ballen = items.reduce((s, r) => s + num(r.anzahl), 0);
      const betrag = items.reduce((s, r) => s + (betragOf(r, preise) || 0), 0);
      push({ kind: 'zahlung', ref: typ + ':' + p, date: addDays(items[0].date, tage),
        title: typ === 'zukauf' ? `Zukauf bezahlen${p !== '–' ? ': ' + p : ''}` : `Geld für verkaufte Ballen${p !== '–' ? ': ' + p : ''}`,
        detail: `${ballen} Ballen · ${euro(betrag)} · seit ${fmtDate(items[0].date)}` });
    }
  }
  return out;
}

// Jahresübersicht
export function jahresSumme(list, preise, meta) {
  const ernte = list.filter(r => r.typ === 'ernte');
  const artSchnitt = {};
  const artSum = {};
  ernte.forEach(r => {
    const k = `${r.art}|${r.schnitt || ''}`;
    artSchnitt[k] = (artSchnitt[k] || 0) + num(r.anzahl);
    artSum[r.art] = (artSum[r.art] || 0) + num(r.anzahl);
  });
  // je Feldstück bzw. Feldstücksgruppe (eine Ernte über mehrere Feldstücke wird nicht aufgeteilt)
  const gruppen = {};
  ernte.forEach(r => {
    const f = felderOf(r, meta);
    const name = f.length ? f.map(x => x.name).join(' + ') : 'ohne Feldstück';
    const ha = f.reduce((s, x) => s + num(x.ha), 0);
    const g = gruppen[name] = gruppen[name] || { name, ha, arten: {}, gesamt: 0 };
    g.arten[r.art] = (g.arten[r.art] || 0) + num(r.anzahl);
    g.gesamt += num(r.anzahl);
  });
  let luGesamt = 0, luBezahlt = 0, ohnePreis = [];
  ernte.forEach(r => {
    const b = betragOf(r, preise);
    if (b === null) { if (!ohnePreis.includes(r.art)) ohnePreis.push(r.art); return; }
    luGesamt += b; if (r.bezahlt) luBezahlt += b;
  });
  const luSonst = list.filter(r => r.typ === 'lu');
  const sonstZahle = luSonst.filter(r => r.richtung !== 'bekomme').reduce((s, r) => s + num(r.betrag), 0);
  const sonstBekomme = luSonst.filter(r => r.richtung === 'bekomme').reduce((s, r) => s + num(r.betrag), 0);
  const sonstOffen = luSonst.filter(r => !r.bezahlt && r.richtung !== 'bekomme').reduce((s, r) => s + num(r.betrag), 0);
  const zuk = list.filter(r => r.typ === 'zukauf');
  const zukArt = {};
  zuk.forEach(r => { const z = zukArt[r.art] = zukArt[r.art] || { ballen: 0, betrag: 0 }; z.ballen += num(r.anzahl); z.betrag += betragOf(r, preise); });
  const ver = list.filter(r => r.typ === 'verkauf');
  const verArt = {};
  ver.forEach(r => { const z = verArt[r.art] = verArt[r.art] || { ballen: 0, betrag: 0 }; z.ballen += num(r.anzahl); z.betrag += betragOf(r, preise); });
  return {
    ernteBallen: ernte.reduce((s, r) => s + num(r.anzahl), 0), artSchnitt, artSum, gruppen: Object.values(gruppen).sort((a, b) => b.gesamt - a.gesamt),
    luGesamt: round2(luGesamt), luBezahlt: round2(luBezahlt), luOffen: round2(luGesamt - luBezahlt), ohnePreis,
    sonstZahle: round2(sonstZahle), sonstBekomme: round2(sonstBekomme), sonstOffen: round2(sonstOffen),
    zukArt, zukBallen: zuk.reduce((s, r) => s + num(r.anzahl), 0), zukBetrag: round2(zuk.reduce((s, r) => s + betragOf(r, preise), 0)),
    verArt, verBallen: ver.reduce((s, r) => s + num(r.anzahl), 0), verBetrag: round2(ver.reduce((s, r) => s + betragOf(r, preise), 0))
  };
}

// Eine Zeile je Buchung für CSV und PDF (Jahresliste für Claude am PC)
export const LISTE_HEAD = ['Bereich', 'Datum', 'Art', 'Schnitt', 'Form', 'Anzahl Ballen', 'Preis je Ballen (€)', 'Betrag (€)', 'Bezahlt', 'Bezahlt am',
  'Lohnunternehmer / Verkäufer / Käufer', 'Feldstücke', 'Fläche (ha)', 'Lagerort', 'Qualität', 'Mähen', 'Kreiseln', 'Schwaden', 'Pressen Uhrzeit', 'Größe / Gewicht', 'Notiz'];

const dt = x => x && x.date ? fmtDate(x.date) + (x.time ? ' ' + x.time : '') : '';

const ORDER = { ernte: 1, zukauf: 2, verkauf: 3, lu: 4 };
export function sortListe(list) {
  return list.slice().sort((a, b) => (ORDER[a.typ] - ORDER[b.typ]) || (a.date || '').localeCompare(b.date || ''));
}

export function listeRows(list, preise, meta) {
  return sortListe(list).map(r => {
    const f = r.typ === 'ernte' ? felderOf(r, meta) : [];
    const b = betragOf(r, preise);
    const preis = r.typ === 'ernte' ? ballenPreis(preise, yearOf(r), r.art) : r.typ === 'lu' ? null : num(r.preis);
    const bereich = r.typ === 'lu' ? (r.richtung === 'bekomme' ? 'LU sonstiges (Gutschrift)' : 'LU sonstiges') : TYP[r.typ].label;
    return [bereich, fmtDate(r.date), r.typ === 'lu' ? r.text || '' : r.art || '', r.schnitt ? r.schnitt + '.' : '', r.typ === 'ernte' ? 'rund' : r.form || '',
      r.typ === 'lu' ? '' : num(r.anzahl), preis === null ? '' : preis, b === null ? '' : b,
      r.bezahlt ? 'ja' : 'nein', r.bezahlt ? fmtDate(r.bezahltAm) : '',
      r.typ === 'ernte' || r.typ === 'lu' ? 'Lohnunternehmer' : r.partner || '',
      f.map(x => x.name).join(' + '), f.length ? round2(f.reduce((s, x) => s + num(x.ha), 0)) : '',
      r.lager || '', (r.qualitaet || []).join(', '), dt(r.maehen), dt(r.kreiseln), dt(r.schwaden), r.typ === 'ernte' ? r.time || '' : '', r.groesse || '', r.note || ''];
  });
}


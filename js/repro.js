// Etappe 2: Fruchtbarkeit, Wartezeiten und Termine.
// Reine Berechnungen ohne Anzeige: bekommt Tiere, Ereignisse und Einstellungen, liefert Zustand und Termine.
import { addDays, daysBetween, todayIso, fmtDate, fmtShort, kwText, weekday } from './util.js';
import { SCHLACHT_DEFAULTS, schlachtTermine, feiertag } from './schlacht.js';

// Standardwerte, alle unter Mehr → Einstellungen änderbar
export const DEFAULTS = {
  tragezeit: 286,        // Tage Trächtigkeit (laut RDV-Liste von Michael: Belegung bis Sollkalbedatum)
  tuTage: 30,            // Trächtigkeitsuntersuchung … Tage nach Belegung (frühestens Tag 30)
  kalbVorwarnung: 14,    // Tage vor der erwarteten Kalbung
  brunstIntervall: 21,   // Tage, je Kuh änderbar
  brunstVorlauf: 2,      // Tage vor der erwarteten Brunst erinnern
  belegAb: 40,           // frühestens ab Tag … nach der Kalbung belegen
  zielZkz: 365,          // Ziel-Zwischenkalbezeit
  kastrationTage: 30,    // Erinnerung Kastration (nur männliche Kälber) im Alter von … Tagen
  ...SCHLACHT_DEFAULTS   // Etappe 3: Schlachtplanung
};

export const EVENT_TYPES = {
  brunst: { label: 'Brunst', icon: '💗' },
  belegung: { label: 'Belegung', icon: '💉' },
  tu: { label: 'Trächtigkeitsuntersuchung', short: 'TU', icon: '🔍' },
  kalbung: { label: 'Kalbung', icon: '🐣' },
  behandlung: { label: 'Behandlung', icon: '🩺' },
  kastration: { label: 'Kastration', icon: '✂️' },
  termin: { label: 'Eigener Termin', icon: '📌' }
};

export const BEHANDLUNG_ARTEN = ['Medikament', 'Fruchtbarkeitsbehandlung', 'Impfung', 'Entwurmung', 'Klauenpflege', 'Selen-Bolus', 'smaXtec-Bolus', 'Sonstiges'];
// Wer hat behandelt? Ersetzt die frühere Art „Tierarzt-Behandlung“ (v4.1.0)
export const BEHANDLUNG_DURCH = { tierarzt: 'Tierarzt', eigen: 'Eigenbehandlung' };
// Behandlung aus der Zeit vor v4.1.0, bei der noch Tierarzt/Eigenbehandlung fehlt
export const behandlungOffen = e => e.type === 'behandlung' && (!BEHANDLUNG_DURCH[e.durch] || !BEHANDLUNG_ARTEN.includes(e.art));

const byDate = (a, b) => (a.date || '').localeCompare(b.date || '') || (a.created || 0) - (b.created || 0);

export function eventsOf(events, animalId) {
  return events.filter(e => e.animalId === animalId).sort(byDate);
}

// Kalbedaten einer Kuh: eingetragene Kalbungen und Geburtsdaten ihrer leiblichen Kälber (auch im Archiv).
// Zwillinge oder doppelte Einträge innerhalb von 3 Tagen zählen als eine Kalbung.
export function calvingDates(cow, animals, evs) {
  const dates = evs.filter(e => e.type === 'kalbung').map(e => e.date);
  animals.filter(k => k.role === 'kalb' && k.damType !== 'amme' && k.birth &&
    (k.damId === cow.id || (k.motherOm && k.motherOm === cow.om))).forEach(k => dates.push(k.birth));
  const sorted = [...new Set(dates.filter(Boolean))].sort();
  const out = [];
  for (const d of sorted) {
    if (out.length && daysBetween(out[out.length - 1], d) <= 3) continue;
    out.push(d);
  }
  return out;
}

// Gescheiterte Belegungen einer Kuh über alle Zyklen (Set mit Ereignis-Nummern):
// - danach kam eine negative TU (vor der nächsten Belegung), oder
// - sie musste vor der nächsten Kalbung noch einmal belegt werden.
// Steht die Kalbung schon fest, gilt die Belegung als erfolgreich, die zeitlich am besten zur Kalbung passt.
export function failedBelegungen(evs, calvings, tragezeit) {
  const failed = new Set();
  const bels = evs.filter(e => e.type === 'belegung');
  const grenzen = [...calvings, null]; // null = laufender Zyklus
  grenzen.forEach((ende, z) => {
    const start = z ? calvings[z - 1] : '';
    const list = bels.filter(e => e.date > start && (!ende || e.date <= ende));
    let ok = null;
    if (ende) {
      const abw = e => Math.abs(daysBetween(e.date, ende) - tragezeit);
      ok = list.filter(e => abw(e) <= 25).sort((a, b) => abw(a) - abw(b))[0] || null;
    }
    list.forEach((b, i) => {
      const next = list[i + 1];
      const neg = evs.some(e => e.type === 'tu' && e.result === 'negativ' && e.date >= b.date && (!next || e.date < next.date) && (!ende || e.date <= ende));
      // zweite Besamung in derselben Brunst (bis 3 Tage) ist kein neuer Versuch nach einem Fehlschlag
      const nochmal = !!next && daysBetween(b.date, next.date) > 3;
      if (ok ? Math.abs(daysBetween(b.date, ok.date)) > 3 : (neg || nochmal)) failed.add(b.id);
    });
  });
  return failed;
}

// Zustand einer Kuh im aktuellen Zyklus (seit der letzten Kalbung)
export function cowState(cow, animals, allEvents, set, today = todayIso()) {
  const evs = eventsOf(allEvents, cow.id);
  const calvings = calvingDates(cow, animals, evs);
  const lastCalving = calvings[calvings.length - 1] || null;
  const cyc = evs.filter(e => !lastCalving || e.date > lastCalving);
  const belegungen = cyc.filter(e => e.type === 'belegung');
  const tragezeit = Number(cow.tragezeit) || set.tragezeit;
  // Gescheiterte Belegungen zählen nur noch für die Statistik als Versuch, nicht mehr als laufende Belegung.
  const failedAll = failedBelegungen(evs, calvings, tragezeit);
  const failedIds = new Set(belegungen.filter(b => failedAll.has(b.id)).map(b => b.id));
  const lastAny = belegungen[belegungen.length - 1] || null;
  const lastBel = lastAny && !failedIds.has(lastAny.id) ? lastAny : null;
  const tu = lastBel ? cyc.filter(e => e.type === 'tu' && e.result !== 'negativ' && e.date >= lastBel.date).pop() || null : null;
  const negTu = lastAny && !lastBel ? cyc.filter(e => e.type === 'tu' && e.result === 'negativ' && e.date >= lastAny.date).pop() || null : null;
  const intervall = Number(cow.brunstIntervall) || set.brunstIntervall;

  let status = 'offen';
  // trächtig erst nach positiver TU; ein Sollkalbedatum aus der RDV-Liste allein bestätigt nichts
  if (lastBel) status = tu ? 'traechtig' : 'belegt';

  const expectedCalving = (status === 'belegt' || status === 'traechtig')
    ? (lastBel.sollKalbung || addDays(lastBel.date, tragezeit)) : null;
  const dpp = lastCalving ? daysBetween(lastCalving, today) : null;
  const belegAbDate = lastCalving ? addDays(lastCalving, set.belegAb) : null;
  const zielDate = lastCalving ? addDays(lastCalving, set.zielZkz - tragezeit) : null;

  // Nächste erwartete Brunst
  let nextBrunst = null;
  const lastHeat = cyc.filter(e => e.type === 'brunst' || e.type === 'belegung').pop() || null;
  if (lastHeat && status !== 'traechtig') {
    if (status === 'belegt') {
      // nach der Belegung: einmal auf Nachstieren achten
      nextBrunst = addDays(lastHeat.date, intervall);
    } else {
      // offen oder leer: im Brunstrhythmus weiterrechnen, bis das Datum nicht mehr als den Vorlauf zurückliegt
      let d = addDays(lastHeat.date, intervall);
      let guard = 0;
      while (daysBetween(d, today) > set.brunstVorlauf + 1 && guard++ < 40) d = addDays(d, intervall);
      nextBrunst = d;
    }
  }

  // Zwischenkalbezeiten
  const zkz = [];
  for (let i = 1; i < calvings.length; i++) zkz.push(daysBetween(calvings[i - 1], calvings[i]));
  const zkzAvg = zkz.length ? Math.round(zkz.reduce((s, x) => s + x, 0) / zkz.length) : null;

  // Belegungsversuche je Trächtigkeit: Belegungen zwischen zwei Kalbungen (abgeschlossene Zyklen)
  const versuche = [];
  for (let i = 1; i < calvings.length; i++) {
    const n = evs.filter(e => e.type === 'belegung' && !e.geschaetzt && e.date > calvings[i - 1] && e.date <= calvings[i]).length;
    if (n) versuche.push(n);
  }
  // laufender Zyklus zählt mit, sobald die Trächtigkeit per TU bestätigt ist
  // geschätzte Belegungen (z. B. Natursprung im Herkunftsbetrieb) zählen nicht als Versuch
  const belEcht = belegungen.filter(e => !e.geschaetzt).length;
  if (status === 'traechtig' && belEcht) versuche.push(belEcht);
  const fruchtbBeh = evs.filter(e => e.type === 'behandlung' && e.art === 'Fruchtbarkeitsbehandlung');

  return {
    status, failedIds, failedAll, belegungenGesamt: evs.filter(e => e.type === 'belegung' && !e.geschaetzt).length, negTu, lastCalving, calvings, dpp, belegAbDate, zielDate, belegungen, lastBel, tu, tragezeit, intervall,
    expectedCalving, vorlaeufig: status === 'belegt', nextBrunst, zkz, zkzLast: zkz[zkz.length - 1] ?? null, zkzAvg,
    versucheZyklus: belEcht, versuche, versucheAvg: versuche.length ? versuche.reduce((s, x) => s + x, 0) / versuche.length : null,
    fruchtbBehZyklus: fruchtbBeh.filter(e => !lastCalving || e.date > lastCalving).length,
    fruchtbBehGesamt: fruchtbBeh.length
  };
}

export const STATUS_TEXT = { offen: 'nicht belegt', belegt: 'belegt', traechtig: 'trächtig' };

// Frühester Tag für eine Trächtigkeitsuntersuchung nach der Belegung
export const TU_MIN_TAGE = 30;

// Laufende Wartezeit (essbares Gewebe) eines Tieres: letztes Enddatum ab heute, sonst null
export function wartezeitBis(animalId, allEvents, today = todayIso()) {
  let bis = null;
  for (const e of allEvents) {
    if (e.animalId !== animalId || e.type !== 'behandlung') continue;
    const wz = Number(e.wartezeit) || 0;
    if (wz <= 0) continue;
    const end = addDays(e.date, wz);
    if (end >= today && (!bis || end > bis)) bis = end;
  }
  return bis;
}

// Alle Termine berechnen. Ergebnis: [{ key, date, animalId, kind, title, detail, open, action }]
// open = bleibt als „überfällig“ stehen, bis es erledigt ist
export function buildTermine(animals, allEvents, set, today = todayIso()) {
  const out = [];
  const act = animals.filter(a => a.status !== 'archiv');
  const push = (t) => { t.key = `${t.kind}:${t.animalId || ''}:${t.date}:${t.ref || ''}`; out.push(t); };

  for (const cow of act.filter(a => a.role === 'kuh')) {
    const st = cowState(cow, animals, allEvents, set, today);
    // Kuh „wird nicht mehr belegt“: keine Termine für Belegung und Brunst
    const ende = !!cow.keineBelegung;
    if (!ende && st.status === 'offen' && st.lastCalving && !st.negTu) {
      // Ein Termin „Belegung“, Erinnerung am frühestmöglichen Tag; darunter frühester und optimaler Zeitpunkt
      push({ kind: 'belegung', date: st.belegAbDate, animalId: cow.id, title: 'Belegung',
        detail: `frühestens ${fmtDate(st.belegAbDate)} (Tag ${set.belegAb}) · optimal ${fmtDate(st.zielDate)} (ZKZ ${set.zielZkz})`, open: true, action: 'belegung' });
    }
    if (!ende && st.status === 'offen' && st.negTu) {
      push({ kind: 'neu-belegen', date: st.negTu.date, animalId: cow.id, title: 'Neu belegen (TU negativ)',
        detail: 'Eventuell Fruchtbarkeitsbehandlung mit dem Tierarzt besprechen', open: true, action: 'belegung', ref: st.negTu.id });
    }
    if (!ende && st.nextBrunst) {
      const um = st.status === 'belegt';
      // bleibt vom Vorlauf bis gleich viele Tage nach dem erwarteten Tag täglich stehen (Standard: Tag 19 bis 23)
      push({ kind: 'brunst', date: addDays(st.nextBrunst, -set.brunstVorlauf), until: addDays(st.nextBrunst, set.brunstVorlauf), animalId: cow.id,
        title: um ? 'Auf Nachstieren achten' : 'Brunst beobachten',
        detail: `Brunst erwartet am ${fmtDate(st.nextBrunst)}`, open: false, action: 'brunst' });
    }
    if (st.status === 'belegt') {
      push({ kind: 'tu', date: addDays(st.lastBel.date, Math.max(TU_MIN_TAGE, set.tuTage)), animalId: cow.id, title: 'Trächtigkeitsuntersuchung',
        detail: `Belegung vom ${fmtDate(st.lastBel.date)}`, open: true, action: 'tu', ref: st.lastBel.id });
    }
    if (st.expectedCalving) {
      const vorl = st.vorlaeufig ? ' (noch nicht bestätigt)' : '';
      const vw = Number(set.kalbVorwarnung);
      // bleibt bis zum Vortag stehen und zählt herunter; am erwarteten Tag steht die Kalbung selbst da
      if (vw > 0) push({ kind: 'kalb-vor', date: addDays(st.expectedCalving, -vw), until: addDays(st.expectedCalving, -1), animalId: cow.id,
        title: `Kalbung in ${vw} ${vw === 1 ? 'Tag' : 'Tagen'}`,
        titleAt: d => { const n = daysBetween(d, st.expectedCalving); return n === 1 ? 'Kalbung morgen erwartet' : `Kalbung in ${n} Tagen`; },
        detail: `erwartet am ${fmtDate(st.expectedCalving)}${vorl}`, open: false, action: 'kalbung' });
      push({ kind: 'kalbung', date: st.expectedCalving, animalId: cow.id, title: 'Kalbung erwartet',
        detail: `Belegung vom ${fmtDate(st.lastBel.date)}${vorl}`, open: true, action: 'kalbung' });
    }
  }

  // Kastration männlicher Kälber
  for (const k of act.filter(a => a.role === 'kalb' && a.sex === 'M' && a.birth && !a.keineKastration)) {
    if (allEvents.some(e => e.animalId === k.id && e.type === 'kastration')) continue;
    push({ kind: 'kastration', date: addDays(k.birth, set.kastrationTage), animalId: k.id, title: 'Kastration',
      detail: `geb. ${fmtDate(k.birth)}`, open: true, action: 'kastration' });
  }

  // Ende der Wartezeit
  const actIds = new Set(act.map(a => a.id));
  for (const e of allEvents) {
    if (e.type !== 'behandlung' || !(Number(e.wartezeit) > 0) || !actIds.has(e.animalId)) continue;
    push({ kind: 'wartezeit', date: addDays(e.date, Number(e.wartezeit)), animalId: e.animalId, title: 'Wartezeit endet',
      detail: `${e.mittel || e.art || 'Behandlung'} vom ${fmtShort(e.date)}`, open: false, ref: e.id });
  }

  // Vergebene Schlachttermine der Kälber
  for (const k of act.filter(a => a.schlachtDatum)) {
    const wz = wartezeitBis(k.id, allEvents, today);
    const vw = Number(set.schlachtVorwarnung ?? 7);
    // bleibt bis zum Vortag stehen und zählt herunter; am Schlachttag steht die Schlachtung selbst da
    if (vw > 0) push({ kind: 'schlacht-vor', date: addDays(k.schlachtDatum, -vw), until: addDays(k.schlachtDatum, -1), animalId: k.id,
      title: `Schlachtung in ${vw} ${vw === 1 ? 'Tag' : 'Tagen'}`,
      titleAt: d => { const n = daysBetween(d, k.schlachtDatum); return n === 1 ? 'Schlachtung morgen' : `Schlachtung in ${n} Tagen`; },
      detail: `am ${weekday(k.schlachtDatum)} ${fmtDate(k.schlachtDatum)} (${kwText(k.schlachtDatum)})${k.schlachtNotiz ? ' · ' + k.schlachtNotiz : ''}`, open: false });
    push({ kind: 'schlachtung', date: k.schlachtDatum, animalId: k.id, title: `Schlachtung (${kwText(k.schlachtDatum)})`,
      detail: (k.schlachtNotiz || (k.role === 'kalb' ? `geb. ${fmtDate(k.birth)}` : 'Kuh')) + (wz && k.schlachtDatum <= wz ? ` · ⚠ Wartezeit bis ${fmtDate(wz)}` : '')
        + (feiertag(k.schlachtDatum) ? ` · ⚠ Feiertag (${feiertag(k.schlachtDatum)})` : ''), open: true, action: 'abgang' });
  }

  // Etappe 3: Schlachttermin planen und anmelden, zwei Kälber an einer Kuh
  const byId = Object.fromEntries(animals.map(a => [a.id, a]));
  schlachtTermine(act, {
    byId, events: allEvents, set, today,
    stateOf: c => cowState(c, animals, allEvents, set, today),
    calvesOf: c => act.filter(k => k.role === 'kalb' && k.damId === c.id)
  }, push);

  // Eigene Termine
  for (const e of allEvents) {
    if (e.type !== 'termin' || e.erledigt) continue;
    if (e.animalId && !actIds.has(e.animalId)) continue;
    push({ kind: 'termin', date: e.date, animalId: e.animalId || '', title: e.text || 'Termin', detail: e.note || '',
      open: true, ref: e.id, eventId: e.id });
  }
  return out.filter(t => t.date).sort((a, b) => a.date.localeCompare(b.date));
}

// Termine für einen Bereich. range: heute | morgen | woche | monat
export function termineInRange(all, done, range, today = todayIso()) {
  const end = { heute: today, morgen: addDays(today, 1), woche: addDays(today, 7), monat: addDays(today, 30) }[range];
  const start = range === 'morgen' ? addDays(today, 1) : today;
  const isDone = t => !!done[t.key];
  const overdue = range === 'morgen' ? [] : all.filter(t => t.open && t.date < today && !isDone(t));
  const list = all.filter(t => t.date >= start && t.date <= end && !isDone(t)).map(t => (t.titleAt ? { ...t, title: t.titleAt(t.date) } : t));
  // Erinnerungen mit „until“ bleiben bis dahin jeden Tag stehen (z. B. „Schlachtung in X Tagen“)
  all.filter(t => t.until && t.date < start && t.until >= start && !isDone(t))
    .forEach(t => list.unshift({ ...t, date: start, title: t.titleAt ? t.titleAt(start) : t.title }));
  list.sort((a, b) => a.date.localeCompare(b.date));
  return { overdue, list };
}

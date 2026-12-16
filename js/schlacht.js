// Etappe 3: Schlachtplanung der Kälber (Tiroler Jahrling)
// Reine Berechnungen ohne Anzeige. Regeln von Michael (15.12.2026):
// - Kalb ideal 6 Wochen vor der nächsten Kalbung der Mutter bzw. Amme weg, Fenster ±2 Wochen
// - Vorschläge nur an Schlachttagen (Dienstag) und mit Puffer vor dem 1. Geburtstag; von Hand übersteuerbar
// - Vorschlag + Erinnerung erst, wenn die Mutter positiv trächtig ist; vorher nur, wenn das Kalb sonst
//   vor dem regulären Termin die Altersgrenze erreicht (dann nach Altersgrenze), Michael 16.12.
// - Zwei Kälber an einer Kuh: eines geht früher (meist 2–3 Monate), Erinnerung 3 Wochen nach Geburt/Zugang, jeder Wochentag möglich
// - Sammeltransport: höchstens 2 Wochen Abweichung je Richtung, Abweichungen möglichst gleichmäßig verteilen
// - Feiertag am Dienstag: nur Warnung
import { addDays, daysBetween, todayIso, fmtDate, isoOf, weekday, shortOm, kwText } from './util.js';

export const SCHLACHT_DEFAULTS = {
  schlachtWochentag: 2,   // 0 = Sonntag … 2 = Dienstag
  schlachtPuffer: 8,      // Vorschläge mindestens … Tage vor dem 1. Geburtstag (Warnung bei weniger als 8 Tagen)
  schlachtVorKalbung: 42, // Zieltermin … Tage vor der nächsten Kalbung der Mutter
  schlachtFenster: 14,    // Fenster ± Tage um den Zieltermin
  sammelMax: 14,          // Sammeltransport: höchstens … Tage Abweichung vom Zieltermin
  zwillingTage: 21,       // zwei Kälber an einer Kuh: Erinnerung … Tage nach Geburt bzw. Zugang
  planVorlauf: 56,        // spätestens … Tage vor dem Vorschlag an die Anmeldung erinnern
  schlachtVorwarnung: 7   // … Tage vor einem vergebenen Schlachttermin erinnern (Michael 16.12.)
};

const WT_LANG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
export const wochentagName = n => WT_LANG[n] || '';

// ---------- Datum ----------
export function addYears(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y + n, m - 1, d);
  if (dt.getMonth() !== m - 1) dt.setDate(0); // 29.02. → 28.02.
  return isoOf(dt);
}

export function addMonths(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1 + n, 1);
  const last = new Date(dt.getFullYear(), dt.getMonth() + 1, 0).getDate();
  dt.setDate(Math.min(d, last));
  return isoOf(dt);
}

// volle Monate zwischen zwei Daten
export function fullMonths(fromIso, toIso) {
  let n = 0;
  while (n < 400 && addMonths(fromIso, n + 1) <= toIso) n++;
  return n;
}

const dow = iso => new Date(iso + 'T00:00:00').getDay();

// nächster Wochentag wd am oder nach iso
export function nextWeekday(iso, wd) {
  return addDays(iso, (wd - dow(iso) + 7) % 7);
}

// ---------- Feiertage in Österreich ----------
function easterSunday(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const holidayCache = {};
function holidays(y) {
  if (holidayCache[y]) return holidayCache[y];
  const e = easterSunday(y);
  const list = {
    [`${y}-01-01`]: 'Neujahr', [`${y}-01-06`]: 'Heilige Drei Könige', [addDays(e, 1)]: 'Ostermontag',
    [`${y}-05-01`]: 'Staatsfeiertag', [addDays(e, 39)]: 'Christi Himmelfahrt', [addDays(e, 50)]: 'Pfingstmontag',
    [addDays(e, 60)]: 'Fronleichnam', [`${y}-08-15`]: 'Mariä Himmelfahrt', [`${y}-10-26`]: 'Nationalfeiertag',
    [`${y}-11-01`]: 'Allerheiligen', [`${y}-12-08`]: 'Mariä Empfängnis', [`${y}-12-25`]: 'Christtag', [`${y}-12-26`]: 'Stefanitag'
  };
  holidayCache[y] = list;
  return list;
}

export function feiertag(iso) {
  if (!iso) return '';
  return holidays(Number(iso.slice(0, 4)))[iso] || '';
}

// ---------- Wartezeit an einem bestimmten Tag ----------
// Ende der Wartezeit, wenn der Tag in eine Wartezeit fällt, sonst null
export function wartezeitAm(animalId, allEvents, date) {
  let bis = null;
  for (const e of allEvents) {
    if (e.animalId !== animalId || e.type !== 'behandlung') continue;
    const wz = Number(e.wartezeit) || 0;
    if (wz <= 0) continue;
    const end = addDays(e.date, wz);
    if (date >= e.date && date <= end && (!bis || end > bis)) bis = end;
  }
  return bis;
}

// Wann kam das Kalb zur Kuh: leiblich = Geburt, Ammenkalb = Zukauf bzw. Zugang
export function ankunft(k) {
  if (k.damType === 'amme') return k.ammeZukaufDatum || k.zugang || k.birth || '';
  return k.birth || '';
}

// ---------- Plan je Kalb ----------
// ctx: { byId, events, set, stateOf(cow), calvesOf(cow), today }
export function planCalf(k, ctx) {
  const { byId, set, today = todayIso() } = ctx;
  const out = { calf: k, warnings: [] };
  if (!k.birth) { out.basis = 'ohne'; out.basisText = 'Geburtsdatum fehlt'; return out; }
  out.geburtstag = addYears(k.birth, 1);
  out.latest = addDays(out.geburtstag, -set.schlachtPuffer);
  const m = k.damId ? byId[k.damId] : null;
  out.mother = m && m.status !== 'archiv' ? m : null;
  const mw = k.damType === 'amme' ? 'Amme' : 'Mutter';
  if (out.mother) {
    const st = ctx.stateOf(out.mother);
    out.motherState = st;
    if (st.status === 'traechtig' && st.expectedCalving) {
      out.nextCalving = st.expectedCalving;
      out.basis = 'sicher';
      out.basisText = `${mw} trächtig, Kalbung ${fmtDate(st.expectedCalving)}`;
      if (addDays(st.expectedCalving, -set.schlachtVorKalbung) > out.geburtstag) out.jahrVorKalbung = addDays(st.expectedCalving, -set.schlachtVorKalbung);
    } else if (!out.mother.keineBelegung) {
      // Mutter noch nicht trächtig: Vorschlag erst nach positiver TU (Michael 16.12.).
      // Ausnahme: Es ist absehbar, dass das Kalb vor dem regulären Termin (6 Wochen vor der frühestmöglichen
      // nächsten Kalbung) 1 Jahr alt wird → Warnung + Vorschlag nach Altersgrenze (Michael 16.12.).
      const fruehBel = st.belegAbDate && st.belegAbDate > today ? st.belegAbDate : today;
      const fruehKalb = st.expectedCalving || addDays(fruehBel, st.tragezeit);
      const lage = st.expectedCalving ? 'belegt, TU offen' : 'noch nicht belegt';
      // ab diesem Tag ist es klar (stabil, damit der Termin nicht jeden Tag wandert)
      const grenzeBel = addDays(out.geburtstag, set.schlachtVorKalbung - st.tragezeit + 1);
      out.umstieg = st.expectedCalving ? st.lastBel.date
        : (st.belegAbDate && st.belegAbDate >= grenzeBel ? (st.lastCalving || k.birth) : grenzeBel);
      const regulaer = addDays(fruehKalb, -set.schlachtVorKalbung);
      if (regulaer > out.geburtstag) {
        out.basis = 'alter';
        out.jahrVorKalbung = regulaer;
        out.basisText = `${mw} ${lage}: Vorschlag nach Altersgrenze`;
      } else {
        out.basis = 'warten';
        out.basisText = `${mw} ${lage}: Vorschlag, sobald sie trächtig ist (positive TU)`
          + (st.expectedCalving ? '' : `. Ist sie am ${fmtDate(out.umstieg)} noch nicht belegt, wird das Kalb vor dem regulären Termin 1 Jahr alt: dann kommt eine Warnung mit Vorschlag`);
        return out;
      }
    } else {
      out.basis = 'alter';
      out.basisText = `${mw} wird nicht mehr belegt: nur Altersgrenze`;
    }
  } else {
    out.basis = 'alter';
    out.basisText = `${mw} nicht im Bestand: nur Altersgrenze`;
  }
  out.ideal = out.nextCalving ? addDays(out.nextCalving, -set.schlachtVorKalbung) : out.latest;
  out.von = addDays(out.ideal, -set.schlachtFenster);
  out.bis = addDays(out.ideal, set.schlachtFenster);
  out.vorlaeufig = false;

  // Vorschlag: Schlachttag (Dienstag) möglichst nah am Zieltermin, ab morgen, bis spätestens Puffer vor dem Geburtstag, nicht in der Wartezeit
  const start = addDays(today, 1);
  const wd = set.schlachtWochentag;
  const free = d => !wartezeitAm(k.id, ctx.events, d);
  let best = null;
  for (let d = nextWeekday(start, wd); d <= out.latest; d = addDays(d, 7)) {
    if (!free(d)) continue;
    const diff = Math.abs(daysBetween(out.ideal, d));
    if (!best || diff < best.diff) best = { d, diff };
  }
  if (best) out.proposal = best.d;
  else {
    out.keinTermin = true;
    // kein Termin mehr vor der Altersgrenze: nächstmöglicher Schlachttag als Notlösung
    for (let d = nextWeekday(start, wd), i = 0; i < 30; d = addDays(d, 7), i++) if (free(d)) { out.proposal = d; break; }
    out.warnings.push('Kein Vorschlag mehr vor dem 1. Geburtstag möglich. Bitte entscheiden und den Händler frühzeitig informieren.');
  }
  if (out.jahrVorKalbung) out.warnings.push(`Achtung! Das Kalb wird vor dem regulären Schlachttermin 1 Jahr alt (6 Wochen vor der Kalbung der ${mw}: ${out.basis === 'sicher' ? '' : 'frühestens '}${fmtDate(out.jahrVorKalbung)}). Händler frühzeitig informieren.`);
  else if (out.nextCalving && out.ideal > out.latest) out.warnings.push(`Die nächste Kalbung der ${mw} kommt spät: Der Zieltermin (${fmtDate(out.ideal)}) liegt nach der Altersgrenze. Das Kalb muss vorher weg.`);
  if (out.nextCalving && out.bis < start) out.warnings.push(`Der Zieltermin (${fmtDate(out.ideal)}) ist schon vorbei: Die ${mw} kalbt bald, das Kalb sollte möglichst bald weg.`);
  else if (out.nextCalving && !out.jahrVorKalbung && out.proposal && out.proposal < out.von) out.warnings.push('Das Kalb muss früher als ideal weg (Altersgrenze oder Wartezeit), eventuell noch leicht.');
  return out;
}

// Warnungen zu einem Schlachttag eines Kalbes (Texte von Michael abgestimmt)
export function datumWarnungen(k, date, ctx) {
  const w = [];
  if (!date) return w;
  const set = ctx.set;
  if (k.role === 'kalb' && k.birth) {
    const gb = addYears(k.birth, 1);
    if (date < addMonths(k.birth, 9)) {
      const mo = fullMonths(k.birth, date);
      w.push(`Achtung! Kalb ist am Schlachttag erst ${mo} ${mo === 1 ? 'Monat' : 'Monate'} alt, als Jahrling zu jung. Händler frühzeitig informieren.`);
    }
    if (date > gb) w.push('Achtung! Kalb ist am Schlachttag älter als 1 Jahr, als Jahrling zu alt. Händler frühzeitig informieren.');
    else {
      const vor = daysBetween(date, gb);
      if (vor < 8) w.push(vor === 0 ? 'Achtung! Schlachttag ist der 1. Geburtstag.' : `Achtung! Schlachttag nur ${vor} ${vor === 1 ? 'Tag' : 'Tage'} vor dem 1. Geburtstag.`);
    }
  }
  const ft = feiertag(date);
  if (ft) w.push(dow(date) === set.schlachtWochentag
    ? `Achtung! ${wochentagName(set.schlachtWochentag)} ist Feiertag (${ft}).`
    : `Achtung! ${weekday(date)} ${fmtDate(date)} ist Feiertag (${ft}).`);
  const wz = wartezeitAm(k.id, ctx.events, date);
  if (wz) w.push(`Achtung! Der Tag liegt in der Wartezeit (bis ${fmtDate(wz)}).`);
  return w;
}

// Zwei (oder mehr) Kälber an einer Kuh: eines geht früher
export function mehrereKaelber(cows, ctx) {
  const out = [];
  for (const c of cows) {
    const kids = ctx.calvesOf(c);
    if (kids.length < 2) continue;
    const arrivals = kids.map(ankunft).filter(Boolean).sort();
    const last = arrivals[arrivals.length - 1];
    out.push({ cow: c, kids, ab: last ? addDays(last, ctx.set.zwillingTage) : ctx.today || todayIso(),
      erledigt: kids.some(k => k.schlachtDatum) });
  }
  return out;
}

// ---------- Sammeltransport ----------
// plans: Pläne der Kälber ohne Termin; booked: [{ date, animal }] bereits vergebene Termine
// Ergebnis: [{ date, members: [{ plan, dev, devVorschlag }], booked: [animal] }]
export function sammelVorschlaege(plans, booked, ctx) {
  const set = ctx.set;
  const start = addDays(ctx.today || todayIso(), 1);
  const max = set.sammelMax;
  const allowed = p => {
    if (!p.ideal || !p.latest) return new Set();
    const lo = [addDays(p.ideal, -max), start].sort()[1];
    const hi = [addDays(p.ideal, max), p.latest].sort()[0];
    const s = new Set();
    for (let d = lo; d <= hi; d = addDays(d, 1)) if (!wartezeitAm(p.calf.id, ctx.events, d)) s.add(d);
    return s;
  };
  let rest = plans.filter(p => p.ideal && !p.calf.schlachtDatum).map(p => ({ p, ok: allowed(p) }));
  const bookedBy = {};
  booked.filter(b => b.date >= start).forEach(b => { (bookedBy[b.date] = bookedBy[b.date] || []).push(b.animal); });
  const groups = [];
  for (let guard = 0; guard < 50; guard++) {
    const days = new Set(Object.keys(bookedBy));
    rest.forEach(r => r.ok.forEach(d => { if (dow(d) === set.schlachtWochentag) days.add(d); }));
    let best = null;
    for (const d of days) {
      const mem = rest.filter(r => r.ok.has(d));
      const size = mem.length + (bookedBy[d] || []).length;
      if (!mem.length || size < 2) continue;
      const devs = mem.map(r => Math.abs(daysBetween(r.p.ideal, d)));
      const maxDev = Math.max(...devs);
      const sq = devs.reduce((s, x) => s + x * x, 0);
      // möglichst viele Tiere, dann möglichst kleine größte Abweichung (gleichmäßig verteilt), dann kleinste Summe
      if (!best || size > best.size || (size === best.size && (maxDev < best.maxDev || (maxDev === best.maxDev && sq < best.sq))))
        best = { d, mem, size, maxDev, sq };
    }
    if (!best) break;
    groups.push({
      date: best.d, booked: bookedBy[best.d] || [],
      members: best.mem.map(r => ({ plan: r.p, dev: daysBetween(r.p.ideal, best.d), devVorschlag: r.p.proposal ? daysBetween(r.p.proposal, best.d) : null }))
    });
    const used = new Set(best.mem);
    rest = rest.filter(r => !used.has(r));
  }
  return groups.sort((a, b) => a.date.localeCompare(b.date));
}

// ---------- Termine aus der Schlachtplanung ----------
// push(t) wie in repro.buildTermine
export function schlachtTermine(act, ctx, push) {
  const { set } = ctx;
  for (const k of act.filter(a => a.role === 'kalb' && !a.schlachtDatum)) {
    const p = planCalf(k, ctx);
    if (!p.proposal) continue;
    const dates = [addDays(p.proposal, -set.planVorlauf)];
    if (p.basis === 'sicher' && p.motherState && p.motherState.tu) dates.push(p.motherState.tu.date);
    if (p.jahrVorKalbung && p.umstieg) dates.push(p.umstieg);
    const date = dates.sort()[0];
    push({ kind: 'schlacht-planen', date, animalId: k.id, title: p.jahrVorKalbung ? '⚠ Kalb wird vor dem regulären Schlachttermin 1 Jahr alt' : 'Schlachttermin planen und anmelden',
      detail: `Vorschlag ${weekday(p.proposal)} ${fmtDate(p.proposal)} (${kwText(p.proposal)})${p.jahrVorKalbung ? ' · Händler frühzeitig informieren' : ''}`, open: true, action: 'schlachtplan' });
  }
  for (const g of mehrereKaelber(act.filter(a => a.role === 'kuh'), ctx)) {
    if (g.erledigt) continue;
    push({ kind: 'zwei-kaelber', date: g.ab, animalId: g.cow.id, title: `${g.kids.length} Kälber bei der Kuh – eines früher abgeben`,
      detail: `${g.kids.map(k => k.name || shortOm(k.om)).join(', ')} · meist mit 2–3 Monaten, jeder Wochentag möglich`, open: true, action: 'schlachtplan' });
  }
}

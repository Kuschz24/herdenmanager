// Tierliste als PDF (offline, mit jsPDF aus dem Ordner vendor)
import { fmtDate, ageText, todayIso, sexText, shortOm, kwText } from './util.js';

export function buildTierlistePdf({ cows, calves, others, byId, currentCalf, stateOf, sollCell, isTrocken, wartezeit, nextTermin, schlachtVorschlag, isKastriert, zitzenText }) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const today = todayIso();
  doc.setFontSize(16);
  doc.text('Tierliste', 14, 16);
  doc.setFontSize(10);
  doc.text(`Stand ${fmtDate(today)}   ·   ${cows.length} Kühe   ·   ${calves.length} Kälber` +
    (others.length ? `   ·   ${others.length} weitere` : ''), 14, 23);

  const head = { fillColor: [46, 110, 58], textColor: 255, fontStyle: 'bold' };
  let y = 29;

  doc.setFontSize(12);
  doc.text('Kühe', 14, y + 4);
  doc.autoTable({
    startY: y + 6,
    head: [['Nr.', 'Name', 'Alter', 'Zitzen', 'Kalb', 'Trächtig', 'Soll-Kalbung', 'Nächster Termin']],
    body: cows.map(c => {
      const k = currentCalf(c);
      const st = stateOf(c);
      const tr = (st.status === 'traechtig' ? 'ja' : st.status === 'belegt' ? 'belegt' : 'nein') + (c.keineBelegung ? ', nicht mehr belegen' : '');
      const wz = wartezeit(c.id);
      return [shortOm(c.om), c.name || '', ageText(c.birth, today),
        zitzenText ? zitzenText(c) : (c.zitzen == null || c.zitzen === '' ? '' : String(c.zitzen)),
        k ? `${k.name || shortOm(k.om)}${k.damType === 'amme' ? ' (Amme)' : ''}` : (isTrocken(c) ? 'trocken' : '–'),
        tr, st.expectedCalving ? sollCell(st) : '',
        (c.schlachtDatum ? `Schlachtung ${fmtDate(c.schlachtDatum)} (${kwText(c.schlachtDatum)})  ` : '') + (wz ? `Wartezeit bis ${fmtDate(wz)}  ` : '') + nextTermin(c.id)];
    }),
    headStyles: head,
    styles: { fontSize: 8.5, cellPadding: 1.5 },
    columnStyles: { 0: { fontStyle: 'bold' }, 3: { halign: 'center' }, 5: { halign: 'center' } }
  });

  y = doc.lastAutoTable.finalY + 8;
  doc.setFontSize(12);
  doc.text('Kälber', 14, y);
  doc.autoTable({
    startY: y + 2,
    head: [['Nr.', 'Name', 'Geschl.', 'Geburt', 'Alter', 'Mutter / Amme', 'Schlachtung', 'Nächster Termin']],
    body: calves.map(k => {
      const m = k.damId ? byId[k.damId] : null;
      const wz = wartezeit(k.id);
      return [shortOm(k.om), k.name || '', sexText(k.sex) + (isKastriert && isKastriert(k) ? ', kastriert' : ''), fmtDate(k.birth), ageText(k.birth, today),
        (m ? (m.name || shortOm(m.om)) : (k.motherOm ? shortOm(k.motherOm) : '–')) + (k.damType === 'amme' ? ' (Amme)' : ''),
        k.schlachtDatum ? `${fmtDate(k.schlachtDatum)} (${kwText(k.schlachtDatum)})` : (schlachtVorschlag ? schlachtVorschlag(k) : ''),
        (wz ? `Wartezeit bis ${fmtDate(wz)}  ` : '') + nextTermin(k.id)];
    }),
    headStyles: head,
    styles: { fontSize: 8.5, cellPadding: 1.5 },
    columnStyles: { 0: { fontStyle: 'bold' } }
  });

  if (others.length) {
    y = doc.lastAutoTable.finalY + 8;
    doc.setFontSize(12);
    doc.text('Weitere Tiere', 14, y);
    doc.autoTable({
      startY: y + 2,
      head: [['Nr.', 'Name', 'Geschl.', 'Geburt', 'Alter']],
      body: others.map(a => [shortOm(a.om), a.name || '', sexText(a.sex), fmtDate(a.birth), ageText(a.birth, today)]),
      headStyles: head,
      styles: { fontSize: 9, cellPadding: 1.6 }
    });
  }

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFontSize(8);
    doc.setTextColor(120);
    doc.text(`Herdenmanager · ${fmtDate(today)} · Seite ${i}/${pages}`, 14, 290);
  }
  return doc.output('blob');
}

// Einfache Liste als PDF: Titel, Untertitel und Abschnitte mit Tabellen (Terminvorschau, Kalbeliste)
export function buildTablePdf({ title, subtitle, sections }) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const today = todayIso();
  doc.setFontSize(16);
  doc.text(title, 14, 16);
  doc.setFontSize(10);
  doc.text(subtitle || '', 14, 23);
  let y = 29;
  for (const sec of sections) {
    doc.setFontSize(12);
    doc.text(sec.title, 14, y + 4);
    doc.autoTable({
      startY: y + 6,
      head: [sec.head],
      body: sec.body,
      headStyles: { fillColor: [46, 110, 58], textColor: 255, fontStyle: 'bold' },
      styles: { fontSize: 9, cellPadding: 1.6 },
      columnStyles: { 1: { fontStyle: 'bold' } }
    });
    y = doc.lastAutoTable.finalY + 6;
  }
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFontSize(8);
    doc.setTextColor(120);
    doc.text(`Herdenmanager · ${fmtDate(today)} · Seite ${i}/${pages}`, 14, 290);
  }
  return doc.output('blob');
}

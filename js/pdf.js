// Tierliste als PDF (offline, mit jsPDF aus dem Ordner vendor)
import { fmtDate, ageText, todayIso, sexText, shortOm } from './util.js';

export function buildTierlistePdf({ cows, calves, others, byId, currentCalf }) {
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
    head: [['Nr.', 'Name', 'Rasse', 'Geburt', 'Alter', 'Zitzen', 'Kalb', 'Ohrmarke']],
    body: cows.map(c => {
      const k = currentCalf(c);
      return [shortOm(c.om), c.name || '', c.breed || '', fmtDate(c.birth), ageText(c.birth, today),
        c.zitzen == null || c.zitzen === '' ? '' : String(c.zitzen),
        k ? `${k.name || shortOm(k.om)}${k.damType === 'amme' ? ' (Amme)' : ''}` : '–', c.om];
    }),
    headStyles: head,
    styles: { fontSize: 9, cellPadding: 1.6 },
    columnStyles: { 0: { fontStyle: 'bold' }, 5: { halign: 'center' }, 7: { textColor: 110, fontSize: 8 } }
  });

  y = doc.lastAutoTable.finalY + 8;
  doc.setFontSize(12);
  doc.text('Kälber', 14, y);
  doc.autoTable({
    startY: y + 2,
    head: [['Nr.', 'Name', 'Geschl.', 'Geburt', 'Alter', 'Mutter', 'leiblich/Amme', 'Ohrmarke']],
    body: calves.map(k => {
      const m = k.damId ? byId[k.damId] : null;
      return [shortOm(k.om), k.name || '', sexText(k.sex), fmtDate(k.birth), ageText(k.birth, today),
        m ? (m.name || shortOm(m.om)) : (k.motherOm ? shortOm(k.motherOm) : '–'),
        k.damType === 'amme' ? 'Amme' : (m ? 'leiblich' : ''), k.om];
    }),
    headStyles: head,
    styles: { fontSize: 9, cellPadding: 1.6 },
    columnStyles: { 0: { fontStyle: 'bold' }, 7: { textColor: 110, fontSize: 8 } }
  });

  if (others.length) {
    y = doc.lastAutoTable.finalY + 8;
    doc.setFontSize(12);
    doc.text('Weitere Tiere', 14, y);
    doc.autoTable({
      startY: y + 2,
      head: [['Nr.', 'Name', 'Geschl.', 'Geburt', 'Alter', 'Rasse', 'Ohrmarke']],
      body: others.map(a => [shortOm(a.om), a.name || '', sexText(a.sex), fmtDate(a.birth), ageText(a.birth, today), a.breed || '', a.om]),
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

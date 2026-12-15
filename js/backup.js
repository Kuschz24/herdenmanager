// Datensicherung: eine Datei mit allen Daten und Fotos.
// Endung .txt, weil Android beim Teilen (z. B. an Google Drive) nur bestimmte Dateiarten erlaubt.
import { getAll, clearAll, putMany, getMeta, setMeta } from './db.js';
import { todayIso } from './util.js';

const FORMAT = 'herdenmanager-sicherung';

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

// Prüfsumme (SHA-256) über den Inhalt, damit Änderungen an der Datei auffallen
async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function dataUrlToBlob(url) {
  const res = await fetch(url);
  return res.blob();
}

export async function createBackupFile() {
  const [animals, notes, photos, journal, meta, events, files, futter] = await Promise.all(
    ['animals', 'notes', 'photos', 'journal', 'meta', 'events', 'files', 'futter'].map(getAll));
  const photosOut = [];
  for (const p of photos) {
    photosOut.push({ ...p, blob: undefined, thumb: undefined,
      blobData: p.blob ? await blobToDataUrl(p.blob) : null,
      thumbData: p.thumb ? await blobToDataUrl(p.thumb) : null });
  }
  const filesOut = [];
  for (const f of files) filesOut.push({ ...f, blob: undefined, blobData: f.blob ? await blobToDataUrl(f.blob) : null });
  const data = {
    format: FORMAT, version: 4, created: new Date().toISOString(),
    counts: { animals: animals.length, notes: notes.length, photos: photos.length, events: events.length, files: files.length, futter: futter.length },
    animals, notes, photos: photosOut, journal, events, files: filesOut, futter,
    meta: meta.filter(m => m.key !== 'lastBackup')
  };
  data.checksum = await sha256(JSON.stringify(data));
  // Datum und Uhrzeit im Namen: nach Name sortiert stehen die Sicherungen in zeitlicher Reihenfolge
  const now = new Date();
  const hhmm = String(now.getHours()).padStart(2, '0') + String(now.getMinutes()).padStart(2, '0');
  const name = `Herdenmanager-Sicherung_${todayIso()}_${hhmm}.txt`;
  return new File([JSON.stringify(data)], name, { type: 'text/plain' });
}

export async function markBackupDone() {
  await setMeta('lastBackup', Date.now());
}

export async function lastBackup() {
  return getMeta('lastBackup', 0);
}

export async function readBackupFile(file) {
  const text = await file.text();
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error('Das ist keine Sicherungsdatei des Herdenmanagers.'); }
  if (!data || data.format !== FORMAT) throw new Error('Das ist keine Sicherungsdatei des Herdenmanagers.');
  // integrity: 'ok' = unverändert, 'changed' = Datei wurde verändert, 'none' = ältere Sicherung ohne Prüfsumme
  if (!data.checksum) {
    data.integrity = 'none';
  } else {
    const { checksum, ...rest } = data;
    data.integrity = (await sha256(JSON.stringify(rest))) === checksum ? 'ok' : 'changed';
  }
  return data;
}

export async function restoreBackup(data) {
  delete data.integrity;
  const photos = [];
  for (const p of data.photos || []) {
    const { blobData, thumbData, ...rest } = p;
    photos.push({ ...rest,
      blob: blobData ? await dataUrlToBlob(blobData) : null,
      thumb: thumbData ? await dataUrlToBlob(thumbData) : null });
  }
  const files = [];
  for (const f of data.files || []) {
    const { blobData, ...rest } = f;
    files.push({ ...rest, blob: blobData ? await dataUrlToBlob(blobData) : null });
  }
  await clearAll();
  await putMany('animals', data.animals || []);
  await putMany('notes', data.notes || []);
  await putMany('photos', photos);
  await putMany('journal', data.journal || []);
  await putMany('meta', data.meta || []);
  await putMany('events', data.events || []);
  await putMany('files', files);
  await putMany('futter', data.futter || []);
  await markBackupDone();
}

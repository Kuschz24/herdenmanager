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

async function dataUrlToBlob(url) {
  const res = await fetch(url);
  return res.blob();
}

export async function createBackupFile() {
  const [animals, notes, photos, journal, meta] = await Promise.all(
    ['animals', 'notes', 'photos', 'journal', 'meta'].map(getAll));
  const photosOut = [];
  for (const p of photos) {
    photosOut.push({ ...p, blob: undefined, thumb: undefined,
      blobData: p.blob ? await blobToDataUrl(p.blob) : null,
      thumbData: p.thumb ? await blobToDataUrl(p.thumb) : null });
  }
  const data = {
    format: FORMAT, version: 1, created: new Date().toISOString(),
    counts: { animals: animals.length, notes: notes.length, photos: photos.length },
    animals, notes, photos: photosOut, journal,
    meta: meta.filter(m => m.key !== 'lastBackup')
  };
  const name = `herdenmanager-sicherung-${todayIso()}.txt`;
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
  return data;
}

export async function restoreBackup(data) {
  const photos = [];
  for (const p of data.photos || []) {
    const { blobData, thumbData, ...rest } = p;
    photos.push({ ...rest,
      blob: blobData ? await dataUrlToBlob(blobData) : null,
      thumb: thumbData ? await dataUrlToBlob(thumbData) : null });
  }
  await clearAll();
  await putMany('animals', data.animals || []);
  await putMany('notes', data.notes || []);
  await putMany('photos', photos);
  await putMany('journal', data.journal || []);
  await putMany('meta', data.meta || []);
  await markBackupDone();
}

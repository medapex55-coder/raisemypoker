// Backup of everything the site keeps in this browser, to move it to another
// address or computer (browser storage belongs to one web address).
import { STORE_KEY } from '../store.js';
import { dataJSON, replaceData } from './datastore.js';

const APP = 'spotwise-backup';

export function exportBackup() {
  return JSON.stringify({ app: APP, version: 1, at: new Date().toISOString(), training: localStorage.getItem(STORE_KEY), hands: dataJSON() });
}

// Replaces the stored data; throws with a readable message and changes nothing
// if the file is wrong or doesn't fit. The caller reloads the page after it.
export async function importBackup(text) {
  let b;
  try { b = JSON.parse(text); } catch { throw new Error('Ce fichier n\'est pas une sauvegarde lisible.'); }
  if (b?.app !== APP) throw new Error('Ce fichier n\'est pas une sauvegarde du site.');
  const parts = [b.training, b.hands];
  for (const v of parts) {
    if (v == null) continue;
    try { JSON.parse(v); } catch { throw new Error('Cette sauvegarde est abîmée.'); }
  }
  const full = 'Stockage du navigateur plein : rien n\'a été modifié.';
  const put = (v) => { if (v == null) localStorage.removeItem(STORE_KEY); else localStorage.setItem(STORE_KEY, v); };
  const before = localStorage.getItem(STORE_KEY);
  try { put(b.training); } catch { throw new Error(full); }
  if (!(await replaceData(b.hands))) { put(before); throw new Error(full); }
}

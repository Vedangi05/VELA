import type { SQLiteDatabase } from 'expo-sqlite';
import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { addUsual, listUsuals, type NewUsualItem, type UsualItem } from './db';
import { normalizeBarcode } from './matching';
import { sanitizePrefs, usePrefs } from '../store/prefs';

// Backup = one small JSON file with your usual items and preferences.
// Save it to Files / iCloud Drive / Google Drive / email, and restore it on a new phone.

type BackupFile = {
  app: 'vela';
  version: 1;
  exportedAt: string;
  usuals: NewUsualItem[];
  prefs?: unknown;
};

export async function exportBackup(db: SQLiteDatabase): Promise<number> {
  const usuals = await listUsuals(db);
  const data: BackupFile = {
    app: 'vela',
    version: 1,
    exportedAt: new Date().toISOString(),
    usuals: usuals.map(({ id: _id, created_at: _c, ...rest }) => rest),
    prefs: usePrefs.getState().prefs,
  };
  const date = new Date().toISOString().slice(0, 10);
  const file = new File(Paths.cache, `vela-backup-${date}.json`);
  if (file.exists) file.delete();
  file.create();
  await file.write(JSON.stringify(data, null, 2));
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this phone.');
  await Sharing.shareAsync(file.uri, { mimeType: 'application/json', dialogTitle: 'Save your Vela backup', UTI: 'public.json' });
  return usuals.length;
}

export type RestoreResult = { added: number; skipped: number; prefsRestored: boolean } | null; // null = cancelled

export async function importBackup(db: SQLiteDatabase): Promise<RestoreResult> {
  const pick = await DocumentPicker.getDocumentAsync({ type: ['application/json', 'text/plain', '*/*'], copyToCacheDirectory: true });
  if (pick.canceled || !pick.assets?.length) return null;
  const text = await new File(pick.assets[0].uri).text();
  return restoreFromText(db, text);
}

/** Merges a backup into the database without creating duplicates. */
export async function restoreFromText(db: SQLiteDatabase, text: string): Promise<{ added: number; skipped: number; prefsRestored: boolean }> {
  let data: Partial<BackupFile>;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('That file is not a Vela backup.');
  }
  if (data?.app !== 'vela' || !Array.isArray(data.usuals)) throw new Error('That file is not a Vela backup.');

  const existing = await listUsuals(db);
  let added = 0;
  let skipped = 0;
  for (const raw of data.usuals) {
    const item = cleanItem(raw);
    if (!item || isDuplicate(item, existing)) {
      skipped++;
      continue;
    }
    await addUsual(db, item);
    existing.push({ ...item, id: -1, created_at: 0 });
    added++;
  }

  let prefsRestored = false;
  if (data.prefs && typeof data.prefs === 'object') {
    const restored = sanitizePrefs({ ...data.prefs, onboarded: true });
    await usePrefs.getState().update(db, restored);
    prefsRestored = true;
  }
  return { added, skipped, prefsRestored };
}

function cleanItem(raw: any): NewUsualItem | null {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : null);
  const category = str(raw?.category);
  const name = str(raw?.name);
  if (!category || !name) return null;
  return {
    category,
    name,
    brand: str(raw?.brand),
    variant: str(raw?.variant),
    size: str(raw?.size),
    barcode: str(raw?.barcode),
    notes: str(raw?.notes),
  };
}

function key(i: Pick<UsualItem, 'category' | 'brand' | 'name' | 'variant' | 'size'>) {
  return [i.category, i.brand, i.name, i.variant, i.size].map((v) => (v ?? '').toLowerCase().trim()).join('|');
}

function isDuplicate(item: NewUsualItem, existing: UsualItem[]) {
  const k = key(item);
  const code = item.barcode ? normalizeBarcode(item.barcode) : null;
  return existing.some((e) => key(e) === k || (code && e.barcode && normalizeBarcode(e.barcode) === code));
}

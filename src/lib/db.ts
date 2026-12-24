import type { SQLiteDatabase } from 'expo-sqlite';
import { forgetKnownCache } from './looksDb';

export const DB_NAME = 'vela.db';

/** A product the shopper buys regularly ("my usual"). Persists between trips. */
export type UsualItem = {
  id: number;
  category: string; // e.g. "coffee"
  brand: string | null; // e.g. "Lavazza"
  name: string; // e.g. "Classico"
  variant: string | null; // flavor / roast / type, e.g. "Medium Roast"
  size: string | null; // e.g. "12 oz"
  barcode: string | null; // EAN/UPC if known
  notes: string | null;
  created_at: number;
};

export type NewUsualItem = Omit<UsualItem, 'id' | 'created_at'>;

const SCHEMA_VERSION = 2;

/** Runs once when the app opens. Creates or upgrades the tables. */
export async function migrate(db: SQLiteDatabase): Promise<void> {
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  const current = row?.user_version ?? 0;
  if (current >= SCHEMA_VERSION) return;

  if (current < 1) {
    await db.execAsync(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS usual_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category TEXT NOT NULL,
        brand TEXT,
        name TEXT NOT NULL,
        variant TEXT,
        size TEXT,
        barcode TEXT,
        notes TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_usual_category ON usual_items(category);
      CREATE TABLE IF NOT EXISTS preferences (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
      );
    `);
  }
  if (current < 2) {
    // Phase 3: how products look (on-device AI) + the starter catalog.
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS looks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        usual_id INTEGER,
        catalog_code TEXT,
        vec BLOB NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_looks_usual ON looks(usual_id);
      CREATE INDEX IF NOT EXISTS idx_looks_catalog ON looks(catalog_code);
      CREATE TABLE IF NOT EXISTS catalog (
        code TEXT PRIMARY KEY NOT NULL,
        category TEXT NOT NULL,
        brand TEXT,
        name TEXT NOT NULL,
        size TEXT,
        image_url TEXT,
        updated_at INTEGER NOT NULL
      );
    `);
  }
  await db.execAsync(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

export async function listUsuals(db: SQLiteDatabase): Promise<UsualItem[]> {
  return db.getAllAsync<UsualItem>('SELECT * FROM usual_items ORDER BY category, created_at DESC');
}

export async function addUsual(db: SQLiteDatabase, item: NewUsualItem): Promise<number> {
  const res = await db.runAsync(
    `INSERT INTO usual_items (category, brand, name, variant, size, barcode, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    item.category.trim().toLowerCase(),
    clean(item.brand),
    item.name.trim(),
    clean(item.variant),
    clean(item.size),
    clean(item.barcode),
    clean(item.notes),
    Date.now(),
  );
  return res.lastInsertRowId;
}

export async function deleteUsual(db: SQLiteDatabase, id: number): Promise<void> {
  await db.runAsync('DELETE FROM looks WHERE usual_id = ?', id);
  await db.runAsync('DELETE FROM usual_items WHERE id = ?', id);
  forgetKnownCache();
}

/**
 * Finds usual items matching what the shopper said, e.g. "coffee" or "lavazza".
 * Category matches rank first, then brand/name matches.
 */
export async function findUsuals(db: SQLiteDatabase, query: string): Promise<UsualItem[]> {
  const words = query
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
  if (words.length === 0) return [];

  const all = await listUsuals(db);
  const scored = all
    .map((item) => {
      const category = item.category.toLowerCase();
      const rest = [item.brand, item.name, item.variant].filter(Boolean).join(' ').toLowerCase();
      let score = 0;
      for (const w of words) {
        const singular = w.endsWith('s') ? w.slice(0, -1) : w;
        if (category === w || category === singular) score += 3;
        else if (category.includes(singular)) score += 2;
        if (rest.includes(singular)) score += 1;
      }
      return { item, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.map((s) => s.item);
}

export async function getPreference(db: SQLiteDatabase, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM preferences WHERE key = ?', key);
  return row?.value ?? null;
}

export async function setPreference(db: SQLiteDatabase, key: string, value: string): Promise<void> {
  await db.runAsync(
    'INSERT INTO preferences (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    value,
  );
}

/** Speakable description, e.g. "Lavazza Classico, Medium Roast, 12 oz". */
export function describeItem(item: UsualItem): string {
  const title = [item.brand, item.name].filter(Boolean).join(' ');
  return [title, item.variant, item.size].filter(Boolean).join(', ');
}

function clean(v: string | null | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

const STOP_WORDS = new Set([
  'my', 'the', 'a', 'an', 'usual', 'usuals', 'find', 'get', 'me', 'please', 'some', 'of', 'for', 'i', 'want',
  'need', 'where', 'is', 'are', 'can', 'you', 'help', 'look', 'regular', 'normal',
]);

export async function getUsual(db: SQLiteDatabase, id: number): Promise<UsualItem | null> {
  return db.getFirstAsync<UsualItem>('SELECT * FROM usual_items WHERE id = ?', id);
}

/** Remembers a product's barcode once Vela has matched it, so next time is instant. */
export async function setUsualBarcode(db: SQLiteDatabase, id: number, barcode: string): Promise<void> {
  await db.runAsync(`UPDATE usual_items SET barcode = ? WHERE id = ? AND (barcode IS NULL OR barcode = '')`, barcode, id);
}

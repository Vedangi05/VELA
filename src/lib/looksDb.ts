// Stored "looks" (on-device AI descriptions of how a product looks) and the starter catalog.

import type { SQLiteDatabase } from 'expo-sqlite';
import type { UsualItem } from './db';
import { lookFromBytes, lookToBytes } from './lookCore';
import { normalizeBarcode } from './matching';

export type CatalogProduct = {
  code: string; // normalized barcode
  category: string;
  brand: string | null;
  name: string;
  size: string | null;
  image_url: string | null;
};

export type KnownProduct = {
  key: string; // "usual:12" or "catalog:0012345"
  brand: string | null;
  name: string;
  size: string | null;
  barcode: string | null;
  looks: Float32Array[];
};

export async function addLook(db: SQLiteDatabase, owner: { usualId: number } | { catalogCode: string }, look: Float32Array): Promise<void> {
  await db.runAsync(
    'INSERT INTO looks (usual_id, catalog_code, vec, created_at) VALUES (?, ?, ?, ?)',
    'usualId' in owner ? owner.usualId : null,
    'catalogCode' in owner ? owner.catalogCode : null,
    lookToBytes(look),
    Date.now(),
  );
  knownCache = null;
}

export async function countLooksForUsual(db: SQLiteDatabase, usualId: number): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM looks WHERE usual_id = ?', usualId);
  return row?.n ?? 0;
}

/** Looks for a usual item: its own photos, plus the catalog photo of the same barcode. */
export async function looksForUsual(db: SQLiteDatabase, item: Pick<UsualItem, 'id' | 'barcode'>): Promise<Float32Array[]> {
  const rows = await db.getAllAsync<{ vec: Uint8Array }>(
    'SELECT vec FROM looks WHERE usual_id = ? OR (catalog_code IS NOT NULL AND catalog_code = ?)',
    item.id,
    item.barcode ? normalizeBarcode(item.barcode) : '',
  );
  return rows.map((r) => lookFromBytes(r.vec));
}

export async function saveCatalogProduct(db: SQLiteDatabase, p: CatalogProduct): Promise<void> {
  await db.runAsync(
    `INSERT INTO catalog (code, category, brand, name, size, image_url, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(code) DO UPDATE SET category = excluded.category, brand = excluded.brand, name = excluded.name,
       size = excluded.size, image_url = excluded.image_url, updated_at = excluded.updated_at`,
    p.code, p.category, p.brand, p.name, p.size, p.image_url, Date.now(),
  );
}

export async function catalogHasLook(db: SQLiteDatabase, code: string): Promise<boolean> {
  const row = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM looks WHERE catalog_code = ?', code);
  return (row?.n ?? 0) > 0;
}

export async function catalogStats(db: SQLiteDatabase): Promise<{ products: number; learned: number }> {
  const a = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM catalog');
  const b = await db.getFirstAsync<{ n: number }>('SELECT COUNT(DISTINCT catalog_code) AS n FROM looks WHERE catalog_code IS NOT NULL');
  return { products: a?.n ?? 0, learned: b?.n ?? 0 };
}

export async function findCatalogByBarcode(db: SQLiteDatabase, barcode: string): Promise<CatalogProduct | null> {
  return db.getFirstAsync<CatalogProduct>('SELECT * FROM catalog WHERE code = ?', normalizeBarcode(barcode));
}

// All products Vela knows by sight (catalog + usuals), cached in memory: ~200 × 4 KB.
let knownCache: Promise<KnownProduct[]> | null = null;

export function knownProducts(db: SQLiteDatabase): Promise<KnownProduct[]> {
  if (!knownCache) knownCache = loadKnown(db);
  return knownCache;
}

/** Call after the catalog or usuals change. */
export function forgetKnownCache(): void {
  knownCache = null;
}

async function loadKnown(db: SQLiteDatabase): Promise<KnownProduct[]> {
  const rows = await db.getAllAsync<{
    usual_id: number | null;
    catalog_code: string | null;
    vec: Uint8Array;
    u_brand: string | null;
    u_name: string | null;
    u_size: string | null;
    u_barcode: string | null;
    c_brand: string | null;
    c_name: string | null;
    c_size: string | null;
  }>(
    `SELECT l.usual_id, l.catalog_code, l.vec,
            u.brand AS u_brand, u.name AS u_name, u.size AS u_size, u.barcode AS u_barcode,
            c.brand AS c_brand, c.name AS c_name, c.size AS c_size
       FROM looks l
       LEFT JOIN usual_items u ON u.id = l.usual_id
       LEFT JOIN catalog c ON c.code = l.catalog_code`,
  );
  const byKey = new Map<string, KnownProduct>();
  for (const r of rows) {
    const isUsual = r.usual_id !== null && r.u_name !== null;
    const isCatalog = r.catalog_code !== null && r.c_name !== null;
    if (!isUsual && !isCatalog) continue;
    const key = isUsual ? `usual:${r.usual_id}` : `catalog:${r.catalog_code}`;
    let p = byKey.get(key);
    if (!p) {
      p = isUsual
        ? { key, brand: r.u_brand, name: r.u_name!, size: r.u_size, barcode: r.u_barcode, looks: [] }
        : { key, brand: r.c_brand, name: r.c_name!, size: r.c_size, barcode: r.catalog_code, looks: [] };
      byKey.set(key, p);
    }
    p.looks.push(lookFromBytes(r.vec));
  }
  return [...byKey.values()];
}

/** Known products other than the given usual (and its catalog twin), for comparison. */
export function othersThan(known: KnownProduct[], item: Pick<UsualItem, 'id' | 'barcode'>): KnownProduct[] {
  const code = item.barcode ? normalizeBarcode(item.barcode) : null;
  return known.filter((k) => k.key !== `usual:${item.id}` && !(code && k.key === `catalog:${code}`));
}

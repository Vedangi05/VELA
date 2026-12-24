// Pure helpers for the starter catalog (Open Food Facts), so they can be tested anywhere.
// Data: Open Food Facts, https://world.openfoodfacts.org — Open Database License (ODbL);
// product photos under CC BY-SA. Vela credits it in Settings.

import type { CatalogProduct } from './looksDb';
import { normalizeBarcode } from './matching';

/** Grocery categories for the starter catalog: ~20 popular US products each. */
export const CATALOG_CATEGORIES: { tag: string; name: string }[] = [
  { tag: 'en:coffees', name: 'coffee' },
  { tag: 'en:breakfast-cereals', name: 'cereal' },
  { tag: 'en:pasta-sauces', name: 'pasta sauce' },
  { tag: 'en:pizzas', name: 'pizza' },
  { tag: 'en:crisps', name: 'chips' },
  { tag: 'en:sodas', name: 'soda' },
  { tag: 'en:yogurts', name: 'yogurt' },
  { tag: 'en:peanut-butters', name: 'peanut butter' },
  { tag: 'en:cookies', name: 'cookies' },
  { tag: 'en:crackers', name: 'crackers' },
];

export const PER_CATEGORY = 20;

export function searchUrl(tag: string, pageSize = PER_CATEGORY): string {
  const q = new URLSearchParams({
    categories_tags: tag,
    countries_tags: 'en:united-states',
    sort_by: 'unique_scans_n',
    page_size: String(pageSize),
    fields: 'code,brands,product_name,quantity,image_front_small_url',
  });
  return `https://world.openfoodfacts.org/api/v2/search?${q.toString()}`;
}

/** Turns an Open Food Facts search reply into catalog products, skipping incomplete ones. */
export function parseSearch(json: any, category: string): CatalogProduct[] {
  const products: any[] = Array.isArray(json?.products) ? json.products : [];
  const seen = new Set<string>();
  const out: CatalogProduct[] = [];
  for (const p of products) {
    const code = normalizeBarcode(String(p?.code ?? ''));
    const name = typeof p?.product_name === 'string' ? p.product_name.trim() : '';
    const image = typeof p?.image_front_small_url === 'string' ? p.image_front_small_url : '';
    if (code.length < 8 || !name || !/^https:\/\//.test(image) || seen.has(code)) continue;
    seen.add(code);
    out.push({
      code,
      category,
      brand: String(p?.brands ?? '').split(',')[0]?.trim() || null,
      name: name.slice(0, 80),
      size: typeof p?.quantity === 'string' && p.quantity.trim() ? p.quantity.trim().slice(0, 30) : null,
      image_url: image,
    });
  }
  return out;
}

export const RESYNC_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/** Should the app (re)download the catalog now? */
export function catalogDue(lastSyncAt: number | null, learned: number, now = Date.now()): boolean {
  if (learned < 20) return true; // first time, or it was cut short
  return lastSyncAt === null || now - lastSyncAt > RESYNC_AFTER_MS;
}

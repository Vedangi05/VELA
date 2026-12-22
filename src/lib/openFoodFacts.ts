// Free, open product database. No API key needed.
// https://world.openfoodfacts.org

export type ProductInfo = {
  barcode: string;
  name: string | null;
  brand: string | null;
  size: string | null;
  category: string | null;
};

// Remember lookups for this session so sweeping past the same product
// doesn't hit the network again.
const cache = new Map<string, Promise<ProductInfo | null>>();

export function lookupBarcode(barcode: string): Promise<ProductInfo | null> {
  let hit = cache.get(barcode);
  if (!hit) {
    hit = fetchProduct(barcode);
    cache.set(barcode, hit);
  }
  return hit;
}

async function fetchProduct(barcode: string): Promise<ProductInfo | null> {
  const url =
    `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json` +
    '?fields=product_name,brands,quantity,categories';
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Vela/0.1 (prototype)' } });
    if (!res.ok) return null;
    const json: any = await res.json();
    if (json?.status !== 1 || !json.product) return null;
    const p = json.product;
    const categories: string[] = String(p.categories ?? '')
      .split(',')
      .map((c: string) => c.trim())
      .filter(Boolean);
    return {
      barcode,
      name: p.product_name?.trim() || null,
      brand: String(p.brands ?? '').split(',')[0]?.trim() || null,
      size: p.quantity?.trim() || null,
      // The most specific category is usually last; keep it short.
      category: categories.length ? categories[categories.length - 1].replace(/^[a-z]{2}:/, '').toLowerCase() : null,
    };
  } catch {
    return null;
  }
}

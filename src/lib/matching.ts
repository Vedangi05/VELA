// Decides whether a product Vela sees is the shopper's usual item.
// Pure functions (no React, no network) so they're easy to test.

import type { UsualItem } from './db';
import type { ProductInfo } from './openFoodFacts';

export type MatchVerdict =
  | { kind: 'exact' } // barcode matches
  | { kind: 'likely' } // same brand + product (+ size if known)
  | { kind: 'near'; differences: string[] } // same brand, but something differs
  | { kind: 'other' }; // different product

/** Lowercase, strip accents/punctuation, split into words. */
export function tokens(s: string | null | undefined): string[] {
  return (s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9%\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0 && !FILLER.has(w));
}

const FILLER = new Set(['the', 'a', 'an', 'and', 'of', 'with', '&']);

/** Fraction of words in `needle` that appear in `haystack` (0..1). */
export function overlap(needle: string | null | undefined, haystack: string | null | undefined): number {
  const n = tokens(needle);
  if (n.length === 0) return 0;
  const h = new Set(tokens(haystack));
  return n.filter((w) => h.has(w)).length / n.length;
}

/** Normalizes barcodes so UPC-A (12 digits) and EAN-13 with a leading 0 compare equal. */
export function normalizeBarcode(code: string | null | undefined): string {
  const digits = (code ?? '').replace(/\D/g, '');
  return digits.length === 13 && digits.startsWith('0') ? digits.slice(1) : digits;
}

type Amount = { value: number; dim: 'mass' | 'volume' | 'count' };

/** Parses "12 oz", "340g", "1.5 L", "half gallon", "6 ct" into a comparable amount. */
export function parseSize(size: string | null | undefined): Amount | null {
  const s = (size ?? '').toLowerCase().replace(',', '.').trim();
  if (!s) return null;
  if (/half\s*gallon/.test(s)) return { value: 1892.7, dim: 'volume' };
  if (/^gallon$|^1\s*gallon$/.test(s)) return { value: 3785.4, dim: 'volume' };
  const m = s.match(/(\d+(?:\.\d+)?)\s*(fl\.?\s*oz|oz|ounces?|lbs?|pounds?|kg|g|grams?|mg|ml|l|liters?|litres?|gal|gallons?|qt|quarts?|pt|pints?|ct|count|pack|pk)\b/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = m[2].replace(/\s+/g, '');
  if (/^fl\.?oz$/.test(unit)) return { value: n * 29.5735, dim: 'volume' };
  if (/^(oz|ounces?)$/.test(unit)) return { value: n * 28.3495, dim: 'mass' };
  if (/^(lbs?|pounds?)$/.test(unit)) return { value: n * 453.592, dim: 'mass' };
  if (unit === 'kg') return { value: n * 1000, dim: 'mass' };
  if (/^(g|grams?)$/.test(unit)) return { value: n, dim: 'mass' };
  if (unit === 'mg') return { value: n / 1000, dim: 'mass' };
  if (unit === 'ml') return { value: n, dim: 'volume' };
  if (/^(l|liters?|litres?)$/.test(unit)) return { value: n * 1000, dim: 'volume' };
  if (/^(gal|gallons?)$/.test(unit)) return { value: n * 3785.4, dim: 'volume' };
  if (/^(qt|quarts?)$/.test(unit)) return { value: n * 946.353, dim: 'volume' };
  if (/^(pt|pints?)$/.test(unit)) return { value: n * 473.176, dim: 'volume' };
  return { value: n, dim: 'count' };
}

/** true = same size, false = clearly different, null = can't tell. */
export function sameSize(a: string | null | undefined, b: string | null | undefined): boolean | null {
  const pa = parseSize(a);
  const pb = parseSize(b);
  if (!pa || !pb) return null;
  // "12 oz" on coffee is weight but sometimes listed as volume; only compare like with like.
  if (pa.dim !== pb.dim) return null;
  const ratio = pa.value / pb.value;
  return ratio > 0.95 && ratio < 1.05;
}

/** Compares a scanned product (from its barcode lookup) to the usual item. */
export function compareProduct(usual: UsualItem, scannedBarcode: string, info: ProductInfo | null): MatchVerdict {
  if (usual.barcode && normalizeBarcode(usual.barcode) === normalizeBarcode(scannedBarcode)) {
    return { kind: 'exact' };
  }
  if (!info) return { kind: 'other' };

  const productText = [info.brand, info.name].filter(Boolean).join(' ');
  const brandMatch = usual.brand ? overlap(usual.brand, productText) >= 0.5 : false;
  if (!brandMatch) return { kind: 'other' };

  const nameMatch = overlap(usual.name, productText) >= 0.5;
  const size = sameSize(usual.size, info.size);
  const variantKnown = !!usual.variant;
  const variantMatch = variantKnown ? overlap(usual.variant, productText) >= 0.5 : null;

  if (nameMatch && size !== false && variantMatch !== false) return { kind: 'likely' };
  // Product names in the database often omit the flavor; don't call that a mismatch
  // when everything else lines up.
  if (nameMatch && size !== false && variantMatch === false && !hasConflictingFlavor(usual.variant, info.name)) {
    return { kind: 'likely' };
  }

  const differences: string[] = [];
  if (!nameMatch) differences.push(info.name ? `it's ${info.name}` : 'different product');
  if (size === false && info.size) differences.push(`size is ${info.size}, not ${usual.size}`);
  if (variantMatch === false && hasConflictingFlavor(usual.variant, info.name)) {
    differences.push(`different flavor or type`);
  }
  return { kind: 'near', differences: differences.length ? differences : ['not an exact match'] };
}

export const FLAVOR_WORDS = [
  'original', 'classic', 'light', 'dark', 'medium', 'blonde', 'decaf', 'french', 'vanilla', 'chocolate',
  'strawberry', 'hazelnut', 'caramel', 'mocha', 'honey', 'cinnamon', 'spicy', 'hot', 'mild', 'bbq', 'barbecue',
  'sour', 'cream', 'onion', 'cheddar', 'salt', 'vinegar', 'lime', 'lemon', 'garlic', 'whole', 'skim', '2%', '1%',
  'unsweetened', 'sweetened', 'zero', 'diet', 'organic', 'marinara', 'alfredo', 'pesto',
];

/** True when the product name names a flavor the usual variant doesn't have. */
function hasConflictingFlavor(variant: string | null, productName: string | null): boolean {
  const v = new Set(tokens(variant));
  const p = tokens(productName);
  return p.some((w) => FLAVOR_WORDS.includes(w) && !v.has(w));
}

/** Where in the camera frame something is, from its horizontal center (0..1). */
export function horizontalCue(ratio: number): 'left' | 'center' | 'right' {
  if (ratio < 0.35) return 'left';
  if (ratio > 0.65) return 'right';
  return 'center';
}

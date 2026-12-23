// Compares text read from a package (on-device OCR) with the shopper's usual item.
// Pure functions (no React, no camera) so they're easy to test.
//
// Two situations:
// - "package": one product fills the photo (held in hand, or a close-up).
//   Here a wrong flavor/size word really belongs to this product, so we warn.
// - "shelf": many products in view. Words from neighbours mix together, so we
//   only say "found" when everything lines up and nothing contradicts it.

import { parseSize, sameSize, tokens } from './matching';

export type LabelTarget = {
  brand: string | null;
  name: string;
  variant: string | null;
  size: string | null;
};

export type LabelVerdict =
  /** Brand, name and flavor all read and nothing contradicts them. */
  | { kind: 'match'; sizeConfirmed: boolean }
  /** Brand and name read, but the flavor/type couldn't be read yet. */
  | { kind: 'likely'; missing: string }
  /** Looks like the same product line, but something differs (flavor, decaf, size). */
  | { kind: 'conflict'; differences: string[] }
  /** Some of the right words (e.g. the brand), not enough to judge. */
  | { kind: 'partial'; brandSeen: boolean }
  /** Readable text, but nothing like the target. */
  | { kind: 'other' }
  /** Almost no text could be read. */
  | { kind: 'no_text' };

// Words that only change the product when they appear without the target having them.
const EXCLUSIVE_MARKERS: { words: string[]; label: string }[] = [
  { words: ['decaf', 'decaffeinated'], label: 'Decaf' },
  { words: ['diet'], label: 'Diet' },
  { words: ['zero'], label: 'Zero' },
  { words: ['unsweetened'], label: 'Unsweetened' },
  { words: ['caffeine free', 'caffeine-free'], label: 'Caffeine free' },
  { words: ['sugar free', 'sugar-free'], label: 'Sugar free' },
  { words: ['low sodium', 'reduced sodium'], label: 'Low sodium' },
];

// Mutually exclusive groups: if the target names one, another one on the label is a different product.
const EXCLUSIVE_GROUPS: string[][] = [
  ['blonde', 'light', 'medium', 'dark'], // coffee roasts
  ['whole', '2%', '1%', 'skim'], // milk
  ['mild', 'medium', 'hot', 'spicy', 'extra hot'], // salsa / sauces
  [
    'original', 'vanilla', 'chocolate', 'strawberry', 'hazelnut', 'caramel', 'mocha', 'cinnamon', 'honey',
    'lemon', 'lime', 'garlic', 'bbq', 'barbecue', 'cheddar', 'jalapeno', 'peach', 'blueberry', 'raspberry',
    'cherry', 'mango', 'coconut', 'pumpkin', 'peppermint', 'marinara', 'alfredo', 'pesto', 'tomato basil',
  ], // flavors
];

const title = (w: string) => w.replace(/\b\w/g, (c) => c.toUpperCase());

/** Normalized word list of the label, keeping "2%" style tokens. */
function labelWords(text: string): string[] {
  return tokens(text);
}

/** Does a word or two-word phrase appear in the label words? Tolerates one OCR slip in long words. */
export function hasPhrase(words: string[], phrase: string): boolean {
  const parts = tokens(phrase);
  if (parts.length === 0) return false;
  for (let i = 0; i + parts.length <= words.length; i++) {
    if (parts.every((p, k) => similar(p, words[i + k]))) return true;
  }
  return false;
}

/** Exact match, or one letter off for words of 5+ letters (OCR often misreads one letter). */
export function similar(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 5 || Math.abs(a.length - b.length) > 1) return false;
  return editDistanceAtMost1(a, b);
}

function editDistanceAtMost1(a: string, b: string): boolean {
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

// Words that say little on their own ("Medium Roast" is about "medium", not "roast").
const GENERIC = new Set(['roast', 'flavor', 'flavour', 'flavored', 'style', 'blend', 'recipe', 'variety', 'type']);

/** Fraction of the phrase's words found on the label (0..1), ignoring generic words when possible. */
export function coverage(phrase: string | null, words: string[]): number {
  const all = tokens(phrase);
  const specific = all.filter((w) => !GENERIC.has(w));
  const parts = specific.length ? specific : all;
  if (parts.length === 0) return 0;
  const found = parts.filter((p) => words.some((w) => similar(p, w))).length;
  return found / parts.length;
}

/** All sizes printed on the label, e.g. ["12 oz", "340 g"]. */
export function sizesOnLabel(text: string): string[] {
  const re = /(\d+(?:[.,]\d+)?)\s*(fl\.?\s*oz|oz|ounces?|lbs?|pounds?|kg|g|grams?|ml|l|liters?|litres?|gal|gallons?|qt|quarts?|ct|count)\b/gi;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(`${m[1].replace(',', '.')} ${m[2].toLowerCase()}`);
  return out;
}

/** Compares the label's sizes with the target size: true same, false different, null can't tell. */
export function labelSizeMatches(targetSize: string | null, text: string): boolean | null {
  if (!targetSize || !parseSize(targetSize)) return null;
  const results = sizesOnLabel(text).map((s) => sameSize(targetSize, s));
  if (results.includes(true)) return true;
  if (results.includes(false)) return false;
  return null;
}

/** Words on the label that contradict the target's flavor or type. */
export function labelConflicts(target: LabelTarget, words: string[]): string[] {
  const targetWords = tokens([target.brand, target.name, target.variant].filter(Boolean).join(' '));
  const targetHas = (phrase: string) => hasPhrase(targetWords, phrase);
  const differences: string[] = [];

  for (const marker of EXCLUSIVE_MARKERS) {
    const onLabel = marker.words.some((w) => hasPhrase(words, w));
    const inTarget = marker.words.some((w) => targetHas(w));
    if (onLabel && !inTarget) differences.push(`it says ${marker.label}`);
  }

  for (const group of EXCLUSIVE_GROUPS) {
    const wanted = group.filter((g) => targetHas(g));
    if (wanted.length === 0) continue;
    if (wanted.some((g) => hasPhrase(words, g))) continue; // the right one is printed
    const other = group.find((g) => !wanted.includes(g) && hasPhrase(words, g));
    if (other) differences.push(`it says ${title(other)}, not ${title(wanted[0])}`);
  }
  return differences;
}

/**
 * Judges OCR lines against the target item.
 * `scene` is "package" when one product fills the photo, "shelf" otherwise.
 */
export function matchLabel(lines: string[], target: LabelTarget, scene: 'package' | 'shelf'): LabelVerdict {
  const text = lines.join(' ');
  const words = labelWords(text);
  if (words.length < 2) return { kind: 'no_text' };

  const brandSeen = target.brand ? coverage(target.brand, words) >= 0.5 : false;
  const nameScore = coverage(target.name, words);
  const nameSeen = nameScore >= 0.6;
  const variantScore = target.variant ? coverage(target.variant, words) : 1;
  const variantSeen = variantScore >= 0.5;
  const size = labelSizeMatches(target.size, text);
  const conflicts = labelConflicts(target, words);
  if (size === false) {
    const printed = sizesOnLabel(text)[0];
    conflicts.push(printed ? `the size is ${printed}, not ${target.size}` : `the size is different`);
  }

  // The product line must be recognisable before anything else counts.
  const sameLine = nameSeen && (brandSeen || !target.brand);
  if (!sameLine) {
    if (brandSeen || nameScore > 0) return { kind: 'partial', brandSeen };
    return { kind: 'other' };
  }

  if (conflicts.length > 0) {
    // On a crowded shelf, a "Decaf" from the next package doesn't prove anything.
    if (scene === 'shelf') return { kind: 'partial', brandSeen: true };
    return { kind: 'conflict', differences: conflicts };
  }
  if (!variantSeen) return { kind: 'likely', missing: target.variant ?? 'flavor' };
  return { kind: 'match', sizeConfirmed: size === true };
}

/** A short spoken sentence for a "conflict" verdict. */
export function conflictSentence(v: { differences: string[] }): string {
  return `Careful, this is not your usual: ${v.differences.join(', and ')}.`;
}

// ---------------------------------------------------------------------------
// Offline "remember this": a best guess at brand / name / flavor / size from OCR lines
// (used when Gemini isn't available). Package fronts usually read top to bottom:
// brand, product name, flavor/type, then the net weight.
// ---------------------------------------------------------------------------

export type GuessedProduct = { brand: string | null; name: string | null; variant: string | null; size: string | null };

const BOILERPLATE = /\b(net\s*wt|net\s*weight|nutrition|ingredients|calories|serving|distributed|www\.|\.com|since\s+\d{4}|recycl|barcode|keep refrigerated|best by)\b/i;
const TYPE_HINT = /\b(roast|flavou?r|style|original|classic|decaf|light|medium|dark|blonde|whole|skim|mild|hot|spicy|unsweetened|sweetened|diet|zero|organic)\b/i;

/** "PIKE PLACE ROAST" → "Pike Place Roast" (keeps short all-caps words like "BBQ"). */
export function niceCase(s: string): string {
  if (s !== s.toUpperCase()) return s;
  return s
    .toLowerCase()
    .split(' ')
    .map((w) => (w.length <= 3 && /^[a-z]+$/.test(w) && ['bbq', 'xl', 'usa'].includes(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

export function productFromLines(lines: string[]): GuessedProduct {
  const text = lines.join(' ');
  const size = sizesOnLabel(text)[0] ?? null;
  const useful = lines
    .map((l) => l.trim())
    .filter((l) => l.length >= 2 && l.length <= 32)
    .filter((l) => !BOILERPLATE.test(l))
    .filter((l) => sizesOnLabel(l).length === 0)
    .filter((l) => (l.match(/\d/g) ?? []).length <= 2);
  if (useful.length === 0) return { brand: null, name: null, variant: null, size };

  const variantLine = useful.slice(1).find((l) => TYPE_HINT.test(l)) ?? null;
  const rest = useful.filter((l) => l !== variantLine);
  const brand = rest.length >= 2 ? rest[0] : null;
  const name = rest.length >= 2 ? rest[1] : rest[0] ?? null;
  return {
    brand: brand ? niceCase(brand) : null,
    name: name ? niceCase(name) : variantLine ? niceCase(variantLine) : null,
    variant: name && variantLine ? niceCase(variantLine) : null,
    size,
  };
}

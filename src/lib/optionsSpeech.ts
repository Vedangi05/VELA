// Turns a shelf comparison into short spoken sentences. Pure functions for testing.

import type { OptionProduct, Position, ShelfComparison } from './gemini';

const positionWords: Record<Position, string> = {
  left: 'on the left', center: 'in the middle', right: 'on the right', top: 'near the top', bottom: 'near the bottom',
  'top-left': 'top left', 'top-right': 'top right', 'bottom-left': 'bottom left', 'bottom-right': 'bottom right',
};

export function optionTitle(o: OptionProduct): string {
  const title = [o.brand, o.name].filter(Boolean).join(' ');
  return [title || 'Unnamed product', o.variant, o.size].filter(Boolean).join(', ');
}

/** "$4.99, on sale: 2 for $8, vegetarian" */
export function optionFacts(o: OptionProduct): string {
  const facts: string[] = [];
  if (o.price) facts.push(o.price);
  else facts.push('price not readable');
  if (o.onSale) facts.push(o.saleText ? `on sale: ${o.saleText}` : 'on sale');
  if (o.dietTags.length) facts.push(o.dietTags.join(', '));
  return facts.join(', ');
}

export function describeOption(o: OptionProduct, i: number): string {
  const note = o.note ? ` ${sentence(o.note)}` : '';
  return `Option ${i + 1}: ${optionTitle(o)}. ${capitalize(optionFacts(o))}.${note}`;
}

/** The full spoken summary after a scan. */
export function summarizeComparison(c: ShelfComparison): string {
  const n = c.options.length;
  if (n === 0) {
    return (
      `I couldn’t find anything that matches ${c.understood}. ` +
      (c.caveat ? `${sentence(c.caveat)} ` : '') +
      (c.somethingNew ? `You might like: ${sentence(c.somethingNew)} ` : '') +
      'Try pointing at another part of the shelf and scan again.'
    );
  }
  const parts = [
    `I found ${n} ${n === 1 ? 'option' : 'options'} for ${c.understood}.`,
    ...c.options.map(describeOption),
  ];
  if (c.differences) parts.push(`The main difference: ${c.differences}`);
  if (c.deals) parts.push(`Deal: ${c.deals}`);
  if (c.somethingNew) parts.push(`Something you might not know about: ${c.somethingNew}`);
  if (c.caveat) parts.push(`Note: ${c.caveat}`);
  parts.push(
    n === 1
      ? 'To be guided to it, tap anywhere and say: get option 1.'
      : 'To be guided to one, tap anywhere and say, for example: get option 2.',
  );
  return parts.map((p) => (/[.!?]$/.test(p.trim()) ? p.trim() : `${p.trim()}.`)).join(' ');
}

export function optionWhere(o: OptionProduct): string | null {
  return o.position ? positionWords[o.position] : null;
}

/** Index of the cheapest option with a readable single price, or -1. */
export function cheapestIndex(options: OptionProduct[], parse: (p: string | null) => number | null): number {
  let best = -1;
  let bestPrice = Infinity;
  options.forEach((o, i) => {
    const p = parse(o.price);
    if (p !== null && p < bestPrice) {
      bestPrice = p;
      best = i;
    }
  });
  return best;
}

/** Capitalized, with exactly one closing punctuation mark. */
function sentence(s: string) {
  const t = capitalize(s.trim());
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

function capitalize(s: string) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

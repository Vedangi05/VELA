import { GEMINI_API_KEY, GEMINI_MODEL, hasGeminiKey, PROXY_KEY, PROXY_URL, usingProxy } from './config';
import { prefsPrompt } from '../store/prefs';

/** Adds the shopper's saved preferences (diet, allergies, avoid, budget) to a prompt. */
function withPrefs(): string {
  const p = prefsPrompt();
  return p ? `\n${p}\n` : '';
}

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

// Tried in order. If a model name has been retired (404), we move to the next.
const MODEL_CHAIN = Array.from(new Set([GEMINI_MODEL, 'gemini-flash-lite-latest', 'gemini-flash-latest']));
let workingModel: string | null = null;

type Part = { text: string } | { inline_data: { mime_type: string; data: string } };

export class GeminiError extends Error {
  constructor(
    message: string,
    public readonly kind: 'no_key' | 'rate_limited' | 'network' | 'bad_response' | 'api',
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One HTTP call to Gemini — directly, or through your secure server when configured. */
function callModel(model: string, body: object): Promise<Response> {
  if (usingProxy) {
    return fetch(PROXY_URL, {
      method: 'POST',
      // The same value works for both setups in SECURE_SETUP.md (Supabase anon key, or your own app token).
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${PROXY_KEY}`, apikey: PROXY_KEY, 'x-vela-token': PROXY_KEY },
      body: JSON.stringify({ model, body }),
    });
  }
  return fetch(`${BASE}/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
    body: JSON.stringify(body),
  });
}

async function generate(parts: Part[], maxOutputTokens = 300, jsonMode = false): Promise<string> {
  if (!hasGeminiKey) throw new GeminiError('No Gemini API key set.', 'no_key');

  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens,
      ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
    },
  };
  const models = workingModel ? [workingModel] : MODEL_CHAIN;
  let lastError: GeminiError | null = null;

  for (const model of models) {
    let res: Response | null = null;
    // One retry for brief network drops or server hiccups (common in stores).
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await callModel(model, body);
        if (res.status >= 500 && attempt === 0) {
          await sleep(1200);
          continue;
        }
        break;
      } catch {
        if (attempt === 0) {
          await sleep(1200);
          continue;
        }
        throw new GeminiError('Could not reach Gemini. Check your internet connection.', 'network');
      }
    }
    if (!res) throw new GeminiError('Could not reach Gemini. Check your internet connection.', 'network');

    if (res.status === 404) {
      lastError = new GeminiError(`Model ${model} not found.`, 'api');
      continue; // try the next model name
    }
    if (res.status === 429) {
      throw new GeminiError('Gemini free-tier limit reached. Try again in a minute.', 'rate_limited');
    }
    if (res.status === 401 && usingProxy) {
      throw new GeminiError('The secure server refused the request. Check EXPO_PUBLIC_VELA_PROXY_KEY in .env.', 'api');
    }
    const json: any = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = json?.error?.message ?? `HTTP ${res.status}`;
      throw new GeminiError(`Gemini error: ${msg}`, 'api');
    }
    const text: string = (json?.candidates?.[0]?.content?.parts ?? [])
      .map((p: any) => p?.text ?? '')
      .join('')
      .trim();
    if (!text) throw new GeminiError('Gemini returned an empty answer.', 'bad_response');
    workingModel = model;
    return text;
  }
  throw lastError ?? new GeminiError('No Gemini model available.', 'api');
}

/** Turns a short voice recording into text. */
export async function transcribe(audioBase64: string, mimeType: string): Promise<string> {
  const text = await generate(
    [
      { inline_data: { mime_type: mimeType, data: audioBase64 } },
      {
        text:
          'Transcribe exactly what the speaker says in this short recording. ' +
          'Return only the words spoken, with no quotes or commentary. ' +
          'If nothing intelligible is said, return an empty line with just: [silence]',
      },
    ],
    200,
  );
  return text === '[silence]' ? '' : text;
}

/** Describes what the camera sees, for a shopper who may not be able to see it. */
export async function describeScene(imageBase64: string, question?: string): Promise<string> {
  return generate(
    [
      { inline_data: { mime_type: 'image/jpeg', data: imageBase64 } },
      {
        text:
          'You are Vela, a shopping assistant for a blind or low-vision shopper. ' +
          'This photo is from their phone camera in a store. ' +
          (question ? `They asked: "${question}". ` : 'Describe what is in front of them. ') +
          'Answer in 1 to 3 short spoken sentences. Name products with brand, flavor and size when readable. ' +
          'If the photo is blurry or too dark, say so and suggest how to point the camera. ' +
          'Never guess text you cannot read; say it is unclear instead.' +
          withPrefs() +
          'If a readable product clearly conflicts with these preferences (e.g. contains nuts for a nut-free shopper), mention it briefly.',
      },
    ],
    250,
  );
}

// ---------------------------------------------------------------------------
// Phase 2: shelf search
// ---------------------------------------------------------------------------

export type Position = 'left' | 'center' | 'right' | 'top' | 'bottom' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export type SeenProduct = {
  brand: string | null;
  name: string | null;
  variant: string | null;
  size: string | null;
  price: string | null;
  position: Position | null;
};

export type ShelfCheck = {
  /** match: the usual item is clearly visible. possible: maybe. mismatch: a close lookalike
   *  (same brand, wrong flavor/size) is centered. not_seen: it isn't in view. unclear: photo unusable. */
  verdict: 'match' | 'possible' | 'mismatch' | 'not_seen' | 'unclear';
  position: Position | null;
  difference: string | null; // for mismatch, e.g. "this is Decaf, not Medium Roast"
  advice: string | null; // e.g. "move closer", "tilt the phone down"
  seen: SeenProduct[];
};

export type Alternative = {
  brand: string | null;
  name: string | null;
  variant: string | null;
  size: string | null;
  price: string | null;
  position: Position | null;
  why: string;
};

/** Pulls JSON out of a model reply, tolerating code fences or extra words. */
function parseJson<T>(text: string): T {
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1)) as T;
    throw new GeminiError('Gemini returned an answer I could not read.', 'bad_response');
  }
}

const POSITIONS: Position[] = ['left', 'center', 'right', 'top', 'bottom', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
const asPosition = (p: unknown): Position | null => (POSITIONS.includes(p as Position) ? (p as Position) : null);
const asText = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

function toSeen(raw: any): SeenProduct {
  return {
    brand: asText(raw?.brand),
    name: asText(raw?.name),
    variant: asText(raw?.variant),
    size: asText(raw?.size),
    price: asText(raw?.price),
    position: asPosition(raw?.position),
  };
}

/** Looks at one shelf photo and says whether the target product is in it. */
export async function checkShelf(imageBase64: string, target: string): Promise<ShelfCheck> {
  const text = await generate(
    [
      { inline_data: { mime_type: 'image/jpeg', data: imageBase64 } },
      {
        text:
          'You help a blind shopper find a specific product on a store shelf. ' +
          `The product they want is: ${target}.\n` +
          'Look at this phone-camera photo and reply with JSON only, in this exact shape:\n' +
          '{"verdict":"match|possible|mismatch|not_seen|unclear",' +
          '"position":"left|center|right|top|bottom|top-left|top-right|bottom-left|bottom-right|null",' +
          '"difference":"string or null","advice":"string or null",' +
          '"seen":[{"brand":"","name":"","variant":"","size":"","price":"","position":""}]}\n' +
          'Rules:\n' +
          '- "match" only if brand AND product AND flavor/type are clearly readable and correct. Size may be unreadable.\n' +
          '- "possible" if it looks like the right package but key text is not readable.\n' +
          '- "mismatch" if a lookalike (same brand or packaging) is near the center but the flavor, type or size is clearly different; ' +
          'put the difference in "difference" in plain words, e.g. "this is Decaf, not Medium Roast".\n' +
          '- "not_seen" if it is not in the photo. "unclear" if the photo is too blurry, dark or close to read.\n' +
          '- "position" is where the target (or lookalike) is in the photo, else null.\n' +
          '- "advice": one short tip for pointing the camera, or null.\n' +
          '- "seen": up to 6 other products you can read in the same category, with shelf price if visible. Use null for unknown fields.\n' +
          'Never guess text you cannot read.',
      },
    ],
    900,
    true,
  );
  const raw = parseJson<any>(text);
  const verdicts = ['match', 'possible', 'mismatch', 'not_seen', 'unclear'];
  return {
    verdict: verdicts.includes(raw?.verdict) ? raw.verdict : 'unclear',
    position: asPosition(raw?.position),
    difference: asText(raw?.difference),
    advice: asText(raw?.advice),
    seen: Array.isArray(raw?.seen) ? raw.seen.slice(0, 6).map(toSeen) : [],
  };
}

/** Suggests up to 3 substitutes from what's on the shelf, keeping the shopper's preferences. */
export async function suggestAlternatives(
  imageBase64: string | null,
  target: string,
  category: string,
  seenEarlier: SeenProduct[],
): Promise<{ alternatives: Alternative[]; note: string | null }> {
  const seenText = seenEarlier.length
    ? 'Products noticed earlier during the search: ' +
      seenEarlier.map((s) => [s.brand, s.name, s.variant, s.size, s.price && `(${s.price})`].filter(Boolean).join(' ')).join('; ') +
      '.\n'
    : '';
  const parts: Part[] = [];
  if (imageBase64) parts.push({ inline_data: { mime_type: 'image/jpeg', data: imageBase64 } });
  parts.push({
    text:
      `A blind shopper usually buys: ${target} (category: ${category}). It is not on the shelf.\n` +
      seenText +
      (imageBase64 ? 'The photo shows the shelf in front of them now.\n' : '') +
      'Pick up to 3 of the closest substitutes that are actually visible or were noticed, best first. ' +
      'Preserve their preferences: same type/flavor first, then same brand, then similar size. ' +
      withPrefs() +
      'Never suggest a product that conflicts with those dietary or allergy needs. ' +
      'Reply with JSON only: {"alternatives":[{"brand":"","name":"","variant":"","size":"","price":"","position":"","why":"short reason"}],' +
      '"note":"string or null"}. position is one of left|center|right|top|bottom|top-left|top-right|bottom-left|bottom-right or null. ' +
      'If nothing suitable is visible, return an empty list and explain in note. Never invent products you cannot see.',
  });
  const text = await generate(parts, 900, true);
  const raw = parseJson<any>(text);
  const alternatives: Alternative[] = Array.isArray(raw?.alternatives)
    ? raw.alternatives.slice(0, 3).map((a: any) => ({ ...toSeen(a), why: asText(a?.why) ?? '' }))
    : [];
  return { alternatives, note: asText(raw?.note) };
}

// ---------------------------------------------------------------------------
// Phase 3: guiding the hand + checking the package
// ---------------------------------------------------------------------------

export type LocateResult = {
  /** Is the target product visible on the shelf? */
  visible: boolean;
  position: Position | null;
  distance: 'far' | 'near' | 'very_close' | null;
  /** Is the shopper holding a package up close to the camera? */
  holding: boolean;
  held: SeenProduct | null;
  /** true = held package is the target, false = it's not, null = can't tell. */
  heldMatches: boolean | null;
  difference: string | null;
  advice: string | null;
};

/** Finds the target in the photo, or checks the package the shopper is holding. */
export async function locateTarget(imageBase64: string, target: string): Promise<LocateResult> {
  const text = await generate(
    [
      { inline_data: { mime_type: 'image/jpeg', data: imageBase64 } },
      {
        text:
          'You guide a blind shopper\'s hand to a product and check what they pick up. ' +
          `The product they want is: ${target}.\n` +
          'Reply with JSON only, in this exact shape:\n' +
          '{"visible":true|false,"position":"left|center|right|top|bottom|top-left|top-right|bottom-left|bottom-right|null",' +
          '"distance":"far|near|very_close|null","holding":true|false,' +
          '"held":{"brand":"","name":"","variant":"","size":""}|null,"held_matches":true|false|null,' +
          '"difference":"string or null","advice":"string or null"}\n' +
          'Rules:\n' +
          '- "holding": true if one package fills much of the photo, held close to the camera (often with a hand visible).\n' +
          '- If holding: read the package into "held". "held_matches" true only if brand, product and flavor/type clearly match ' +
          'the wanted product (size may be unreadable); false if any of them clearly differ, and say how in "difference", ' +
          'e.g. "this is Decaf, not Medium Roast"; null if the label is not readable.\n' +
          '- If not holding: "visible" says whether the wanted product is on the shelf in view; "position" is where in the photo; ' +
          '"distance" is how close the camera seems to it.\n' +
          '- "advice": one short tip, e.g. "turn the package so the front faces the camera", or null.\n' +
          'Never guess text you cannot read.',
      },
    ],
    700,
    true,
  );
  const raw = parseJson<any>(text);
  const distances = ['far', 'near', 'very_close'];
  return {
    visible: raw?.visible === true,
    position: asPosition(raw?.position),
    distance: distances.includes(raw?.distance) ? raw.distance : null,
    holding: raw?.holding === true,
    held: raw?.held && typeof raw.held === 'object' ? toSeen(raw.held) : null,
    heldMatches: typeof raw?.held_matches === 'boolean' ? raw.held_matches : null,
    difference: asText(raw?.difference),
    advice: asText(raw?.advice),
  };
}

// ---------------------------------------------------------------------------
// Phase 4: "Show me my options"
// ---------------------------------------------------------------------------

export type OptionProduct = SeenProduct & {
  unitPrice: string | null; // e.g. "$0.42/oz"
  onSale: boolean;
  saleText: string | null; // e.g. "2 for $8", "Save $1.50"
  dietTags: string[]; // e.g. ["vegetarian", "gluten-free"]
  note: string | null; // what makes it different, in a few words
  photo: number | null; // which photo it was in (1-based)
};

export type ShelfComparison = {
  query: string;
  understood: string; // how Vela understood the request, e.g. "vegetarian frozen pizzas under $6"
  options: OptionProduct[]; // best fit first, max 5
  differences: string | null; // the meaningful differences, in a couple of sentences
  deals: string | null; // discounts worth knowing about
  somethingNew: string | null; // a relevant product they might not know to ask about
  caveat: string | null; // e.g. "some price tags were unreadable"
  at: number;
};

function toOption(raw: any): OptionProduct {
  return {
    ...toSeen(raw),
    unitPrice: asText(raw?.unit_price),
    onSale: raw?.on_sale === true,
    saleText: asText(raw?.sale_text),
    dietTags: (Array.isArray(raw?.diet_tags) ? raw.diet_tags : typeof raw?.diet_tags === 'string' ? [raw.diet_tags] : [])
      .map(asText)
      .filter((t: string | null): t is string => !!t)
      .slice(0, 4),
    note: asText(raw?.note),
    photo: typeof raw?.photo === 'number' ? raw.photo : null,
  };
}

/**
 * Reads 1–3 shelf photos and answers a shopping request like
 * "vegetarian pizzas under $6": matching products, prices, differences, deals.
 */
export async function compareShelf(imagesBase64: string[], query: string): Promise<ShelfComparison> {
  const request = query.trim() || 'Show me the main options on this shelf.';
  const parts: Part[] = imagesBase64.map((data) => ({ inline_data: { mime_type: 'image/jpeg', data } }));
  parts.push({
    text:
      `You help a blind shopper choose from a store shelf. These ${imagesBase64.length} photos (numbered 1 to ${imagesBase64.length} ` +
      'in order) were taken while they moved the phone along one shelf; products may appear in more than one photo.\n' +
      `Their request: "${request}"\n` +
      withPrefs() +
      (prefsPrompt()
        ? 'Leave out products that clearly conflict with the dietary/allergy preferences unless the request asks for them; ' +
          'if a fit is unclear (e.g. allergens unreadable), include it and say so in "note". With a value preference, put the best value first.\n'
        : '') +
      'Read package labels and shelf price tags. Reply with JSON only, in this exact shape:\n' +
      '{"understood":"the request in a few words",' +
      '"options":[{"brand":"","name":"","variant":"","size":"","price":"$0.00","unit_price":"","on_sale":false,"sale_text":"",' +
      '"diet_tags":[""],"note":"what makes it different, few words","position":"left|center|right|top|bottom|top-left|top-right|bottom-left|bottom-right","photo":1}],' +
      '"differences":"","deals":"","something_new":"","caveat":""}\n' +
      'Rules:\n' +
      '- "options": only products that clearly fit the request (e.g. under the price limit, the right diet). Up to 5, best fit first. ' +
      'Each product once, even if it appears in several photos. If a fit is likely but a key fact (like the price) is unreadable, ' +
      'you may include it and say so in "note".\n' +
      '- "diet_tags": only claims printed on the package or tag (vegetarian, vegan, gluten-free, organic, etc.).\n' +
      '- "price" and "sale_text" only from a readable shelf tag that belongs to that product; else null.\n' +
      '- "position": where it is in the photo given by "photo".\n' +
      '- "differences": 1–2 short sentences on the differences that matter for this choice (price, size, price per unit, ' +
      'ingredients, diet). Not a list of every product.\n' +
      '- "deals": any sale, coupon or multi-buy tag relevant to the request, else null.\n' +
      '- "something_new": one relevant product on the shelf they might not know to ask about (a better value, a new flavor), or null.\n' +
      '- "caveat": mention unreadable tags or blurry photos briefly, else null.\n' +
      'Use null for unknown fields. Never guess text, prices or claims you cannot read.',
  });
  const text = await generate(parts, 1600, true);
  const raw = parseJson<any>(text);
  return {
    query: request,
    understood: asText(raw?.understood) ?? request,
    options: Array.isArray(raw?.options) ? raw.options.slice(0, 5).map(toOption) : [],
    differences: asText(raw?.differences),
    deals: asText(raw?.deals),
    somethingNew: asText(raw?.something_new),
    caveat: asText(raw?.caveat),
    at: Date.now(),
  };
}

/** Answers a follow-up question ("is option 2 vegan?") from the saved comparison — no new photo. */
export async function askAboutComparison(question: string, c: ShelfComparison): Promise<string> {
  const data = JSON.stringify({
    request: c.understood,
    options: c.options.map((o, i) => ({ option: i + 1, ...o })),
    differences: c.differences,
    deals: c.deals,
    something_new: c.somethingNew,
  });
  return generate(
    [
      {
        text:
          'You are Vela, a shopping assistant for a blind shopper. Earlier you read a shelf and found these options:\n' +
          data +
          `\nThe shopper now asks: "${question}"\n` +
          'Answer in 1 to 3 short spoken sentences, using only this information. Refer to products as "option 1", "option 2" etc. ' +
          'plus their name. If the answer is not in the information, say you could not read that, and suggest scanning again.',
      },
    ],
    250,
  );
}

/** "$4.99" → 4.99, "2 for $8" → null (not a single price). */
export function parsePrice(price: string | null | undefined): number | null {
  if (!price) return null;
  // Multi-buy offers aren't a single item price.
  if (/\bfor\b|\//i.test(price) || (price.match(/\d+(?:\.\d+)?/g) ?? []).length > 1) return null;
  const m = price.replace(',', '.').match(/^\s*\$?\s*(\d+(?:\.\d{1,2})?)\s*$/) ?? price.match(/\$\s*(\d+(?:\.\d{1,2})?)/);
  return m ? parseFloat(m[1]) : null;
}

// ---------------------------------------------------------------------------
// Voice-only "remember this as my usual": read the product from its label
// ---------------------------------------------------------------------------

export type ReadProduct = {
  found: boolean;
  brand: string | null;
  name: string | null;
  variant: string | null;
  size: string | null;
  category: string | null; // one or two plain words, e.g. "coffee", "pasta sauce"
  advice: string | null;
};

export async function readProduct(imageBase64: string): Promise<ReadProduct> {
  const text = await generate(
    [
      { inline_data: { mime_type: 'image/jpeg', data: imageBase64 } },
      {
        text:
          'A blind shopper is holding one grocery product up to the camera so you can identify it. ' +
          'Reply with JSON only: {"found":true|false,"brand":"","name":"","variant":"","size":"","category":"","advice":""}\n' +
          '- found: true if one product is clearly readable.\n' +
          '- name: the product name without the brand. variant: flavor, roast or type. size: e.g. "12 oz".\n' +
          '- category: one or two plain lowercase words a shopper would say, e.g. "coffee", "cereal", "pasta sauce".\n' +
          '- advice: if not readable, one short tip like "turn the package so the front faces the camera"; else null.\n' +
          'Use null for anything you cannot read. Never guess.',
      },
    ],
    400,
    true,
  );
  const raw = parseJson<any>(text);
  return {
    found: raw?.found === true && !!asText(raw?.name),
    brand: asText(raw?.brand),
    name: asText(raw?.name),
    variant: asText(raw?.variant),
    size: asText(raw?.size),
    category: asText(raw?.category)?.toLowerCase() ?? null,
    advice: asText(raw?.advice),
  };
}

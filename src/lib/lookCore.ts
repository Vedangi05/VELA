// Pure maths for "recognising a product by how it looks" (no camera, no native code),
// so it can be tested anywhere.
//
// The on-device model (MobileNetV3, MediaPipe image embedder, Apache 2.0) turns a
// 224×224 photo into 1,024 numbers — its "look". Two photos of the same package
// give similar lists; we compare them with cosine similarity (1 = identical).

export const MODEL_SIZE = 224;
export const LOOK_DIM = 1024;

/** RGBA pixels (224×224) → the model's input: RGB floats scaled to 0…1 (tested best for this model). */
export function toInputTensor(rgba: Uint8Array, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height * 3);
  for (let i = 0, p = 0, o = 0; i < width * height; i++, p += 4, o += 3) {
    out[o] = rgba[p] / 255;
    out[o + 1] = rgba[p + 1] / 255;
    out[o + 2] = rgba[p + 2] / 255;
  }
  return out;
}

/** Scales a vector to length 1, so cosine similarity is a plain dot product. */
export function normalize(v: Float32Array): Float32Array {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i] * v[i];
  const len = Math.sqrt(sum) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / len;
  return out;
}

/** Cosine similarity of two normalized vectors (−1…1). */
export function similarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) dot += a[i] * b[i];
  return dot;
}

/** Best similarity of one look against several stored looks of the same product. */
export function bestSimilarity(look: Float32Array, refs: Float32Array[]): number {
  let best = -1;
  for (const r of refs) best = Math.max(best, similarity(look, r));
  return best;
}

// Looks are stored as raw float32 bytes (4 KB each) in SQLite.
export function lookToBytes(v: Float32Array): Uint8Array {
  return new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
}

export function lookFromBytes(bytes: Uint8Array): Float32Array {
  const copy = new Uint8Array(bytes); // aligned copy
  return new Float32Array(copy.buffer, 0, Math.floor(copy.byteLength / 4));
}

export type TilePosition = 'left' | 'center' | 'right';

export type Tile = { position: TilePosition; originX: number; originY: number; width: number; height: number };

/**
 * Splits a shelf photo into overlapping left / center / right squares
 * (plus a middle band), so the model sees roughly one package at a time
 * and we can say where the product is.
 */
export function shelfTiles(width: number, height: number): Tile[] {
  const side = Math.round(Math.min(height, width * 0.5));
  const y = Math.round((height - side) / 2);
  const xs: [TilePosition, number][] = [
    ['left', 0],
    ['center', Math.round((width - side) / 2)],
    ['right', width - side],
  ];
  return xs.map(([position, x]) => ({ position, originX: x, originY: y, width: side, height: side }));
}

/** The middle square of a photo: what a held package or a close-up fills. */
export function centerTile(width: number, height: number): Tile {
  const side = Math.round(Math.min(width, height) * 0.8);
  return {
    position: 'center',
    originX: Math.round((width - side) / 2),
    originY: Math.round((height - side) / 2),
    width: side,
    height: side,
  };
}

// Thresholds, tuned on test photos with the real model (see tests): a target is
// "seen" when it scores at least LOOK_MIN and beats every other known product by
// LOOK_MARGIN (65% of real sightings found, 1 false alarm in 324). With no other
// products to compare against, the stricter LOOK_ALONE applies.
// A look match is only a *hint* ("it may be on the left"), never proof:
// lookalikes such as Decaf share the same packaging.
export const LOOK_MIN = 0.78;
export const LOOK_MARGIN = 0.02;
export const LOOK_ALONE = 0.84;

export type LookHit = { position: TilePosition; score: number };

/** True when `score` for the target is convincing given the best score of any other product. */
export function convincing(score: number, bestOther: number | null): boolean {
  if (bestOther === null) return score >= LOOK_ALONE;
  return score >= LOOK_MIN && score - bestOther >= LOOK_MARGIN;
}

/**
 * Finds the tile where the target most likely is.
 * `others` are the looks of other known products (catalog, other usuals).
 */
export function findInTiles(
  tileLooks: { position: TilePosition; look: Float32Array }[],
  target: Float32Array[],
  others: Float32Array[][],
): LookHit | null {
  if (target.length === 0) return null;
  let best: LookHit | null = null;
  for (const t of tileLooks) {
    const score = bestSimilarity(t.look, target);
    const bestOther = others.length ? Math.max(...others.map((o) => bestSimilarity(t.look, o))) : null;
    if (convincing(score, bestOther) && (!best || score > best.score)) best = { position: t.position, score };
  }
  return best;
}

/** Names the known product a look most resembles, if it's convincingly closest. */
export function nearest<T extends { looks: Float32Array[] }>(look: Float32Array, items: T[]): { item: T; score: number } | null {
  const scored = items
    .map((item) => ({ item, score: bestSimilarity(look, item.looks) }))
    .sort((a, b) => b.score - a.score);
  if (scored.length === 0) return null;
  const [first, second] = scored;
  return convincing(first.score, second ? second.score : null) ? first : null;
}

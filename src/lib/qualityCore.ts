// Pure maths for the photo checks (no camera, no files), so it can be tested anywhere.
// The camera side lives in quality.ts.

import { decode } from 'jpeg-js';

export type QualityVerdict = 'ok' | 'dark' | 'bright' | 'blurry';

export type Quality = {
  verdict: QualityVerdict;
  /** Average brightness, 0 (black) to 255 (white). */
  brightness: number;
  /** Share of pixels that are blown out to white (glare), 0..1. */
  glare: number;
  /** Edge strength; higher = sharper. Depends on the 160-pixel size used. */
  sharpness: number;
  /** One short spoken tip, or null when the photo is fine. */
  advice: string | null;
};

/** Width of the copy we analyse. Thresholds below are tuned for this size. */
export const QUALITY_WIDTH = 160;

// Tuned on test photos at QUALITY_WIDTH (see tests). Kept on the safe side:
// it's better to try reading a so-so photo than to nag the shopper.
export const DARK_BELOW = 45;
export const GLARE_ABOVE = 0.3;
export const BLURRY_BELOW = 300;

export const QUALITY_ADVICE: Record<Exclude<QualityVerdict, 'ok'>, string> = {
  dark: 'It’s too dark for me to read. Try to get more light, or move closer to the shelf lights.',
  bright: 'There’s too much glare. Tilt the phone a little, or step to one side.',
  blurry: 'The picture is blurry. Hold the phone still for a moment.',
};

/** Converts RGBA pixels to grayscale (0..255). */
export function toGray(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    // Rec. 601 luma, integer math.
    gray[i] = (rgba[p] * 299 + rgba[p + 1] * 587 + rgba[p + 2] * 114) / 1000;
  }
  return gray;
}

/** Judges a grayscale image. Pure function: no camera, no files. */
export function analyzeGray(gray: Uint8Array, width: number, height: number): Quality {
  const n = width * height;
  let sum = 0;
  let blown = 0;
  for (let i = 0; i < n; i++) {
    sum += gray[i];
    if (gray[i] >= 250) blown++;
  }
  const brightness = n ? sum / n : 0;
  const glare = n ? blown / n : 0;

  // Variance of the Laplacian: a standard, cheap measure of focus.
  let lapSum = 0;
  let lapSq = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const lap = gray[i - width] + gray[i + width] + gray[i - 1] + gray[i + 1] - 4 * gray[i];
      lapSum += lap;
      lapSq += lap * lap;
      count++;
    }
  }
  const mean = count ? lapSum / count : 0;
  const sharpness = count ? lapSq / count - mean * mean : 0;

  let verdict: QualityVerdict = 'ok';
  if (brightness < DARK_BELOW) verdict = 'dark';
  else if (glare > GLARE_ABOVE) verdict = 'bright';
  else if (sharpness < BLURRY_BELOW) verdict = 'blurry';

  return {
    verdict,
    brightness: Math.round(brightness),
    glare: Math.round(glare * 100) / 100,
    sharpness: Math.round(sharpness),
    advice: verdict === 'ok' ? null : QUALITY_ADVICE[verdict],
  };
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  return t;
})();

/** Decodes base64 to bytes without relying on Buffer or atob. */
export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let o = 0;
  for (let i = 0; i < clean.length; i++) {
    value = (value << 6) | B64_INDEX[clean.charCodeAt(i)];
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (value >> bits) & 0xff;
    }
  }
  return out.subarray(0, o);
}

/** Judges a JPEG given as base64. */
export function analyzeJpegBase64(b64: string): Quality {
  const img = decode(base64ToBytes(b64), { useTArray: true, formatAsRGBA: true });
  return analyzeGray(toGray(img.data as Uint8Array, img.width, img.height), img.width, img.height);
}

/** Too little text to judge anything from. */
export const FEW_LINES = 2;

/** Decides whether to tell the shopper how to fix the photo. Pure, for tests. */
export function adviceFor(lines: string[] | null, quality: Quality | null): string | null {
  if (!quality || quality.verdict === 'ok') return null;
  if (lines && lines.length >= FEW_LINES) return null; // it read fine anyway
  return quality.advice;
}

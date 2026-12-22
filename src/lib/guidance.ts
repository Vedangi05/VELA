// Turns where a product appears in the camera view into spoken directions.
// Pure functions so they're easy to test and tune.

import type { Position } from './gemini';

/** Where something is in the frame, as fractions of the view (0..1). */
export type FramePoint = { cx: number; cy: number; w: number };

type Bounds = { origin: { x: number; y: number }; size: { width: number; height: number } };

/**
 * Converts barcode bounds to fractions of the camera view.
 * Phones report bounds differently (view points, or already 0..1), so we
 * accept both and return null if the numbers don't make sense.
 */
export function normalizeBounds(b: Bounds | undefined | null, viewW: number, viewH: number): FramePoint | null {
  if (!b || b.size.width <= 0 || b.size.height <= 0) return null;
  const maxVal = Math.max(b.origin.x + b.size.width, b.origin.y + b.size.height);
  let x = b.origin.x, y = b.origin.y, w = b.size.width, h = b.size.height;
  if (maxVal <= 1.01) {
    // already normalized
  } else if (viewW > 0 && viewH > 0) {
    x /= viewW; w /= viewW; y /= viewH; h /= viewH;
  } else {
    return null;
  }
  const cx = x + w / 2;
  const cy = y + h / 2;
  if (cx < -0.05 || cx > 1.05 || cy < -0.05 || cy > 1.05 || w > 1.5) return null;
  return { cx: clamp(cx), cy: clamp(cy), w: Math.min(1, w) };
}

// Tuning knobs.
export const H_DEADZONE = 0.15; // how far from center counts as "centered" horizontally
export const V_DEADZONE = 0.18;
export const NEAR_WIDTH = 0.12; // barcode width (fraction of view) when "getting close"
export const REACH_WIDTH = 0.22; // close enough to reach for it
export const HELD_WIDTH = 0.3; // so big it's in hand / right at the camera

export type Cue = {
  /** Short spoken phrase. */
  say: string;
  /** Stable id for "is this the same instruction as last time?" */
  key: string;
  centered: boolean;
  /** 0 = far away, 1 = right at the camera. */
  closeness: number;
};

/** Direction from a barcode's place in the frame. The camera is the shopper's "eye". */
export function cueFromFrame(p: FramePoint): Cue {
  const dx = p.cx - 0.5;
  const dy = p.cy - 0.5;
  const horiz = Math.abs(dx) > H_DEADZONE ? (dx < 0 ? 'left' : 'right') : null;
  const vert = Math.abs(dy) > V_DEADZONE ? (dy < 0 ? 'up' : 'down') : null;
  const closeness = clamp((p.w - 0.04) / (HELD_WIDTH - 0.04));

  if (horiz || vert) {
    const parts = [horiz && `${horiz}`, vert && `${vert}`].filter(Boolean).join(' and ');
    const big = Math.abs(dx) > 0.33 || Math.abs(dy) > 0.33;
    return {
      say: `${big ? 'Move' : 'A little'} ${parts}.`,
      key: `${horiz ?? '-'}:${vert ?? '-'}:${big ? 'big' : 'small'}`,
      centered: false,
      closeness,
    };
  }
  if (p.w >= REACH_WIDTH) {
    return { say: 'It’s right in front of you. Reach forward and pick it up.', key: 'reach', centered: true, closeness };
  }
  if (p.w >= NEAR_WIDTH) return { say: 'Straight ahead. Closer.', key: 'closer', centered: true, closeness };
  return { say: 'Straight ahead. Move closer.', key: 'ahead', centered: true, closeness };
}

/** Direction from Gemini's rough grid position (slower, used when no barcode is visible). */
export function cueFromPosition(pos: Position | null, distance: 'far' | 'near' | 'very_close' | null): Cue | null {
  if (!pos) return null;
  const closeness = distance === 'very_close' ? 0.85 : distance === 'near' ? 0.5 : 0.2;
  if (pos === 'center') {
    if (distance === 'very_close') {
      return { say: 'It’s right in front of you. Reach forward and pick it up.', key: 'reach', centered: true, closeness };
    }
    return { say: 'Straight ahead. Move closer.', key: 'ahead', centered: true, closeness };
  }
  const words = pos.replace('top', 'up').replace('bottom', 'down').split('-');
  const ordered = words.sort((a) => (a === 'left' || a === 'right' ? -1 : 1));
  return { say: `Move ${ordered.join(' and ')}.`, key: `pos:${pos}`, centered: false, closeness };
}

/** Haptic pulse gap: slow when far, rapid when close (like a parking sensor). */
export function pulseIntervalMs(closeness: number): number {
  const c = clamp(closeness);
  return Math.round(900 - c * 780); // 900ms far → 120ms very close
}

function clamp(v: number, lo = 0, hi = 1) {
  return Math.min(hi, Math.max(lo, v));
}

import { create } from 'zustand';
import type { Alternative, SeenProduct, ShelfComparison } from '../lib/gemini';

// Memory for the current shopping trip only. Cleared when the app restarts.
// (Saved preferences and usual items live in SQLite instead.)

export type Turn = { id: number; role: 'shopper' | 'vela'; text: string };

export type Status = 'idle' | 'listening' | 'thinking' | 'speaking';

/** The product the shopper is currently trying to get. Persists for the trip. */
export type Target = {
  label: string; // speakable, e.g. "Starbucks Pike Place, Medium Roast, 12 oz"
  usualId: number | null; // set when it's one of the shopper's usual items
  brand: string | null;
  name: string | null;
  variant: string | null;
  size: string | null;
  barcode: string | null;
  position: string | null; // last known place, e.g. "on the left"
};

type SessionState = {
  status: Status;
  turns: Turn[];
  lastReply: string;
  /** Products Vela has noticed on shelves during this trip (for alternatives/comparisons). */
  seen: SeenProduct[];
  target: Target | null;
  /** The last list of options Vela offered (e.g. alternatives), for "get option 2". */
  options: Alternative[];
  /** The last shelf comparison ("Show me my options"), for follow-up questions. */
  comparison: ShelfComparison | null;
  setStatus: (s: Status) => void;
  addTurn: (role: Turn['role'], text: string) => void;
  addSeen: (items: SeenProduct[]) => void;
  setTarget: (t: Target | null) => void;
  updateTarget: (patch: Partial<Target>) => void;
  setOptions: (o: Alternative[]) => void;
  setComparison: (c: ShelfComparison | null) => void;
  reset: () => void;
};

let nextId = 1;

const key = (p: SeenProduct) => [p.brand, p.name, p.variant, p.size].map((v) => (v ?? '').toLowerCase().trim()).join('|');

export const useSession = create<SessionState>((set) => ({
  status: 'idle',
  turns: [],
  lastReply: '',
  seen: [],
  target: null,
  options: [],
  comparison: null,
  setStatus: (status) => set({ status }),
  addTurn: (role, text) =>
    set((s) => ({
      turns: [...s.turns.slice(-19), { id: nextId++, role, text }],
      lastReply: role === 'vela' ? text : s.lastReply,
    })),
  addSeen: (items) =>
    set((s) => {
      const known = new Set(s.seen.map(key));
      const fresh = items.filter((i) => (i.brand || i.name) && !known.has(key(i)));
      return fresh.length ? { seen: [...s.seen, ...fresh].slice(-40) } : s;
    }),
  setTarget: (target) => set({ target }),
  updateTarget: (patch) => set((s) => (s.target ? { target: { ...s.target, ...patch } } : s)),
  setOptions: (options) => set({ options }),
  setComparison: (comparison) => set({ comparison }),
  reset: () => set({ status: 'idle', turns: [], lastReply: '', seen: [], target: null, options: [], comparison: null }),
}));

/** Speakable name of a seen product, e.g. "Folgers Classic Roast, 24 oz". */
export function describeSeen(p: SeenProduct): string {
  const title = [p.brand, p.name].filter(Boolean).join(' ');
  return [title, p.variant, p.size].filter(Boolean).join(', ');
}

/** Builds a target from one of the shopper's usual items. */
export function targetFromUsual(u: {
  id: number; brand: string | null; name: string; variant: string | null; size: string | null; barcode: string | null;
}, label: string, position: string | null = null): Target {
  return { label, usualId: u.id, brand: u.brand, name: u.name, variant: u.variant, size: u.size, barcode: u.barcode, position };
}

/** Builds a target from a product Vela saw on the shelf (e.g. an alternative). */
export function targetFromSeen(p: SeenProduct, position: string | null = null): Target {
  return {
    label: describeSeen(p) || 'that product',
    usualId: null,
    brand: p.brand,
    name: p.name,
    variant: p.variant,
    size: p.size,
    barcode: null,
    position,
  };
}

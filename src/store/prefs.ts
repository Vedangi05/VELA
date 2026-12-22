import type { SQLiteDatabase } from 'expo-sqlite';
import { create } from 'zustand';
import { getPreference, setPreference } from '../lib/db';

// The shopper's lasting preferences. Saved on the phone (SQLite) and kept between trips.

export type Budget = 'value' | 'balanced' | 'any';
export type VoiceMode = 'auto' | 'vela' | 'screenreader';

export type Prefs = {
  diets: string[]; // e.g. ["vegetarian", "nut-free"]
  avoid: string; // free text: brands or ingredients, e.g. "Nestlé, palm oil"
  budget: Budget;
  speechRate: number; // 0.8 slower · 1.0 normal · 1.25 faster
  autoStop: boolean; // stop listening automatically when the shopper stops talking
  handsFree: boolean; // after Vela answers, listen again automatically
  voiceMode: VoiceMode; // who speaks: Vela's voice or the phone's screen reader
  onboarded: boolean; // first-run tip shown
  version: number; // settings format; lets new defaults reach existing installs
};

export const DIET_CHOICES = [
  'vegetarian', 'vegan', 'gluten-free', 'dairy-free', 'nut-free', 'egg-free', 'halal', 'kosher', 'low-sugar', 'low-sodium',
];

export const DEFAULT_PREFS: Prefs = {
  diets: [],
  avoid: '',
  budget: 'balanced',
  speechRate: 1.0,
  autoStop: true,
  handsFree: true, // no-touch by default: Vela listens again after every answer
  voiceMode: 'vela', // Vela's own voice; doesn't need VoiceOver/TalkBack
  onboarded: false,
  version: 2,
};

const KEY = 'prefs';

type PrefsState = {
  prefs: Prefs;
  loaded: boolean;
  load: (db: SQLiteDatabase) => Promise<void>;
  update: (db: SQLiteDatabase, patch: Partial<Prefs>) => Promise<void>;
};

export const usePrefs = create<PrefsState>((set, get) => ({
  prefs: DEFAULT_PREFS,
  loaded: false,
  load: async (db) => {
    const raw = await getPreference(db, KEY);
    let prefs = DEFAULT_PREFS;
    if (raw) {
      try {
        prefs = sanitizePrefs(JSON.parse(raw));
      } catch {
        // corrupted value: fall back to defaults
      }
    }
    set({ prefs, loaded: true });
  },
  update: async (db, patch) => {
    const prefs = sanitizePrefs({ ...get().prefs, ...patch });
    set({ prefs });
    await setPreference(db, KEY, JSON.stringify(prefs));
  },
}));

/** Accepts anything (e.g. from a backup file) and returns valid preferences. */
export function sanitizePrefs(raw: any): Prefs {
  const p = raw && typeof raw === 'object' ? { ...raw } : {};
  if (p.version !== 2) {
    // Settings saved by older versions: switch on the new no-touch defaults.
    p.handsFree = true;
    p.autoStop = true;
    p.voiceMode = 'vela';
  }
  return {
    diets: Array.isArray(p.diets) ? p.diets.filter((d: unknown) => typeof d === 'string' && DIET_CHOICES.includes(d)) : [],
    avoid: typeof p.avoid === 'string' ? p.avoid.slice(0, 200) : '',
    budget: ['value', 'balanced', 'any'].includes(p.budget) ? p.budget : 'balanced',
    speechRate: typeof p.speechRate === 'number' ? Math.min(1.5, Math.max(0.6, p.speechRate)) : 1.0,
    autoStop: typeof p.autoStop === 'boolean' ? p.autoStop : true,
    handsFree: typeof p.handsFree === 'boolean' ? p.handsFree : false,
    voiceMode: ['auto', 'vela', 'screenreader'].includes(p.voiceMode) ? p.voiceMode : 'auto',
    onboarded: p.onboarded === true,
    version: 2,
  };
}

/** One line for AI prompts, e.g. "Shopper preferences: must be vegetarian and nut-free; avoid: palm oil; prefers good value." */
export function prefsPrompt(p: Prefs = usePrefs.getState().prefs): string {
  const parts: string[] = [];
  if (p.diets.length) parts.push(`must be ${joinAnd(p.diets)}`);
  if (p.avoid.trim()) parts.push(`avoid: ${p.avoid.trim()}`);
  if (p.budget === 'value') parts.push('prefers the best value / lowest price');
  if (parts.length === 0) return '';
  return `Shopper preferences (always respect these): ${parts.join('; ')}.`;
}

/** Spoken summary, e.g. "vegetarian and nut-free, avoiding palm oil, best value". */
export function describePrefs(p: Prefs): string {
  const parts: string[] = [];
  if (p.diets.length) parts.push(joinAnd(p.diets));
  if (p.avoid.trim()) parts.push(`avoiding ${p.avoid.trim()}`);
  if (p.budget === 'value') parts.push('best value first');
  return parts.length ? parts.join(', ') : 'no food preferences set';
}

function joinAnd(items: string[]) {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// App configuration read from the .env file (see .env.example).
//
// Two ways to reach Gemini:
//  1. Direct key (EXPO_PUBLIC_GEMINI_API_KEY) — simplest, fine for testing on your own phones,
//     but the key is bundled into the app.
//  2. Secure server (EXPO_PUBLIC_VELA_PROXY_URL + EXPO_PUBLIC_VELA_PROXY_KEY) — the Gemini key
//     stays on your free Supabase server and never ships in the app. Use this before sharing
//     the app with anyone. Setup: see SECURE_SETUP.md. When set, it takes priority.

export const GEMINI_API_KEY = process.env.EXPO_PUBLIC_GEMINI_API_KEY?.trim() ?? '';

// Model names change often. If this one stops working, Vela automatically
// falls back to Google's "latest" aliases (see gemini.ts).
export const GEMINI_MODEL = process.env.EXPO_PUBLIC_GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';

export const PROXY_URL = process.env.EXPO_PUBLIC_VELA_PROXY_URL?.trim() ?? '';
// The Supabase "anon" / publishable key: designed to be public; it only lets the app call your function.
export const PROXY_KEY = process.env.EXPO_PUBLIC_VELA_PROXY_KEY?.trim() ?? '';

export const usingProxy = PROXY_URL.length > 0;

/** true when Vela can use AI features (either connection method). */
export const hasGeminiKey = usingProxy || GEMINI_API_KEY.length > 0;

export const aiConnection: 'secure server' | 'direct key' | 'not set up' = usingProxy
  ? 'secure server'
  : GEMINI_API_KEY
    ? 'direct key'
    : 'not set up';

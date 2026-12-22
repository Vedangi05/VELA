// Vela secure server — a Supabase Edge Function (free tier).
//
// The phone app sends its Gemini requests here instead of to Google.
// This function adds the Gemini API key (stored as a server secret) and forwards
// the request, so the key never ships inside the app.
//
// Setup: see SECURE_SETUP.md in the project folder.

const GEMINI_API_KEY = Deno.env.get('GEMINI_API_KEY') ?? '';
// Optional: a shared password the app must send (useful if you turn off "Verify JWT").
const VELA_APP_TOKEN = Deno.env.get('VELA_APP_TOKEN') ?? '';
const GOOGLE = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_BODY_BYTES = 8_000_000; // ~3 photos plus text
const ALLOWED_MODEL = /^gemini-[a-z0-9.\-]{1,60}$/;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-vela-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: { message: 'Use POST.' } });
  if (!GEMINI_API_KEY) return reply(500, { error: { message: 'Server is missing the GEMINI_API_KEY secret.' } });
  if (VELA_APP_TOKEN && req.headers.get('x-vela-token') !== VELA_APP_TOKEN) {
    return reply(401, { error: { message: 'Wrong app token.' } });
  }

  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return reply(413, { error: { message: 'Request too large.' } });

  let payload: { model?: unknown; body?: { contents?: unknown; generationConfig?: unknown } };
  try {
    payload = JSON.parse(raw);
  } catch {
    return reply(400, { error: { message: 'Invalid JSON.' } });
  }

  const model = typeof payload.model === 'string' ? payload.model : '';
  if (!ALLOWED_MODEL.test(model)) return reply(400, { error: { message: 'Model not allowed.' } });
  if (!payload.body || !Array.isArray(payload.body.contents)) return reply(400, { error: { message: 'Missing contents.' } });

  // Only forward the fields Vela uses — nothing else from the client reaches Google.
  const upstream = await fetch(`${GOOGLE}/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
    body: JSON.stringify({ contents: payload.body.contents, generationConfig: payload.body.generationConfig ?? {} }),
  });

  return new Response(await upstream.text(), {
    status: upstream.status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });
});

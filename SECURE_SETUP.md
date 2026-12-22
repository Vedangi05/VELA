# Secure setup — keep your Gemini key off the phone

Right now your Gemini key is in `.env`, which gets bundled into the app. That's fine
while only you test Vela. **Before you share Vela with anyone**, move the key to a small
free server so it never ships inside the app.

This uses a **Supabase Edge Function** (free tier). Everything happens in your web
browser — no installs. Takes about 10 minutes.

---

## 1. Create a free Supabase project

1. Go to **https://supabase.com** → **Start your project** → sign up (GitHub or email).
2. Click **New project**. Name it `vela`, choose a database password (save it somewhere),
   pick the region closest to you, keep the **Free** plan → **Create new project**.
3. Wait a minute or two while it sets up.

## 2. Add your Gemini key as a server secret

1. In the left sidebar: **Edge Functions → Secrets**.
2. Add a secret:
   - Name: `GEMINI_API_KEY`
   - Value: your Gemini key (the same `AIza…` value that's in your `.env` now)
3. Save.

## 3. Create the function

1. Left sidebar: **Edge Functions → Functions** → **Deploy a new function** → **Via Editor**.
2. Delete the sample code in the editor.
3. Open `supabase/functions/gemini-proxy/index.ts` from your `vela` folder (TextEdit or
   VS Code), copy **all** of it, and paste it into the editor.
4. Name the function exactly: `gemini-proxy`
5. Click **Deploy**.
6. Copy the function's URL. It looks like:
   `https://abcdefghijkl.supabase.co/functions/v1/gemini-proxy`

## 4. Get the key the app uses to call your function

Go to **Project Settings → API Keys**. Use **one** of these setups:

**Setup A (recommended):** if you see a **legacy "anon" key** (a long value starting with `eyJ`),
copy it. Leave "Verify JWT" on for the function (the default).

**Setup B:** if you only see newer keys (starting with `sb_publishable_`) and the app gets
"refused the request" errors with Setup A:
1. Make up a long random password, e.g. `vela-7Hq2-pL9x-Rt4m`.
2. **Edge Functions → Secrets** → add `VELA_APP_TOKEN` = that password.
3. Open the `gemini-proxy` function → **Details / Settings** → turn **off** "Verify JWT" (or
   "Enforce JWT verification") → save.
4. Use that password as the key in the next step.

## 5. Point the app at your function

Open `.env` in your `vela` folder (`open -e .env` in Terminal) and add these two lines:

```
EXPO_PUBLIC_VELA_PROXY_URL=https://abcdefghijkl.supabase.co/functions/v1/gemini-proxy
EXPO_PUBLIC_VELA_PROXY_KEY=paste-the-anon-key-or-your-password-here
```

Then **delete the value** after `EXPO_PUBLIC_GEMINI_API_KEY=` (leave the line empty). The key now
lives only on Supabase.

Restart the app: `npx expo start --tunnel --clear`

## 6. Check it

In Vela, open **Settings → Connection**. It should say **AI: secure server**.
Then say "what is in front of me" — if you get an answer, it works.

---

### Troubleshooting

| Message | Fix |
|---|---|
| "The secure server refused the request" | Wrong `EXPO_PUBLIC_VELA_PROXY_KEY`, or try Setup B |
| "Server is missing the GEMINI_API_KEY secret" | Step 2 — check the secret name is exactly `GEMINI_API_KEY` |
| "Gemini error: API key not valid" | The secret's value is wrong — paste your Gemini key again |
| Settings still says "direct key" | `.env` not saved, or app not restarted with `--clear` |

### Notes

- Supabase's free plan pauses projects after about a week with no activity; open the
  Supabase dashboard and click **Restore** if Vela suddenly can't reach the server.
- The anon key / app password is not secret in the same way — it only lets the app call
  *your* function, which only forwards Gemini requests. Your Gemini key stays private.
- You can see every request in **Edge Functions → gemini-proxy → Logs**.

# Vela — Phase 1

Camera + voice shopping assistant (React Native + Expo SDK 58, TypeScript).

## Using Vela without sight (voice-only guide)

Vela is designed so a blind or low-vision shopper never has to find a button.

- **Tap anywhere on the camera view to talk** — on every screen. With auto-stop on (default),
  just stop talking and Vela answers. With VoiceOver on: double-tap anywhere, or use the
  **two-finger double-tap** ("magic tap"). The **two-finger scrub** (Z gesture) goes back.
- **Hands-free:** say *"turn on hands-free"* and Vela listens again after every answer.
  Say *"stop listening"* to pause.
- Vela **never talks over you**: messages that arrive while you speak are held and read after.
- Camera permission is requested automatically with the phone's own (screen-reader friendly) dialog.

### What to say

| Where | Say |
|---|---|
| Anywhere on the main screen | "help" · "repeat" · "what is in front of me" |
| Save a usual | "remember this as my usual coffee" → show the barcode or front label → saved. "undo" if wrong |
| Delete a usual | "forget my usual coffee" → "yes" |
| Find it | "find my usual coffee" → while searching: "find alternatives", "repeat", "stop" |
| After it's found | "help me get it" · "keep searching" · "done" |
| Alternatives | "get option 2" · "tell me about option 1" · "search again" |
| Being guided | "check it" (when holding it) · "where is it" · "stop" |
| Compare | "what vegetarian pizzas here are under 6 dollars" → "get option 2", "which is cheapest", "is option 1 vegan", "scan again" |
| Preferences | "I'm vegetarian" · "I'm allergic to nuts" · "avoid palm oil" · "what are my preferences" · "clear my preferences" |
| Voice | "speak faster" · "speak slower" · "turn on hands-free" · "stop listening" |

Everything on screen also has screen-reader labels, so VoiceOver/TalkBack users can still
swipe through the buttons if they prefer.

## What Phase 1 does

- Full-screen camera with one big **Tap to talk** button (tap, speak, tap again).
- Vela answers out loud and shows the conversation on screen, with vibration cues.
- Understands: *find my usual coffee*, *what are my usuals*, *save my usual*,
  *what is in front of me*, *repeat*, *stop*, *help*.
- **My usuals** screen: add the products you buy regularly — scan a barcode to
  auto-fill brand, name and size (from the free Open Food Facts database), or type them.
- Usual items are stored on the phone and survive app restarts.
- **Type instead** option for testing without speaking.

Not in Phase 1 yet: shelf search, comparing options, guiding your hand to a product.

## One-time setup (on your Mac)

1. **Install Node.js** (LTS) from https://nodejs.org if `node -v` in Terminal doesn't print a version.
2. **Install Expo Go** on your iPhone (App Store) and/or Android phone (Play Store).
3. **Get a free Gemini API key** at https://aistudio.google.com/apikey (sign in with Google → *Create API key*).
4. In Terminal:
   ```bash
   cd ~/Desktop/MyProjects/VELA/Prototype/vela
   cp .env.example .env
   open -e .env          # paste your key after EXPO_PUBLIC_GEMINI_API_KEY=  and save
   npm install
   ```

## Run it

```bash
cd ~/Desktop/MyProjects/VELA/Prototype/vela
npx expo start
```

A QR code appears in Terminal. Your phone and Mac must be on the **same Wi-Fi**.

- **iPhone:** open the normal Camera app, point it at the QR code, tap the banner.
- **Android:** open Expo Go → *Scan QR code*.

If the phone can't connect (office/school Wi-Fi often blocks it), stop with Ctrl+C and run
`npx expo start --tunnel` instead.

After changing `.env`, restart with `npx expo start --clear`.

## Test checklist

| # | Do this | Expect |
|---|---|---|
| 1 | Open the app | Asks for camera permission, then says "Vela is ready…" |
| 2 | Tap **Type instead**, type `help`, Send | Lists what you can say, out loud |
| 3 | Tap **My usuals → + Add a usual item → Scan barcode**, scan any grocery barcode | Brand/name/size fill in and are read out |
| 4 | Add category `coffee`, tap **Save** | "Saved. Your usual coffee is…" |
| 5 | Close the app fully, reopen, open **My usuals** | Item is still there |
| 6 | Back on main screen: tap the big button, say "find my usual coffee", tap again | Vela reads back your saved coffee |
| 7 | Say "what are my usuals" | Lists every saved item |
| 8 | Point at a product, say "what is in front of me" | Describes it (brand, flavor, size if readable) |
| 9 | Say "repeat" | Repeats the last answer |
| 10 | Say "find my usual tea" (not saved) | Says it's not saved and how to add it |
| 11 | Turn on VoiceOver (iPhone) / TalkBack (Android) and swipe through | Every button has a clear spoken label |

Things worth noting while testing: how accurate the transcription is, how long answers
take, whether the iPhone speaks through the loud speaker, and any crash or freeze.

## Phase 2 — "Find my usual" guided shelf search

Say **"find my usual coffee"** (or any saved category). A search screen opens and Vela
guides you along the shelf. Two things run at the same time:

- **Live barcode scanning** (on the phone, instant, free): the moment your usual's barcode
  is in view, Vela says *"Found it!"* and whether it's on the left, center or right.
  Same brand but wrong size or flavor → *"Careful: that's … not your usual."*
- **Label reading** (Gemini, every ~5 seconds): reads package text, so it can spot your
  item even when the barcode isn't visible, warn about lookalikes (e.g. Decaf instead of
  Medium Roast), and tell you what else is on the shelf.

If it isn't found after about a minute, Vela offers **Find alternatives**: up to 3
substitutes from what it can see, keeping your preferences (same type/flavor first, then
brand, then size), with prices if the shelf tag is readable.

When Vela matches a usual item that had no barcode saved, it **remembers the barcode**
automatically, so the next search is instant.

### Phase 2 test checklist (works at home with your own groceries)

| # | Do this | Expect |
|---|---|---|
| 1 | Save a usual from a product you have **by scanning its barcode** | Saved with barcode |
| 2 | Put it on a table/shelf among 4–5 other items. Say "find my usual …" | Search screen opens, spoken instructions |
| 3 | Sweep slowly until its barcode is visible | "Found it! It's on the left/center/right…", double vibration, green banner |
| 4 | Save a usual by **typing only** (no barcode), e.g. a cereal you own. Search for it, keep the front label in view | Within a few checks: "I can see your …" |
| 5 | Then show its barcode | "Confirmed by barcode", and the barcode is now saved in My usuals |
| 6 | Show a *different size or flavor* from the same brand (if you have one) | "Careful: … not your usual" |
| 7 | Search for something that isn't there, wait ~1 minute | Offers alternatives; tap **Find alternatives** → up to 3 options read out |
| 8 | Tap **Stop** / **Done** | Back to the main screen |

Tips: good lighting helps; hold the phone 30–60 cm (1–2 ft) from the shelf; move slowly.
Real-store testing is the real test — note what it misses or gets wrong.

## Phase 3 — "Help me get that one"

After Vela finds your usual (green **FOUND** banner), tap **Help me get it**. Or tap one of
the **alternatives** ("Get this one ›"). From the main screen you can also say
**"help me get that one"** or **"get option 2"**.

- **Live directions:** "Move left." "A little up." "Straight ahead. Closer." "It's right in
  front of you. Reach forward and pick it up."
- **Parking-sensor vibration** + a yellow closeness bar: pulses get faster as you get closer.
- **Package check:** hold what you picked up close to the camera.
  - Barcode facing the camera → instant check.
  - Front label facing the camera → tap **I'm holding it — check it** (Gemini reads the label).
  - Right one → "Yes! That's your … You've got it." (triple vibration, green banner)
  - Wrong one → "Not that one. That's Pike Place Decaf, not your Pike Place Medium Roast.
    Put it back. The one you want was on the left." — and it keeps guiding you.
- The chosen product stays remembered for the rest of the trip.

How it locates things: barcodes give fast, precise directions (several per second).
When no barcode is visible, Vela checks a photo with Gemini about every 4 seconds —
slower and rougher ("move right", "move up").

### Phase 3 test checklist

| # | Do this | Expect |
|---|---|---|
| 1 | Find a usual that has a barcode saved (Phase 2), tap **Help me get it** | "Let's get your …", spoken instructions |
| 2 | Point the camera so the item's barcode is off to one side | "Move left/right", slow vibrations |
| 3 | Center it and move closer | "Straight ahead. Closer." → "right in front of you", faster vibrations, bar fills |
| 4 | Pick it up and hold its barcode close to the camera | "Yes! That's your … Barcode confirmed." |
| 5 | Tap **Check again**, then hold up a *different* product's barcode close | "Not that one. That's … Put it back." |
| 6 | Hold the correct product's *front* to the camera, tap **I'm holding it — check it** | "Yes, that looks like your … The label matches." |
| 7 | Search for something missing → **Find alternatives** → tap an option | Guides you to that alternative |
| 8 | Back on the main screen say "help me get that one" | Re-opens guidance for the last product |

Tips: barcodes on the back/bottom of packages are what make guidance fast — when you're
close, tilting or turning the package helps. Screen-photo tests work for label checks but
not barcodes on most laptop screens.

## Phase 4 — "Show me my options"

Ask a shopping question out loud, for example:

- "What vegetarian pizzas here are under 6 dollars?"
- "Which cereal has the least sugar?"
- "Compare the pasta sauces." / "Any deals on coffee?" / "Show me my options."

Vela takes **3 pictures** while you move the phone slowly left to right (you feel a tap
for each), sends them to Gemini in **one** request, and then reads out:

- up to 5 matching products, best fit first, with price, sale tags and diet labels
- the **main difference** that matters (price, size, price per ounce, ingredients)
- any **deal** on the shelf, and **something new** you might not know to ask about
- a note if some price tags were unreadable

Tap an option (or say **"get option 2"**) and Phase 3 guides you to it.

Follow-up questions work from the main screen for the rest of the trip, without rescanning:

- "Which one was cheapest?"
- "Tell me more about option 2."
- "Is option 1 vegan?" / "Does option 3 have a deal?"
- "Read the options again."

### Phase 4 test checklist

| # | Do this | Expect |
|---|---|---|
| 1 | Line up 4–6 products at home (cans, boxes, snacks). Say "show me my options" | 3 taps, then a spoken list of what's there |
| 2 | Ask "which of these are under 3 dollars?" (put price stickers/notes on a few) | Only matching items, with prices |
| 3 | Ask "which one was cheapest?" | Answers from the last scan, no new photos |
| 4 | Ask "tell me more about option 2" | Reads option 2's details |
| 5 | Ask "is option 1 vegetarian?" | Answers from what it read (or says it couldn't read that) |
| 6 | Say "get option 2" | Phase 3 guidance to that product |
| 7 | In a real store, try "what vegetarian pizzas here are under 6 dollars?" | The real test — note misses and wrong prices |

Tips: price tags are small — stand about 50–80 cm (2–2.5 ft) from the shelf, steady, good light.
Each scan uses one Gemini request, so you can scan a lot within the free limits.

## Phase 5 — Polish

New **Settings** button (top right of the main screen). Say **"open settings"** too.

- **Food preferences:** diet and allergies (vegetarian, vegan, gluten-free, nut-free, …),
  brands/ingredients to avoid, and budget (best value / balanced). Vela applies them
  automatically: alternatives and options leave out products that conflict, and label
  descriptions mention a conflict (e.g. "contains nuts"). Say **"what are my preferences"**.
- **Hands-free voice:**
  - *Stop listening automatically* (on by default): tap once and just talk — Vela notices when
    you stop speaking. No second tap needed.
  - *Hands-free conversation* (off by default): after each answer Vela listens again by itself.
    Say **"stop listening"** (or "that's all") to pause; tap the button to resume.
- **Speaking speed:** slower / normal / faster, with a "Test voice" button.
- **Who speaks:** *Automatic* uses VoiceOver/TalkBack when it's on, so two voices don't talk
  over each other. Or force Vela's voice / the screen reader.
- **Backup:** *Save a backup file* → save it to Files, iCloud Drive, Google Drive or email.
  *Restore from a backup* on a new phone → usual items (no duplicates) + preferences come back.
- **Offline:** a red banner and a spoken notice when the internet drops; barcode scanning keeps
  working. Brief network hiccups are retried automatically.
- **First-run tip** about setting your diet.
- **Secure key option:** see **SECURE_SETUP.md** to move the Gemini key to a free Supabase
  server before sharing the app. Settings → Connection shows which mode is active.

### Phase 5 test checklist

| # | Do this | Expect |
|---|---|---|
| 1 | Settings → tick *vegetarian*, set Budget *Best value* | "Now: vegetarian, best value first" |
| 2 | Main screen: "what are my preferences" | Reads them back |
| 3 | Line up products incl. one with meat; "show me my options" | Meat product left out (or flagged) |
| 4 | Tap Talk once, say "help", then just stop talking | Vela stops listening by itself (~1.5 s) |
| 5 | Settings → turn on *Hands-free conversation*; go back | After each answer it listens again |
| 6 | Say "stop listening" | Pauses until you tap |
| 7 | Settings → Speaking speed *Faster* → Test voice | Faster voice |
| 8 | Settings → *Save a backup file* → save to Files | Share sheet, file saved |
| 9 | Delete a usual, then *Restore from a backup* | Item comes back, others skipped as duplicates |
| 10 | Turn on airplane mode | Red offline banner + spoken notice; scanning still works |
| 11 | Turn on VoiceOver/TalkBack, use the app | Announcements come through the screen reader |

## Troubleshooting

- **"Voice needs a Gemini key"** → `.env` is missing or the key is empty; restart with `--clear`.
- **"Gemini free-tier limit reached"** → wait a minute; free limits are per minute/day.
- **"Gemini error: … model …"** → set `EXPO_PUBLIC_GEMINI_MODEL` in `.env` to a current Flash-Lite model name from https://ai.google.dev/gemini-api/docs/models.
- **Expo Go says the SDK is unsupported** → update Expo Go from the app store.

## Project layout

```
src/app/_layout.tsx      app shell, database setup
src/app/index.tsx        main camera + voice screen
src/app/usuals.tsx       My usuals list, add form, barcode scanner
src/app/search.tsx       Phase 2 guided shelf search + alternatives
src/app/get.tsx          Phase 3 hand guidance + package check
src/lib/matching.ts      is this product my usual? (barcode, brand, size, flavor)
src/lib/guidance.ts      position in camera → "move left / closer" + vibration speed
src/app/options.tsx      Phase 4 shelf comparison ("show me my options")
src/lib/optionsSpeech.ts turns a comparison into spoken sentences
src/app/settings.tsx     Phase 5 settings: preferences, voice, backup, connection
src/store/prefs.ts       saved preferences + how they're added to AI requests
src/lib/silence.ts       notices when you stop talking (hands-free)
src/lib/backup.ts        backup file export / restore
supabase/functions/gemini-proxy/index.ts   optional secure server (SECURE_SETUP.md)
src/lib/photo.ts         takes + shrinks photos for Gemini
src/lib/intents.ts       understands what you said (offline rules)
src/lib/db.ts            on-phone database (usual items, preferences)
src/lib/gemini.ts        Gemini calls: transcription, scene description
src/lib/useVoiceInput.ts microphone recording
src/lib/speech.ts        speaking + vibration
src/lib/openFoodFacts.ts barcode → product lookup
src/store/session.ts     memory for the current trip
```

> Note: the Gemini key is bundled into the app for testing on your own phones.
> Don't share builds publicly until the key moves behind a backend (Phase 5).

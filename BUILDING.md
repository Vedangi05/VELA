# Building and running Vela

## One-time setup (on your Mac)

Vela runs as its **own app** (a development build), not inside Expo Go. Both apps are built
in the cloud for free, so you don't need Android Studio or Xcode on your Mac.

1. **Install Node.js** (LTS) from https://nodejs.org if `node -v` in Terminal doesn't print a version.
2. **Get a free Gemini API key** at https://aistudio.google.com/apikey (sign in with Google → *Create API key*).
3. In Terminal:
   ```bash
   cd ~/Desktop/MyProjects/VELA/Prototype/vela
   cp .env.example .env
   open -e .env          # paste your key after EXPO_PUBLIC_GEMINI_API_KEY=  and save
   npm install
   npm install -g eas-cli
   eas login             # your Expo account
   eas init              # links this project to your Expo account (once)
   ```

## Build the Vela app

You only rebuild when **native** parts change (a new camera, AI or other native library).
Normal code changes just reload (see *Run it*).

### Android (free Expo cloud build, 15 a month)

```bash
eas build --profile development --platform android
```

When it finishes (it can wait in a queue on the free plan), Terminal and the Expo website
show a link and QR code. Open it on the Android phone and install the app
(allow *install unknown apps* if asked). You can send the same link to testers.

### iPhone (free GitHub build + Sideloadly)

1. Put the project on GitHub (a free account). Your `.env` is ignored and is never uploaded.
2. On GitHub: **Actions → iPhone dev build → Run workflow**. It takes about 15–25 minutes.
3. When it's green, open the run and download **Vela-dev-ipa** (unzip it to get `Vela-dev.ipa`).
4. Install **Sideloadly** (https://sideloadly.io) on your Mac. Plug in the iPhone with a cable.
5. Drag `Vela-dev.ipa` into Sideloadly, enter your Apple ID, press *Start*.
6. On the iPhone: *Settings → General → VPN & Device Management* → trust your Apple ID.
   Also turn on *Settings → Privacy & Security → Developer Mode* (iOS 16+), then restart.

With a free Apple ID the app stops opening after **7 days**: repeat step 5 (no new build needed).
Only your own iPhone can run it; up to 3 such apps at a time.

Pick **macos-26** in the "GitHub Mac to build on" box. If a run fails with *"The job was not
acquired by Runner"*, GitHub's Macs were busy: try again later, or use the Expo route below.

### iPhone, other route (free Expo cloud build + Sideloadly)

Use this when GitHub's Macs are busy. Expo's free plan includes 15 iPhone builds a month.

```bash
eas build --platform ios --profile sideload
```

It uploads the project (without `.env`), builds on Expo's Mac, and prints a link. Open the
link, download the `.ipa` file, and install it with Sideloadly as in steps 4–6 above.
The steps it runs are in `.eas/build/sideload-ios.yml`.

## Run it

```bash
cd ~/Desktop/MyProjects/VELA/Prototype/vela
npx expo start
```

Open the **Vela** app on the phone (not Expo Go). It finds your Mac on the **same Wi-Fi**,
or scan the QR code from Terminal. Code changes appear on the phone in seconds.

If the phone can't connect (office/school Wi-Fi often blocks it), stop with Ctrl+C and run
`npx expo start --tunnel` instead.

After changing `.env`, restart with `npx expo start --clear`.

## Troubleshooting builds

- **Vela app shows "No development servers found"** → run `npx expo start` on the Mac (same Wi-Fi), or scan its QR code; try `--tunnel` on school/office Wi-Fi.
- **Vela app closes right after opening, or crashes after you added a native library** → that change needs a new build (see *Build the Vela app*).
- **iPhone app won't open after a week** → the free Apple ID signature expired; reinstall the same `.ipa` with Sideloadly.
- **iPhone says "Untrusted Developer"** → *Settings → General → VPN & Device Management* → trust your Apple ID.

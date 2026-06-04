# MY CLOVER — Mobile App 🍀

Native **iOS + Android** app for MY CLOVER, built with **Expo (SDK 56) + Expo Router + TypeScript**.
It talks to the same backend and database as the web app — Supabase Auth (JWT) and the
NestJS API at `/api/v1` — so it is a real native client, not a PWA wrapper.

## Stack

- **Expo Router** file-based navigation, React 19 / RN 0.85
- **Supabase** auth (AsyncStorage session) + Realtime (notifications)
- **NestJS API** via axios with a Bearer-token interceptor
- **TanStack Query** (server state) + **Zustand** (client state)
- **Theme:** MY CLOVER palette (ivory / forest green / gold), Cormorant Garamond + DM Sans,
  Lottie animations, LinearGradient — kept in lockstep with `webapp`.

## Run it (development)

```bash
cd apps/mobile
npm install
npm start          # then scan the QR with Expo Go, or press a / i for emulators
```

Requirements:

- The **NestJS backend** must be running on port **3000** and reachable on your LAN.
  In dev the app auto-detects the Metro host and talks to `http://<that-host>:3000`
  (so Expo Go on a phone on the **same Wi-Fi** just works). No config needed.
- Override the API URL for a deployed backend by setting `EXPO_PUBLIC_API_URL` in `.env`.

### Environment (`.env`)

Public values only (safe to embed). Generated from the web app's env:

```
EXPO_PUBLIC_SUPABASE_URL=...
EXPO_PUBLIC_SUPABASE_ANON_KEY=...
# EXPO_PUBLIC_API_URL=https://api.myclover.win   # production / TestFlight / Play
```

## Build for the stores (EAS)

The app is configured for [EAS Build](https://docs.expo.dev/build/introduction/) via `eas.json`.

```bash
npm i -g eas-cli
eas login                       # your Expo account
eas init                        # links the project (writes extra.eas.projectId)

eas build -p android --profile preview      # internal APK for testing
eas build -p android --profile production   # AAB for Google Play
eas build -p ios     --profile production   # IPA for the App Store (Apple account required)

eas submit -p android --profile production
eas submit -p ios     --profile production
```

- iOS bundle id / Android package: `win.myclover.app`
- App icon, adaptive icon and splash are the MY CLOVER clover on ivory
  (`assets/images/icon.png`, `android-icon-foreground.png`, `splash-icon.png`).

## Project layout

```
src/
├─ app/                    # Expo Router routes
│  ├─ (auth)/              # login · register · forgot-password
│  ├─ (app)/               # tab bar: home · lotteries · create · wallet · profile
│  ├─ lottery/[id].tsx     # lottery detail + buy bar
│  ├─ notifications.tsx    # realtime feed
│  └─ pro.tsx              # subscription
├─ components/             # ui/ primitives + lottery/ wallet/ dashboard/ pieces
├─ hooks/                  # React Query hooks per domain
├─ lib/                    # env · supabase · api · storage
├─ providers/              # query · auth (+ gate)
├─ store/                  # zustand
├─ theme/                  # colors · typography · spacing · lottie/icon registries
└─ utils/                  # formatting
```

## Verify

```bash
npx tsc --noEmit       # types
npx expo-doctor        # config / dependency health
npx expo export -p android   # full Metro bundle (catches runtime import errors)
```

# MY CLOVER — Mobile App 🍀

> ## 🅿️ PARKED — half-finished, kept on purpose
>
> **Work on this stopped, and that was a decision, not neglect.** A lottery app cannot realistically
> be listed on the App Store or Google Play, so finishing it was effort spent on something that could
> not ship. It is parked to be picked up later.
>
> **Do not delete it, and do not "tidy" it away as dead code.** It is also not a shipping product, so
> nothing here should be treated as live: no deploy step touches it, and no pm2 process runs it.
>
> **Before you pick it up again, three things below are already out of date** — see
> *Picking this up later*.

Native **iOS + Android** app for MY CLOVER, built with **Expo (SDK 56) + Expo Router + TypeScript**.
It talks to the same backend and database as the web app — Supabase Auth (JWT) and the platform API
at `/api/v1` — so it is a real native client, not a PWA wrapper.

## Picking this up later

The platform moved on while this sat still. Nothing below is broken code — it is code written
against a world that changed:

1. **The NestJS backend is gone.** It was replaced by **ASP.NET Core** (`backend-dotnet/`), which
   listens on **:5080**, not :3000. `resolveApiUrl()` in `src/lib/env.ts` has been repointed, but
   nothing in this app has ever been run against the .NET API — expect the first session to be
   about response shapes.
2. **The database is no longer Supabase Cloud.** The platform self-hosts its Supabase stack at
   `https://db.myclover.win` (cutover 2026-07-29). `src/lib/env.ts` no longer carries a fallback
   anon key: set `EXPO_PUBLIC_SUPABASE_ANON_KEY` from the self-hosted stack or the app throws at
   startup, by design.
3. **Expo has changed.** Read the versioned docs for the SDK you land on before writing anything —
   see `AGENTS.md` in this folder.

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

- The **ASP.NET Core API** (`backend-dotnet/`) must be running on port **5080** and reachable on
  your LAN. In dev the app auto-detects the Metro host and talks to `http://<that-host>:5080`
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

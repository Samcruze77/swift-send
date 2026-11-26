# Android emulator on Windows (verified setup and first device findings)

Status: the Android app **builds, installs and runs on a real Android emulator (API 34, x86_64) on Windows**. **Customer sign-in, home and delivery tracking, and the complete rider workflow (sign-in, go online with location permission, receive and accept an offer, every status step, camera proof upload, OTP completion, earnings) were exercised on the emulator against the local API** and checked against the server and database (see "Rider workflow" below). Push notifications, payments and the production (release) build have **not** been verified. iOS has not been built.

## What was verified (this machine: Windows 10, 8 GB RAM, Android SDK in `%LOCALAPPDATA%\Android\Sdk`, JDK 21)

| Item | Result |
|---|---|
| Hardware acceleration | `emulator-check accel`: WHPX usable (Hyper-V hypervisor present) |
| Native debug build | `gradlew app:assembleDebug -PreactNativeArchitectures=x86_64` succeeded (about 15 minutes cold); APK 66 MB, package `ng.swiftsend.app`, compileSdk/targetSdk 36 |
| Emulator | AVD `swiftsend_api34` (Pixel 6 profile, AOSP "default" API 34 image, 1.5 GB RAM) boots headless |
| App launch | Metro serves the 1,470-module Android bundle; the login screen renders |
| Customer sign-in | `customer@swiftsend.test` against the local API through `10.0.2.2:3000`; Home shows wallet balance, active deliveries and alerts |
| Delivery tracking screen | status, delivery code, live-tracking card, rider, pickup/drop-off, fare and history render |

## Defects found on the device and fixed

1. **API base URL became `[object Object]`.** A native build serialises `"apiUrl": null` in `app.json` as `{}` in the embedded config, and `src/config.ts` accepted any truthy value. Fixed: only a non-empty string is accepted (`apps/mobile/src/config.ts`). This would have broken every native build, including EAS builds.
2. **"Invalid Date" in the delivery history.** The API sends milestone times already formatted for display (`"16:57 WAT"`, shared with the web app); the mobile `when()` helper assumed ISO. Fixed in `apps/mobile/src/ui.tsx` (unparseable values are shown as given). The API contract is unchanged.
3. **Placeholder boxes as tab icons.** The tabs define no icons, so React Navigation drew its missing-icon box. Fixed by rendering no icon (`tabBarIcon: () => null`) in both tab layouts until an icon set is chosen.

## Windows gotchas (and the workarounds used)

* **260-character path limit in the C++ build.** `ninja` fails (`Stat(...)` error) because object-file paths embed the full source path and this repo's folder name is long. Workaround (local only; `apps/mobile/android` is generated and git-ignored): map a short drive with `subst R: <repo>\apps`, build from `R:\mobile\android`, and set `externalNativeBuild.cmake.buildStagingDirectory file('C:/b')` in the generated `android/app/build.gradle`. Enabling Windows long paths (administrator) or cloning the repo to a short path such as `C:\ss` would also work.
* **Project at a drive root breaks autolinking** (`Couldn't find package.json up from path R:\`): map the drive to the parent folder, not the app folder.
* **`sdkmanager` can stall on large downloads** (0 bytes written for 25 minutes while `curl` ran at 2 MB/s). The image zip was fetched with `curl -C -`, checked against Google's size and SHA-1, and unpacked into `system-images\android-34\default\x86_64`; `avdmanager create avd` then accepted it.
* **8 GB RAM is tight.** Metro needs `NODE_OPTIONS=--max-old-space-size=3072` and `--max-workers 2` (it ran out of memory with the default heap). Run the API with `SERVE_SPA=false` (new: skips the Vite web dev server in development) and keep the emulator at 1.5 GB. The emulator still shows occasional "System UI isn't responding" dialogs under memory pressure; tapping **Wait** is enough.
* `expo start` rewrites `apps/mobile/tsconfig.json` (drops `.expo/types` and `expo-env.d.ts` from `include`); revert it with `git checkout -- apps/mobile/tsconfig.json`.
* `expo prebuild` rewrites the `android`/`ios` scripts in `apps/mobile/package.json`; revert that too if you run it.
* Debug builds allow cleartext HTTP to `10.0.2.2`; **release builds will not**, so a release build needs an https `EXPO_PUBLIC_API_URL`.

## Reproduce

```bash
npm run db:dev                              # embedded PostgreSQL (separate terminal)
SERVE_SPA=false npm run dev                 # API on :3000 without the web dev server
cd apps/mobile
npx expo prebuild --platform android --no-install    # generates android/ (git-ignored)
# build from a short path on Windows (see above), then:
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb reverse tcp:8081 tcp:8081
NODE_OPTIONS=--max-old-space-size=3072 npx expo start --port 8081 --offline --max-workers 2
adb shell monkey -p ng.swiftsend.app -c android.intent.category.LAUNCHER 1
```

## Rider workflow (rider `tunde.adeyemi@swiftsend.test`, dev database)

Driven through the UI with `adb`, each step confirmed on screen and, where noted, against the API and database.

| Scenario | Result |
|---|---|
| Wrong password | PASSED: "Invalid email or password.", no session |
| Correct sign-in routes a rider to the Rider screen (role-aware) | PASSED |
| Go online, location permission **denied** | PASSED: "Location permission is required to go online."; server status stayed OFFLINE |
| Go online, location allowed, then "all the time" (background) | PASSED: UI "You are online", GPS "sharing", foreground service running; server AVAILABLE_ONLINE; rider location row kept updating (database) |
| New delivery offered in real time | PASSED: offer card with pickup, drop-off, weight, rider payout and a countdown |
| Offer left to expire | PASSED: delivery returned to PENDING_ASSIGNMENT with the fare still in escrow; no rider stuck on it |
| Accept | PASSED: "Job accepted", active-job card, pickup contact shown |
| Arrived at pickup, picked up, start trip, arrived at drop-off | PASSED: each step persisted (status pill and API); the receiver's contact appears only after pickup |
| Camera permission **denied** | PASSED: "Camera permission is required." |
| Camera allowed, real capture, upload | PASSED: "Photo uploaded"; database row `PICKUP_PHOTO`, image/jpeg, 27 KB, stored under the delivery's folder, captured by the rider's account |
| **Wrong** delivery code | PASSED: "Invalid delivery verification OTP PIN."; delivery stayed ARRIVED_AT_DESTINATION and the fare stayed HELD_IN_ESCROW |
| Correct delivery code | PASSED: "Delivered"; DELIVERED, escrow RELEASED_TO_RIDER; earnings today and the Earnings screen show 1 trip, 1,955 NGN (matches the offer) |
| App killed and reopened mid-job | PASSED: the active job and status resumed from the server |
| API restarted (all tokens invalid) | PASSED: the app cleared its session and returned to sign-in by itself |
| Rider token against forbidden actions | PASSED: re-accept / re-verify / re-status on the finished delivery 409; create delivery, admin portal, business integrations and wallet top-up 403; no token 401 |

## Environment notes from this session

* **Another project's Metro was already on port 8081** (the emulator showed a different app, "CapiInvest"). SwiftSend's Metro was run on 8082 and the emulator redirected with `adb reverse tcp:8081 tcp:8082`. Check what owns 8081 before assuming it is yours.
* **A second emulator on `adb`** makes plain `adb` commands fail ("more than one device"); always pass `-s emulator-5554`.
* The login rate limit (10 attempts per 15 minutes per address) is in memory and resets when the API restarts; scripts that log in repeatedly will hit it.
* `JWT_SECRET` is empty in the dev `.env`, so every API restart invalidates all sessions (expected in development; the app handles it).
* Android 11+ shows the foreground-location prompt in-app and the "all the time" choice on a Settings page; the app sends the rider there each time tracking starts while the permission is still "while using".
* The emulator is slow on 8 GB: allow 10-30 seconds for each screen, and expect occasional "System UI isn't responding" dialogs.
* The AOSP "default" image used here includes Camera and Gallery apps, so the camera path can be tested; it has no Google Play services.

## Native modules and the short-path build

`react-native-webview` (the customer live map) is a native module, so adding it needs a rebuilt APK; a Metro reload is not enough. Its codegen step fails when Gradle runs from the `subst R:` drive ("this and base files have different roots", because autolinking resolves the module to its real `C:` path). Build from the real path instead; the long-path problem the `R:` drive solved is already handled by `buildStagingDirectory file('C:/b')` in the generated `android/app/build.gradle`.

## Customer flows (customer accounts, dev database, 2026-11-26)

Verified on the emulator: live map tracking for the sender, Receive booking, phone verification and the Incoming list/detail for a new unverified customer, and Track a code. Rider movement was simulated by posting GPS pings to `/api/rider/location` from a local script. See `docs/PHASE3.md` ("Customer app: send / receive packages, live map tracking") for the defects found and fixed.

* `adb shell input text` types a literal backslash if `!` is escaped; quote the text instead (`'SwiftSend2026!'`).
* Android Back on a screen with no keyboard open goes back a screen (or closes the app at the root), so use it to dismiss the keyboard only while one is showing.
* Scripted logins share the API's per-address login limit with the emulator (both arrive from 127.0.0.1 through `adb reverse`); restarting the dev API clears it.

## Not yet verified

Push notifications (no push device was registered: this image has no Google Play services and no FCM credentials or EAS project id are configured; needs a Google APIs image or a physical device), wallet top-up and checkout, the release build and signing (a release build also needs an https `EXPO_PUBLIC_API_URL`, because only debug builds allow cleartext HTTP), reject-offer and history/profile screens beyond Earnings, tablet and other screen sizes, and any iOS build (needs macOS or a cloud build service such as EAS Build).

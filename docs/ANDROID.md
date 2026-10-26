# Android emulator on Windows (verified setup and first device findings)

Status: the Android app **builds, installs and runs on a real Android emulator (API 34, x86_64) on Windows**, and **customer sign-in, the home screen and the delivery tracking screen were exercised against the local API**. Rider flows, background GPS, camera, push, payments and the production (release) build have **not** been exercised on a device. iOS has not been built.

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

## Not yet verified

Rider sign-in and workflow (offers, accept, pickup/drop-off, OTP), background GPS foreground service, camera proof capture, push notifications (needs FCM credentials and a physical device or a Google APIs image), wallet top-up and checkout, the release build and signing, tablet/other screen sizes, and any iOS build (needs macOS or a cloud build service such as EAS Build).

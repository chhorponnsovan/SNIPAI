# SnipAI for Android

The Android version of SnipAI, built with Flutter. Take a normal screenshot, tap **Share → SnipAI**, and ask Gemini about it. The answer streams into a bottom sheet while boxes, arrows, circles, highlights, labels and numbered steps animate onto the image.

- **Ways in:** share any image to SnipAI, or open the app and pick one from the gallery.
- **Ask:** type a question or tap a quick chip: *Explain*, *What's wrong here?*, *Translate*, *Solve*. Follow-up questions keep the same image and the conversation so far.
- **Linked drawings:** an `[[id]]` in the answer turns into a chip. Tap the chip to highlight its drawing, or tap a drawing to highlight its chip. Each answer keeps its own drawings, and tapping an earlier question shows that answer's drawings again.
- **Zoom:** pinch to zoom and pan. Drawings stay aligned, and their strokes and labels keep a constant on-screen size.
- **Export:** *Share* sends the image with its drawings, and *Save with drawings* writes it to `Pictures/SnipAI`. Both are rendered at the screenshot's full resolution.

The app follows the shared protocol in [`../docs/ai-protocol.md`](../docs/ai-protocol.md), the same one the desktop app uses (request shape, NDJSON reply, 0–1000 `[y, x]` coordinates, colors, `[[id]]` links, and the exact system prompt). A unit test checks that the system prompt in [`lib/protocol/system_prompt.dart`](lib/protocol/system_prompt.dart) matches the spec word for word.

## Getting a Gemini API key

1. Go to <https://aistudio.google.com/apikey> and sign in with a Google account.
2. Click **Create API key** and copy it.
3. In SnipAI, open **Settings** (gear icon), paste the key, then tap **Test key** and **Save**.

The key is stored with `flutter_secure_storage` (Android Keystore-backed encrypted storage). It is sent only to `generativelanguage.googleapis.com`, in the `x-goog-api-key` header. It is never bundled in the app or committed to the repo.

**Model:** the default is `gemini-3.6-flash` (stable and quick). Settings also offers 3.8 Flash (newest, but often overloaded), 3.5 Flash-Lite (fastest), 3.1 Flash-Lite and `gemini-flash-latest`, and you can type any other model id. **Test key** checks both the key and the model name.

**Busy models:** if the chosen model fails with 404, 429, 500 or 503 (or says it is overloaded) *before* any answer text arrives, SnipAI retries with `gemini-3.1-flash-lite`, then `gemini-3.8-flash`, then `gemini-flash-latest` (skipping the chosen one). The answer then says which model answered. Once text has started streaming, it never switches models. This matches the desktop app.

## Installing the APK on a phone

1. Get an APK:
   - **From GitHub:** open the repo's **Actions** tab, pick the latest **Android** run, and download the `snipai-release-apk` artifact (a zip containing `app-release.apk`).
   - **Locally:** see [Build locally](#build-locally). The output is `build/app/outputs/flutter-apk/app-debug.apk`.
2. Copy the APK to the phone (USB, Drive, email to yourself…) and open it. Android will ask you to allow installs from that app (*Settings → Apps → Special app access → Install unknown apps*). Allow it once.
   - **Or with USB debugging on:** `adb install -r build/app/outputs/flutter-apk/app-debug.apk`
3. If Android refuses with *"App not installed"* or *"package conflicts"*, uninstall the old SnipAI first. Builds signed with different debug keys can't replace each other (see [Release signing](#release-signing)).

## Build locally

You need Flutter (stable), JDK 17, and the Android SDK (platform-tools, `platforms;android-37.0` (compileSdk 37 is required by `receive_sharing_intent`), `build-tools;36.1.0`). The NDK is fetched automatically on the first build if it's missing.

### Windows setup (what this repo was built with)

On the dev PC, the tools live in `D:\dev`:

| Tool | Location | How it was installed |
| --- | --- | --- |
| Flutter 3.50.2 stable | `D:\dev\flutter` | `git clone --depth 1 -b stable https://github.com/flutter/flutter.git` |
| JDK 17 (Temurin) | `D:\dev\jdk-17` | zip from adoptium.net. `winget install EclipseAdoptium.Temurin.17.JDK` also works. |
| Android SDK | `D:\dev\android-sdk` | [command-line tools](https://developer.android.com/studio#command-line-tools-only) unzipped to `cmdline-tools\latest` |

Install the SDK packages and tell Flutter where everything is:

```powershell
D:\dev\android-sdk\cmdline-tools\latest\bin\android.exe sdk --sdk=D:\dev\android-sdk install platform-tools platforms/android-37.0 build-tools/36.1.0 ndk/28.2.13676358
D:\dev\flutter\bin\flutter.bat config --android-sdk D:\dev\android-sdk --jdk-dir D:\dev\jdk-17
D:\dev\flutter\bin\flutter.bat doctor
```

(Older command-line tools use `sdkmanager "platform-tools" "platforms;android-37.0" ...` and `flutter doctor --android-licenses` instead.)

To run `flutter` from any shell, add `D:\dev\flutter\bin` to your user `PATH`. Optionally set `ANDROID_HOME=D:\dev\android-sdk` too.

### Build and test

From `android_app/`:

```powershell
flutter pub get
flutter analyze
flutter test
flutter build apk --debug      # → build\app\outputs\flutter-apk\app-debug.apk
flutter build apk --release    # signed with the debug key for now
```

With a phone connected over USB (with USB debugging on), `flutter run` installs the app and starts it with hot reload.

**First build:** the first build downloads Gradle and dependencies and can take 10+ minutes. Later builds take about a minute.

## CI

[`.github/workflows/android.yml`](../.github/workflows/android.yml) runs on pushes and pull requests that touch `android_app/**`, the protocol spec, or the workflow itself. It runs analyze and the tests, builds a release APK, and uploads it as the `snipai-release-apk` artifact (kept for 30 days).

## Release signing

Release builds are currently signed with the **debug keystore** (`signingConfig = signingConfigs.getByName("debug")` in `android/app/build.gradle.kts`). That's fine for personal sideloading, but:

- Every CI runner creates a fresh debug key. Installing an APK from a different run therefore needs an uninstall first, which also wipes the saved API key.
- Debug-signed APKs can't be uploaded to Google Play.

To sign properly:

1. Create an upload key once (and keep it safe, outside the repo):
   `keytool -genkey -v -keystore snipai-upload.jks -keyalg RSA -keysize 2048 -validity 10000 -alias upload`
2. Add GitHub secrets: `ANDROID_KEYSTORE_BASE64` (`base64` of the `.jks`), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`.
3. In the workflow, decode the keystore to a file and write `android/key.properties`. In `build.gradle.kts`, add a `release` signing config that reads `key.properties` (falling back to debug when it's absent) and use it for `buildTypes.release`. See Flutter's [Android deployment guide](https://docs.flutter.dev/deployment/android#sign-the-app).

## Code map

| Path | What it does |
| --- | --- |
| `lib/protocol/` | Protocol types, the incremental NDJSON parser (partial lines, code fences, bad lines, raw-text fallback) and the system prompt |
| `lib/gemini/` | REST client for `streamGenerateContent?alt=sse` (`http` package), plus the SSE decoder |
| `lib/geometry/coord_mapper.dart` | 0–1000 `[y, x]` → pixels, contain-fit, and hit testing for taps |
| `lib/session/snip_session.dart` | One image plus its conversation: turns, drawings, selection, cancel |
| `lib/ui/annotation_painter.dart` | `CustomPainter` that draws the image and animates each drawing in |
| `lib/ui/answer_text.dart` | Answer rendering: a Markdown subset plus `[[id]]` chips |
| `lib/ui/export.dart` | Full-resolution render, share and save to the gallery |
| `lib/screens/` | Home, Snip (main) and Settings screens |
| `test/` | Parser, SSE/client and coordinate-mapping tests |

## Troubleshooting

- **`Could not close incremental caches ...` (Windows):** this happens when the pub cache (C:) and the project (here D:) are on different drives. `android/gradle.properties` sets `kotlin.incremental=false` to avoid it.
- **`requires ... compile against version 37`:** `compileSdk` is pinned to 37 in `android/app/build.gradle.kts`. Install `platforms/android-37.0`.
- **Gradle download stalls on the first build:** download `gradle-<version>-all.zip` from services.gradle.org yourself (check its `.sha256`) and put it in `%USERPROFILE%\.gradle\wrapper\dists\gradle-<version>-all\<hash>\`.

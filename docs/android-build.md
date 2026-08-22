# Android build

Agentboard includes a native Kotlin Android client in `apps/mobile`. It opens the hosted Agentboard UI in a same-origin WebView, stores the selected server address on the device, supports English and Simplified Chinese, and converts agent-completion events into Android system notifications.

The app accepts both `http://` and `https://` server addresses. HTTP is intended for trusted LAN or Tailscale deployments; public deployments should use HTTPS.

## Build locally

Install JDK 17 and Android SDK Platform 35, then run:

```bash
cd apps/mobile
./gradlew testDebugUnitTest lintDebug assembleDebug
```

The installable test APK is written to `app/build/outputs/apk/debug/app-debug.apk`. Install it with Android Studio or:

```bash
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Set `AGENTBOARD_DEFAULT_URL` while building to prefill the first-launch server field. Users can still change and persist the server address in the app.

## Signed release APK

Provide a private Android keystore through environment variables and build the release variant:

```bash
cd apps/mobile
ANDROID_KEYSTORE_PATH=/secure/path/agentboard.jks \
ANDROID_KEYSTORE_PASSWORD='<store-password>' \
ANDROID_KEY_ALIAS='<key-alias>' \
ANDROID_KEY_PASSWORD='<key-password>' \
./gradlew assembleRelease
```

The signed APK is written to `app/build/outputs/apk/release/app-release.apk`. Keep the same keystore for every release so installed copies can be upgraded. Do not commit the keystore or its passwords.

## GitHub Actions

`.github/workflows/mobile.yml` runs the native Gradle tests, lint, and APK build for relevant pull requests and every push to `main` or `master`. The resulting APK is available from the workflow run's **Artifacts** section for 14 days.

Without signing secrets, the workflow uploads `agentboard-android-debug`. To produce an updateable release APK, configure these GitHub Actions secrets:

- `ANDROID_KEYSTORE_BASE64`: the keystore file encoded with Base64;
- `ANDROID_KEYSTORE_PASSWORD`;
- `ANDROID_KEY_ALIAS`;
- `ANDROID_KEY_PASSWORD`.

The optional repository variable `AGENTBOARD_DEFAULT_URL` prefills the server address. Expo and EAS credentials are not required.

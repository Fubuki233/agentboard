# Android build

Agentboard includes a native Kotlin Android client in `apps/mobile`. It opens the hosted Agentboard UI in a same-origin WebView, supports English and Simplified Chinese, and converts agent-completion events into Android system notifications.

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

Set `AGENTBOARD_DEFAULT_URLS` while building to embed up to two comma-separated server addresses:

```bash
AGENTBOARD_DEFAULT_URLS='http://192.168.1.20:4040,https://agentboard.example.com' \
./gradlew assembleDebug
```

Gradle also accepts the server-side `AGENTBOARD_SERVER_URLS` variable. If neither variable is exported, the build reads only these address keys from the repository `.env` and then `~/.config/agentboard/agentboard.env`. Set `AGENTBOARD_ENV_FILE` to use a different env file. Explicit process environment values always take precedence, and the resolved addresses are written into `BuildConfig.DEFAULT_SERVER_URLS` in the APK.

On startup, the app shows only a progress indicator while it probes both built-in addresses through `/api/health` in parallel and opens the fastest reachable server. The same fixed Address 1 / Address 2 choices and their measured latency appear in the web Settings screen on mobile and desktop. Addresses cannot be edited in the UI; Login probes again and securely posts the sign-in to the fastest server before redirecting there. Set the same pair through `AGENTBOARD_SERVER_URLS` on each backend so desktop clients can discover them and cross-address login origins can be verified. The singular `AGENTBOARD_DEFAULT_URL` remains supported for existing mobile builds.

The optional **Save password and sign in automatically** control stores Android credentials as AES-GCM ciphertext whose key remains in Android Keystore. Signing out clears the saved credential. Desktop browsers use their native credential manager when supported; the password is never written to web storage.

The responsive file manager uses a compact list on phones. Upload controls open Android's system file picker and pass the selected content to the hosted app. Downloads from either configured backend are handed to Android's system Download Manager and saved in the public **Downloads** folder. Android 8 and 9 request the legacy storage permission when the first download starts; newer Android versions do not require it.

## Background completion notifications

When **Settings → Notifications → Completion Notification** is enabled, the native app starts a foreground notification service. It consumes the authenticated server completion feed independently of the WebView, so notifications continue after the app is minimized or the screen is locked. Android shows a low-priority, ongoing **Agentboard notifications active** status while this listener is running; completed work uses the separate high-priority completion channel.

The session cookie and completion cursor are stored as AES-GCM ciphertext backed by Android Keystore. Server events are scoped to the selected Unix user, and stable event IDs prevent a reconnect from displaying the same completion twice. Turning off **Completion Notification** stops the service and clears its saved connection state. Force-stopping Agentboard in Android system settings also stops background delivery until the app is opened again.

Android 13 and newer require notification permission. The app requests it on launch; if it is denied, enable notifications for Agentboard in Android system settings before expecting background delivery. No Firebase or third-party push service is required.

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

The optional repository variables `AGENTBOARD_DEFAULT_URLS` or `AGENTBOARD_SERVER_URLS` embed up to two candidates for automatic selection. `AGENTBOARD_DEFAULT_URL` remains available as a single-address fallback. Expo and EAS credentials are not required.

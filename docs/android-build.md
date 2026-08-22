# Android build

Agentboard's Android client uses Expo SDK 57 and opens the hosted Agentboard UI. It provides server selection, secure device preferences, restricted WebView navigation, and system notifications.

## Local validation

Requires Bun 1.3.14+ and Node 22.13+.

```bash
cd apps/mobile
bun install --frozen-lockfile
bun run typecheck
bun run check
bun run export:android
```

Start Metro with `bun run start`, or use `bun run android` with an Android emulator/development build. Enter an Agentboard `http://` or `https://` URL reachable from the device. HTTP is allowed for LAN/Tailscale deployments; public deployments should use HTTPS.

## EAS builds

Link the app to an Expo project once, then expose its project ID as `EXPO_PUBLIC_EAS_PROJECT_ID`:

```bash
cd apps/mobile
EXPO_PUBLIC_EAS_PROJECT_ID=<uuid> bun run build:apk
EXPO_PUBLIC_EAS_PROJECT_ID=<uuid> bun run build:aab
```

- `preview`: internal distribution, produces a side-loadable APK.
- `production`: auto-incremented release build, produces an AAB.
- `EXPO_PUBLIC_AGENTBOARD_URL` is optional; when absent, users enter a server on first launch.

Do not commit Android keystores, Expo tokens, or service credentials. EAS should manage signing credentials.

## GitHub Actions

`.github/workflows/mobile.yml` validates every relevant pull request and default-branch push without secrets. Manual and tag builds require:

- repository secret `EXPO_TOKEN`;
- repository variable `EXPO_EAS_PROJECT_ID`;
- optional repository variable `EXPO_PUBLIC_AGENTBOARD_URL`.

A manual `preview` run uploads an APK workflow artifact; `production` uploads an AAB. Tag builds default to `production`.

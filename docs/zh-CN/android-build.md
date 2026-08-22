# Android 构建

Agentboard Android 客户端使用 Expo SDK 57，并打开服务器提供的 Agentboard 界面。应用支持服务器选择、安全保存设备偏好、限制 WebView 导航来源和工作完成系统通知；登录、Unix 用户选择和终端界面与网页一致。

## 本地验证

需要 Bun 1.3.14+ 和 Node 22.13+。

```bash
cd apps/mobile
bun install --frozen-lockfile
bun run typecheck
bun run check
bun run export:android
```

使用 `bun run start` 启动 Metro，或在 Android 模拟器/开发构建中运行 `bun run android`。首次启动输入手机可以访问的 Agentboard `http://` 或 `https://` 地址。局域网/Tailscale 可使用 HTTP，公网部署应使用 HTTPS。

## EAS APK/AAB

先将应用关联到 Expo 项目，再提供项目 ID：

```bash
cd apps/mobile
EXPO_PUBLIC_EAS_PROJECT_ID=<uuid> bun run build:apk
EXPO_PUBLIC_EAS_PROJECT_ID=<uuid> bun run build:aab
```

- `preview`：内部发布，生成可侧载 APK；
- `production`：自动递增构建号，生成 AAB；
- `EXPO_PUBLIC_AGENTBOARD_URL` 可选，不设置时由用户首次启动输入服务器。

Android keystore、Expo token 和服务凭据不得提交到仓库，签名凭据交给 EAS 管理。

## GitHub Actions

`.github/workflows/mobile.yml` 在 PR 和默认分支 push 中执行无凭据验证。手动/tag 云构建需要：

- GitHub secret：`EXPO_TOKEN`；
- GitHub repository variable：`EXPO_EAS_PROJECT_ID`；
- 可选 variable：`EXPO_PUBLIC_AGENTBOARD_URL`。

手动选择 `preview` 会上传 APK workflow artifact，`production` 会上传 AAB；tag 默认使用 `production`。

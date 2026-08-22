# Agentboard

Agentboard 是面向 Claude、Codex、Pi 等 AI Agent TUI 的 tmux 网页控制台。完整功能与环境变量说明以 [English README](README.md) 为准；本文介绍多用户、中文界面、Android 与通知功能的使用方法。

## 网页界面语言

登录页右上角和 Settings 顶部都可以选择 `English` 或 `简体中文`。语言保存在当前浏览器的 `agentboard-language` 本地偏好中：

- 刷新、重新登录后保持不变；
- 不跟随共享网页账号；
- 不跟随所选 Unix 用户；
- 找不到翻译键时回退英文。

## 共享登录与 Unix 用户隔离

通过 `AGENTBOARD_SYSTEM_USERS=zyh,sr,mzt` 配置允许选择的普通 Unix 用户，`root` 始终被拒绝。多人可以使用同一个 Agentboard 网页账号，但每个浏览器独立保存所选服务器用户。会话、tmux server、目录浏览、默认路径和最近路径均按 Unix 用户隔离。

## 工作完成通知

Agent 从 `working` 变为 `waiting` 时可发送系统通知：标题使用 Codex/Agent 会话标题，正文使用服务器从最新 tmux pane 输出生成的清理后摘要。可在 Settings → Notifications 中开关。

- 普通浏览器使用 Web Notification；首次启用需要浏览器授权。
- 原生 Android 客户端把网页事件转换为系统通知。
详见 [通知说明](docs/zh-CN/notifications.md)。

## Android APK

Android 客户端位于 `apps/mobile`，使用原生 Kotlin 和系统 WebView，直接复用服务器提供的现有网页、登录、终端和语言资源。

```bash
cd apps/mobile
./gradlew testDebugUnitTest lintDebug assembleDebug
```

GitHub Actions 会在 `main`/`master` 推送时直接构建并上传 APK；配置 Android 签名 secrets 后生成可持续升级的正式 APK。具体的本地构建、产物位置和签名配置见 [Android 构建说明](docs/zh-CN/android-build.md)。

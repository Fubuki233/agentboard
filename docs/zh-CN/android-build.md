# Android 构建

Agentboard 在 `apps/mobile` 提供原生 Kotlin Android 客户端。应用通过同源 WebView 打开服务器界面，支持英文和简体中文，并将 Agent 工作完成事件转换为 Android 系统通知。

应用支持 `http://` 和 `https://` 服务器地址。HTTP 适合受信任的局域网或 Tailscale 环境；公网部署应使用 HTTPS。

## 本地构建

安装 JDK 17 和 Android SDK Platform 35，然后执行：

```bash
cd apps/mobile
./gradlew testDebugUnitTest lintDebug assembleDebug
```

可安装的测试 APK 位于 `app/build/outputs/apk/debug/app-debug.apk`，可通过 Android Studio 或以下命令安装：

```bash
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

构建时通过 `AGENTBOARD_DEFAULT_URLS` 内置最多两个以逗号分隔的服务器地址：

```bash
AGENTBOARD_DEFAULT_URLS='http://192.168.1.20:4040,https://agentboard.example.com' \
./gradlew assembleDebug
```

Gradle 同时支持服务端使用的 `AGENTBOARD_SERVER_URLS`。若进程环境中没有这两个变量，构建会依次从仓库 `.env` 和 `~/.config/agentboard/agentboard.env` 中仅读取地址字段；可通过 `AGENTBOARD_ENV_FILE` 指定其他 env 文件。显式进程环境始终优先，最终地址会写入 APK 的 `BuildConfig.DEFAULT_SERVER_URLS`。

应用启动时只显示进度指示器，同时通过 `/api/health` 并行测试两个内置地址，再自动打开延迟最低的可用服务器。手机和电脑端的网页设置页都会以固定的“地址 1 / 地址 2”展示测速延迟，界面不允许编辑地址；点击登录时会再次测速，并把登录安全地提交到最快地址后跳转。请在每个后端使用 `AGENTBOARD_SERVER_URLS` 配置相同的两个地址，供桌面浏览器发现地址并校验跨地址登录来源。原有的单地址变量 `AGENTBOARD_DEFAULT_URL` 继续兼容移动端构建。

可选的“保存密码并自动登录”开关会把 Android 登录信息保存为 AES-GCM 密文，加密密钥始终保留在 Android Keystore 中；退出登录会清除已保存的登录信息。电脑端在浏览器支持时使用其原生凭据管理器，密码不会写入 Web Storage。

响应式文件管理器会在手机上使用紧凑列表。上传控件会打开 Android 系统文件选择器，并把所选内容交给网页应用。从任一内置后端下载文件时，应用会交给 Android 系统下载管理器并保存到公共“下载”目录。Android 8 和 9 会在首次下载时请求旧版存储权限，新版本无需该权限。

## 后台工作完成通知

启用**设置 → 通知 → 工作完成通知**后，原生应用会启动前台通知服务。该服务脱离 WebView，独立接收经过身份验证的服务端完成事件，因此应用最小化或锁屏后仍能收到通知。监听期间，Android 会显示一条低优先级的常驻状态“Agentboard 后台通知已启用”；真正的工作完成消息使用另一个高优先级通知通道。

会话 Cookie 和完成事件游标会以 Android Keystore 支持的 AES-GCM 密文保存。服务端事件按当前选择的 Unix 用户隔离，稳定的事件 ID 会避免重连后重复显示同一次完成通知。关闭**工作完成通知**会停止服务并清除已保存的连接状态。在 Android 系统设置中强行停止 Agentboard 后，后台接收也会停止，直到再次打开应用。

Android 13 及以上版本必须授予通知权限。应用会在启动时申请；如果曾拒绝，需要先在 Android 系统设置中重新允许 Agentboard 通知。整个链路不依赖 Firebase 或第三方推送服务。

## 签名的正式 APK

通过环境变量提供 Android 私有 keystore，然后构建 release：

```bash
cd apps/mobile
ANDROID_KEYSTORE_PATH=/secure/path/agentboard.jks \
ANDROID_KEYSTORE_PASSWORD='<store-password>' \
ANDROID_KEY_ALIAS='<key-alias>' \
ANDROID_KEY_PASSWORD='<key-password>' \
./gradlew assembleRelease
```

签名 APK 位于 `app/build/outputs/apk/release/app-release.apk`。后续版本必须继续使用同一个 keystore，已安装应用才能直接升级。不要提交 keystore 或密码。

## GitHub Actions

`.github/workflows/mobile.yml` 会在相关 Pull Request 以及每次推送到 `main` 或 `master` 时直接执行原生 Gradle 测试、lint 和 APK 构建。APK 会保留在工作流运行页面的 **Artifacts** 中 14 天。

未配置签名时，工作流上传 `agentboard-android-debug`。要生成可持续升级的正式 APK，请配置以下 GitHub Actions secrets：

- `ANDROID_KEYSTORE_BASE64`：Base64 编码后的 keystore 文件；
- `ANDROID_KEYSTORE_PASSWORD`；
- `ANDROID_KEY_ALIAS`；
- `ANDROID_KEY_PASSWORD`。

可选 repository variable `AGENTBOARD_DEFAULT_URLS` 或 `AGENTBOARD_SERVER_URLS` 用于内置最多两个自动测速候选地址，`AGENTBOARD_DEFAULT_URL` 可继续作为单地址回退。整个构建不需要 Expo 或 EAS 凭据。

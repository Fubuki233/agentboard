# Agentboard

[English](README.md) · **简体中文** · [日本語](README.ja.md)

Agentboard 是面向 Claude Code、Codex、Pi 等 Agent TUI 的 `tmux` 网页工作台。它运行在你的电脑或服务器上，可通过桌面浏览器、手机、PWA 或原生 Android 应用统一管理 Agent。

<p align="center">
  <img src="assets/agentboard-workspace.png" alt="使用结构化流式输出的 Codex App Server 工作台" width="100%" />
</p>

## 核心功能

- **实时 Agent 工作台**：发现本机及 SSH 主机上的 tmux 窗口，直接操作终端，并显示工作中、等待输入和请求授权等状态。
- **原生 Codex App Server 模式**：新会话默认使用结构化对话，逐增量实时流式显示，保留接近原生 TUI 的语义色彩、Markdown/代码高亮，以及可折叠的推理、命令、工具和文件变更；仍可切回 Legacy TUI。
- **有意义的会话标题**：App Server 线程标题一旦更新就立即同步；旧式会话继续复用 Codex CLI 自动标题或 `/rename` 名称。
- **可靠的实时同步**：重连前先验证现有连接，手机或标签页挂起漏掉版本时自动修复；活跃轮次中发送的消息会立即显示并标记“队列中”，服务端接收或回答后自动对账清除。
- **共享网页登录、隔离 Unix 用户**：多人可共用一个 Agentboard 网页账号，每个浏览器独立选择非 root 服务器用户；Home、tmux、会话、目录选择和新建路径均按 Unix 用户隔离。
- **持久化置顶与隐藏**：可把运行中的会话置顶，或放进可折叠的隐藏栏；刷新及重新登录后仍保留，并按所选 Unix 用户分别存储。
- **工作完成通知**：优先从 WSL 发送 Windows 原生任务栏通知，并支持浏览器/PWA 降级；Android 使用前台监听服务，WebView 进入后台后仍能接收通知。浏览器权限只由设置页中的明确操作申请，避免无提示地被自动拦截。
- **桌面与移动端控制**：支持快捷键、触屏终端按键、图片粘贴、Android 文件上传、tmux 鼠标模式、滚轮/触摸板转发，以及不再重复显示顶部会话栏的移动端抽屉。
- **会话文件管理**：从终端三点菜单直接上传、下载、浏览、重命名或删除文件，无需离开当前会话。
- **英文与简体中文界面**：可在登录页或设置页切换，语言选择仅保存在当前浏览器。
- **休眠与历史会话**：关闭 tmux 窗口后保留会话记录，需要时一键唤醒。

## 新界面截图

| 精简登录页与自动后端选择 | App Server 与浏览器本地设置 |
| --- | --- |
| <img src="assets/agentboard-login.png" alt="精简的登录页、语言和服务器用户选择" /> | <img src="assets/agentboard-settings.png" alt="Codex App Server 模式和服务器用户设置" /> |

| 显式通知授权与降级结果 | 移动端 App Server 对话与上传 |
| --- | --- |
| <img src="assets/agentboard-notifications.png" alt="浏览器通知授权和 Windows 降级状态" /> | <img src="assets/agentboard-mobile.png" alt="移动端 App Server 对话和文件上传" width="300" /> |

## 安装

需要安装 `tmux`。远程访问建议使用 [Tailscale](https://tailscale.com/download) 或其他可信网络。

```bash
# Homebrew
brew tap gbasin/tap
brew install agentboard
agentboard

# npm
npm install -g @gbasin/agentboard
agentboard

# 临时运行
npx @gbasin/agentboard
```

打开 `http://localhost:4040`。长期运行可参考 [systemd](systemd/README.md) 或 [launchd](launchd/README.md)。

### 从源码运行

需要 Bun 1.3.14 或更高版本。

```bash
bun install
bun run dev
```

生产模式：`bun run build && bun run start`。

## 安全远程访问

Agentboard 提供真实 Shell，因此非本机访问必须配置密码认证和明确的 Host 白名单。

```bash
read -rsp "Agentboard password: " AGENTBOARD_PASSWORD; echo
printf '%s' "$AGENTBOARD_PASSWORD" | bun run auth:hash
unset AGENTBOARD_PASSWORD
```

只保存输出的 Argon2id 哈希，不要保存明文密码：

```dotenv
AGENTBOARD_AUTH_USERNAME=agentboard
AGENTBOARD_AUTH_PASSWORD_HASH='$argon2id$...'
AGENTBOARD_ALLOWED_HOSTS=console.example.com,100.64.0.4
```

推荐通过 Tailscale 直接访问。若部署到公网，请使用 HTTPS、强独立密码并限制入站流量。

## 共享登录与 Unix 用户隔离

配置允许使用的普通 Unix 用户；`root` 始终被拒绝。

```dotenv
AGENTBOARD_SYSTEM_USERS=alice,bob
AGENTBOARD_SYSTEM_USER_SSH_HOST=127.0.0.1
AGENTBOARD_SYSTEM_USER_SSH_PORT=22
```

运行 Agentboard 的服务账号需要能够免密 SSH 到这些本机用户。随后登录页和设置页会显示服务器用户选择器。每个浏览器独立保存选择；切换后会重新载入对应用户的 tmux 工作区，并把目录选择器切换到该用户的 Home。

## 文件管理

打开一个运行中的会话，在终端标题栏点击三点菜单，再选择“文件管理”。管理器会以弹窗覆盖在终端上，并从该会话的项目目录开始浏览。支持拖放上传（单文件最大 200 MB）、下载、新建文件夹、重命名和删除；文件访问跟随当前选择的 Unix 用户，且不能离开会话目录。

## Codex App Server 模式

新建本机 Codex 会话默认使用 **App Server**。它会把终端画布替换成上图所示的结构化工作台：对话时间线、逐增量连续显示的 Assistant 回复、Markdown/代码/diff 高亮、可折叠执行过程，以及带附件功能的紧凑输入区。Legacy TUI 则保留原生 Codex 终端，供依赖纯终端行为的扩展和流程使用。

| App Server | Legacy TUI |
| --- | --- |
| 桌面/手机结构化对话；每个文本增量到达后立即显示 | 通过 xterm 显示原生 Codex 终端 |
| 推理、计划、命令、工具和文件变更分别折叠 | 输出与操作沿用原生 TUI |
| 活跃轮次中的后续消息立即标记“队列中”，对账后只保留一条 | 使用终端原生输入行为 |

切换方式：打开**设置 → Codex 会话模式**并保存，再使用 **Codex** 预设**新建会话**。设置只影响之后新建的本机 Codex 会话。完整的桌面/手机界面导览、文件上传、标题、流式输出、队列状态和断线恢复说明见 [App Server 与新界面指南](docs/zh-CN/codex-app-server.md)。

## Android APK

`apps/mobile` 中的原生 Kotlin 客户端通过 WebView 复用现有 Agentboard 界面；它的前台通知服务会独立接收经过身份验证的完成事件，因此 WebView 进入后台或锁屏后仍能通知。地址 1 和地址 2 在构建时固定：启动时只显示进度指示器并自动探测，登录自动使用延迟最低的可用地址，设置页仍可查看测速结果；原生顶部地址栏和自由输入框已移除。可选登录信息与后台监听会话状态均使用 Android Keystore 加密保存；上传调用 Android 文件选择器，下载交由系统下载管理器写入“下载”目录。

```bash
cd apps/mobile
AGENTBOARD_DEFAULT_URLS='http://lan-host:4040,https://agentboard.example.com' \
./gradlew testDebugUnitTest lintDebug assembleDebug
```

调试 APK 位于 `app/build/outputs/apk/debug/app-debug.apk`。推送到 `main` 或 `master` 后，GitHub Actions 也会自动构建 APK；配置签名 secrets 后可生成可持续升级的正式 APK。详见 [Android 构建说明](docs/zh-CN/android-build.md)。

## 常用配置

| 变量 | 用途 |
| --- | --- |
| `PORT`、`HOSTNAME` | HTTP 端口和监听地址；默认 `4040` 和本机 |
| `TMUX_SESSION` | Agentboard 管理的 tmux 会话名；默认 `agentboard` |
| `AGENTBOARD_SYSTEM_USERS` | 允许选择的非 root Unix 用户列表 |
| `AGENTBOARD_SERVER_URLS` | 网页设置中展示并测速的最多两个固定后端地址 |
| `DISCOVER_PREFIXES` | 按前缀限制发现的外部 tmux 会话 |
| `ALLOW_KILL_EXTERNAL_PREFIXES` | 允许在网页中结束匹配前缀的本机外部会话 |
| `AGENTBOARD_PREFER_WINDOW_NAME=true` | 外部会话优先使用明确的 tmux 窗口名 |
| `AGENTBOARD_REMOTE_HOSTS` | 需要监控的 SSH 主机列表 |
| `AGENTBOARD_AUTH_*` | 网页登录、会话、Cookie、Host 与 Origin 安全配置 |

完整配置模板见 [.env.example](.env.example)，高级终端与远程主机选项可参考源码注释。

## 快捷键

| 操作 | macOS | Windows/Linux |
| --- | --- | --- |
| 上一个 / 下一个会话 | `Ctrl+Option+[` / `]` | `Ctrl+Shift+[` / `]` |
| 跳转到会话 1–9 | `Ctrl+Option+1..9` | `Ctrl+Shift+1..9` |
| 新建会话 | `Ctrl+Option+N` | `Ctrl+Shift+N` |
| 结束会话 | `Ctrl+Option+X` | `Ctrl+Shift+X` |

## 使用指南

- [工作完成通知](docs/zh-CN/notifications.md)
- [Codex App Server 模式](docs/zh-CN/codex-app-server.md)
- [Android 构建与签名](docs/zh-CN/android-build.md)
- [PWA 安装](docs/pwa-install.md)
- [Linux systemd 服务](systemd/README.md) · [macOS launchd 服务](launchd/README.md)

Agentboard 使用 [MIT License](LICENSE)。

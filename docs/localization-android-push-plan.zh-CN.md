# Agentboard 本地化、Android APK 与消息推送实施方案

状态：提案（尚未实现）
更新时间：2026-08-22

## 1. 结论

建议分三个两周迭代完成，按以下顺序实施：

1. 先建立文档与应用本地化基础，同时把服务端可见错误从英文字符串升级为“错误码 + 参数 + 英文回退”。
2. 再使用 Expo SDK 57 建立轻量 Android 壳，通过 WebView 直接复用现有 React/Vite/xterm.js 页面；GitHub Actions 调用 EAS Build 快速生成 APK/AAB。
3. 最后建立统一通知事件引擎：Web/PWA 使用标准 Web Push，Android APK 使用 `expo-notifications` + Expo Push Service，并保留直连 FCM 与 webhook 适配器用于后续扩展。

首版范围建议为：

- 语言：English、简体中文（`en`、`zh-CN`）。
- Android：API 24+，同时产出可侧载的签名 APK 和用于应用商店的 AAB。
- 默认通知：需要授权、任务完成（`working -> waiting`）。
- 可选通知：会话结束、主机离线；默认关闭。
- 隐私默认：通知不包含最后一条用户消息或终端内容。

## 2. 当前基础

当前项目已经具备可复用的基础：

- React 18 + Vite 8 客户端，已有移动端布局。
- `vite-plugin-pwa`、Web App Manifest、自动更新 service worker。
- 服务端能够推断 `working`、`waiting`、`permission`、`unknown` 状态。
- 前端已有需要授权和任务结束的声音提醒。
- SQLite 数据库、登录认证、Unix 用户选择与按用户隔离的会话流。
- CI 已执行 lint、类型检查、测试、构建和 Playwright。

需要处理的结构性问题：

- 前端约有 260 处潜在的英文界面文本，尚无统一翻译层。
- 服务端及 WebSocket 仍直接返回大量英文错误字符串。
- 当前 PWA service worker 只缓存应用壳，不处理 push 事件。
- 当前认证依赖 SameSite=Strict 的 HttpOnly Cookie；Expo WebView 加载完整远程站点时仍是同源访问，可以直接复用，但不应在原生层复制或读取 Cookie。
- 项目尚无 Android 工程、移动端签名配置、Firebase 配置或发布流水线。

## 3. 总体架构

```text
                   ┌────────────────────────────┐
                   │ Agentboard session registry│
                   │ status transition detector │
                   └─────────────┬──────────────┘
                                 │ normalized events
                   ┌─────────────▼──────────────┐
                   │ Notification event engine  │
                   │ scope / dedupe / quiet time│
                   └──────┬────────┬────────────┘
                          │        │
              ┌───────────▼─┐   ┌──▼──────────────┐
              │ Web Push    │   │ Expo Push       │
              │ PWA/browser │   │ Android APK     │
              └─────────────┘   └─────────────────┘
                          │
                          └──── optional webhook adapter
                                (Gotify / ntfy / custom)

  Shared React UI
  ├── Web/PWA: browser + relative API + HttpOnly cookie
  └── Android: Expo WebView + configurable HTTPS origin + same-origin cookie
```

APK 中的业务页面直接复用 Web/PWA 本地化资源；只有服务器选择、连接错误等少量原生壳文案单独随 Expo bundle 打包。通知文案使用同一套稳定消息键，避免三套文案漂移。

## 4. 文档与应用本地化

### 4.1 技术选型

使用 `i18next` + `react-i18next`：

- 支持 React hooks、插值、复数、按 namespace 拆分资源。
- 使用 TypeScript module augmentation 对翻译键做静态检查。
- 翻译资源随应用打包，不依赖运行时外部翻译服务。
- 初始语言从本机设置读取，用户在登录页与 Settings 中可显式切换。
- 语言偏好按浏览器/设备保存，不跟随共享网页登录账号，也不跟随所选 Unix 用户。

建议资源结构：

```text
src/client/i18n/
├── index.ts
├── types.d.ts
└── locales/
    ├── en/
    │   ├── common.json
    │   ├── auth.json
    │   ├── sessions.json
    │   ├── settings.json
    │   ├── terminal.json
    │   ├── notifications.json
    │   └── errors.json
    └── zh-CN/
        └── ...same namespaces...
```

### 4.2 迁移规则

- 使用语义键，例如 `sessions.actions.hide`，不使用完整英文句子作为 key。
- 动态时间改用 `Intl.RelativeTimeFormat`，日期使用 `Intl.DateTimeFormat`。
- 普通 JSX 文本使用 `t()`；只有包含链接或格式节点的完整句子使用 `<Trans>`。
- 服务端错误返回 `{ code, params, message }`；客户端优先按 `code` 翻译，`message` 仅用于旧客户端兼容和日志。
- 终端输出、tmux 名称、项目路径、Agent/Codex 原始内容不翻译。
- 测试选择器优先使用 role、label 和 `data-testid`，避免绑定英文文案。

### 4.3 文档本地化

保留英文文档作为源文档，增加中文镜像：

```text
README.md
README.zh-CN.md
docs/
├── pwa-install.md
├── android-build.md
├── notifications.md
└── zh-CN/
    ├── pwa-install.md
    ├── android-build.md
    └── notifications.md
```

文档页增加 `translation_of` 和 `source_revision` 元数据；CI 检查：

- 中英文文档内部链接有效。
- 对应页面的标题层级和代码块数量没有意外漂移。
- 英文源文档更新后，中文页面的 `source_revision` 必须更新或被明确标记为待同步。
- `docs/pwa-install.md` 只有在功能上线后才移除“No push notifications / No app store packaging”的现状说明。

### 4.4 本地化验收标准

- 登录、会话列表、终端控件、设置、目录选择、错误提示全部支持 English/简体中文即时切换。
- 刷新、重新登录、切换 Unix 用户后语言保持不变。
- 所有翻译 namespace 的 key 集合一致，缺失键使 CI 失败。
- 英文为可靠 fallback；未知服务端错误仍可显示英文回退信息。
- README、PWA、Android 打包、通知配置均提供中英文说明。

## 5. Android APK 打包

### 5.1 为什么选择 Expo WebView 壳

使用 Expo SDK 57 + `react-native-webview`，但不把现有界面重写为 React Native：Agentboard 的 UI、xterm.js 和浏览器事件模型依赖 DOM，直接迁移会扩大工期。Expo App 只负责服务器选择、WebView 容器、通知、深链和少量设备能力，业务页面继续由用户自己的 Agentboard 服务器提供。

这一方案的快速点在于：

- 不迁移现有 React/Vite 组件，不维护第二套终端 UI。
- Web 功能、翻译和服务端更新部署后立即对 APK 生效；只有原生壳、权限或依赖变化才需要重新出包。
- EAS Build 的 `preview` profile 可直接生成可侧载 APK，`production` profile 默认生成 AAB。
- GitHub Actions 只负责门禁、触发 EAS、下载产物和创建 GitHub Release，不需要在 runner 中维护完整 Android 工具链。

Expo SDK 57 当前支持 Android 7+（API 24+）。代价是 APK 必须联网访问 Agentboard 服务端，不能作为离线应用；但终端产品本来就必须连接服务器，此限制可接受。

不建议首版使用 TWA：Agentboard 是自托管应用，不同部署使用不同服务器地址；TWA 更适合绑定固定 HTTPS Origin 和 Digital Asset Links 的单一站点，也不利于接入原生通知与多服务器切换。

### 5.2 客户端连接模型

APK 首次启动展示原生服务器设置页：

1. 用户输入 `https://agentboard.example.com` 或可信 Tailscale HTTPS 地址。
2. 原生壳执行 `/api/health` 与 TLS 检查，并只在本机保存通过验证的 origin。
3. WebView 加载该 origin 的完整 Agentboard 页面，用户在页面中使用现有共享网页登录账号登录。
4. REST、WebSocket 和 HttpOnly Cookie 全部保留在同一 WebView origin 内；无需新增 bearer token、放宽 SameSite 或把 Cookie 暴露给 React Native。
5. 网页通过窄接口 `postMessage` 向原生壳同步当前 Unix 用户、session ID、locale 和“登录就绪”状态；原生壳只回传 push token 与通知点击事件。
6. 切换服务器时销毁旧 WebView 并加载新 origin；各 origin 的 Cookie 天然隔离。“忘记此服务器”会先调用同源登出再删除本机记录。普通 Unix 用户切换仍由网页现有本地偏好处理，不影响其他设备。

原生壳安全边界：

- release 只允许 `https://`；明文 HTTP 仅限本地开发 profile，且不能进入 release。
- 顶层导航和 WebView bridge 只接受当前已验证的精确 origin；外部链接交给系统浏览器。
- 拒绝 `file:`、`content:`、`intent:`、未知自定义 scheme 和跨 origin 弹窗。
- bridge 消息使用版本化 schema、长度限制和 runtime validation；原生层不接受网页传入任意命令或文件路径。
- 服务器 URL 是普通设备偏好；若未来新增原生设备 token，再使用 `expo-secure-store`（Android 上由 Keystore 加密），不能放入 AsyncStorage。

### 5.3 工程与脚本

建议在仓库内增加独立、薄层的 Expo workspace；使用 Continuous Native Generation，不提交生成的 `android/` 目录：

```text
apps/mobile/
├── app.config.ts
├── eas.json
├── package.json
├── App.tsx
└── src/
    ├── serverStore.ts
    ├── AgentboardWebView.tsx
    ├── bridge.ts
    └── notifications.ts
docs/android-build.md
docs/zh-CN/android-build.md
```

建议脚本：

```json
{
  "mobile:start": "bun --cwd apps/mobile expo start",
  "mobile:doctor": "bun --cwd apps/mobile expo-doctor",
  "mobile:apk": "bun --cwd apps/mobile eas build -p android --profile preview",
  "mobile:aab": "bun --cwd apps/mobile eas build -p android --profile production",
  "mobile:apk:local": "bun --cwd apps/mobile eas build -p android --profile preview --local"
}
```

`apps/mobile/eas.json` 的最小 profile：

```json
{
  "cli": {
    "appVersionSource": "local",
    "requireCommit": true
  },
  "build": {
    "preview": {
      "distribution": "internal",
      "environment": "preview",
      "android": { "buildType": "apk" }
    },
    "release-apk": {
      "distribution": "internal",
      "environment": "production",
      "android": { "buildType": "apk" }
    },
    "production": {
      "environment": "production",
      "android": { "buildType": "app-bundle" }
    }
  }
}
```

默认应用 ID 建议使用 `io.github.fubuki233.agentboard`；正式发布前必须确认最终 application ID，因为发布后不应修改。

版本映射：

- 根 `package.json` 的 `version` -> Expo app `version` -> Android `versionName`。
- Expo app config 中显式维护的单调递增整数 -> Android `versionCode`；release PR 同时更新版本名与构建号，APK/AAB 复用同一个值。
- Git tag 触发 `release-apk` 与 `production` 两个 profile；普通 PR 只做静态验证，可信分支或手动任务才使用 EAS token 构建 APK。

### 5.4 GitHub Actions CI/CD

Expo 壳完成后，由 GitHub Actions 编排、EAS Build 执行原生编译；首版 CD 的终点是 GitHub Release，不自动上传 Google Play。不要在 `apps/mobile` 尚不存在时提前合入一个必然失败的 release workflow。

建议增加两个工作流：

| 工作流 | 触发 | 凭据 | 产物与行为 |
|---|---|---|---|
| `.github/workflows/mobile-ci.yml` | `pull_request`、默认分支 `push` | 无；`contents: read` | lint、typecheck、test、Web build、Expo typecheck、`expo-doctor` 与 export 检查；不触发付费/有凭据的云构建 |
| `.github/workflows/mobile-cd.yml` | `workflow_dispatch`、已推送的 `v*.*.*` tag | `expo-preview` 或 `android-release` Environment | 手动任务快速生成 preview APK；tag 并行生成 release APK/AAB，下载并创建 GitHub draft Release |

PR 流水线必须能安全运行来自 fork 的代码：不使用 Expo/GitHub 发布环境、不读取 secrets、不使用 `pull_request_target`。需要安装包时，由维护者对可信 commit 手动触发 `preview` profile。tag 流水线只接受仓库中已经存在且指向目标提交的 tag，并验证 `vX.Y.Z` 与根 `package.json`、Expo app config 的版本一致。

发布流程：

1. checkout 固定 tag 的 commit，安装锁定版本的 Bun；EAS CLI 作为 `apps/mobile` 的固定版本 devDependency，不在流水线临时下载 `latest`。
2. 执行 `bun install --frozen-lockfile`、lint、typecheck、test、Web build、`expo-doctor` 和 Expo export 检查。
3. 进入受保护的 `android-release` Environment；required reviewer 批准后才获得 `EXPO_TOKEN`。
4. GitHub Actions 使用 `eas build --non-interactive --wait --json` 并行触发 `release-apk` 与 `production` profile；EAS 使用托管 keystore 和 FCM 配置完成签名构建。
5. 按返回的 build ID 使用 `eas build:download --build-id ... --non-interactive` 下载 APK/AAB，保存 `eas-build-metadata.json`，验证 EAS build 的 commit SHA、profile、状态与目标 tag。
6. 用 `apksigner verify --print-certs` 验证 APK，并对照仓库 Environment variable `ANDROID_CERT_SHA256`；验证 AAB 签名后生成 `SHA256SUMS`。
7. 使用仓库自带的 `GITHUB_TOKEN` 和 `gh release create --draft --verify-tag` 创建草稿 Release，并附加 APK、AAB、校验和、EAS build metadata 及发布说明。维护者真机 smoke test 后发布草稿。

Release 产物命名固定为：

```text
agentboard-vX.Y.Z-universal.apk
agentboard-vX.Y.Z.aab
SHA256SUMS
eas-build-metadata.json
sbom.spdx.json            # 仅在能完整覆盖原生与 JS 依赖后加入
```

GitHub 仓库设置：

- 创建 `android-release` Environment，只允许 `v*.*.*` tag，设置 required reviewer，并禁止触发者自批。
- 工作流默认 `permissions: contents: read`；只有创建 Release 的 job 临时使用 `contents: write`。
- 官方和第三方 Actions 均固定到完整 commit SHA；Dependabot 单独提交 action 版本更新。
- 发布 concurrency 使用 tag 作为键，同一 tag 只允许一个发布任务；已有 Release 时失败，禁止覆盖资产。
- GitHub 只保存调用 EAS 的 token；Android keystore 和 FCM 客户端凭据由 EAS Credentials/Environment 管理，服务端通知凭据仍单独保存。
- GitHub attestation 若启用，只能证明 Release 资产经哪个 GitHub workflow 收集，不能声称 GitHub runner 编译了实际由 EAS 生成的二进制；EAS build ID、commit 和日志必须随 metadata 保留。

Environment secrets：

| 配置 | 存放位置 | 用途与处理 |
|---|---|---|
| `EXPO_TOKEN` | GitHub `android-release` Environment secret | 使用最小权限 Expo robot user/token；只在审批后的 CD job 注入，可随时撤销 |
| Android keystore | EAS Credentials | EAS 托管并离线双份备份；GitHub 不保存 keystore 密码 |
| `GOOGLE_SERVICES_JSON` | EAS production secret file | 提供 Android FCM 客户端配置；不能当作服务端推送凭据 |
| FCM V1 service-account key | EAS Credentials | 供 Expo Push Service 向 FCM 投递；不进入 GitHub 或 Agentboard 数据库 |
| `ANDROID_CERT_SHA256` | GitHub Environment variable | 非机密；用于阻止 EAS 返回意外签名证书的 APK |

GitHub Release 是 MVP 唯一自动分发目标。后续若接入 Google Play，新增独立的 `google-play-production` Environment，并由 GitHub Actions 调用 EAS Submit，将同一次 tag 构建且已验证的 AAB 发布到 Internal Testing，不在提交阶段重新构建。

发布错误不回写或覆盖旧 tag/Release。发现坏包后将该 Release 标记为 prerelease/在说明中警告，恢复上一版本下载入口，并通过新 patch 版本前滚修复；Android 降级通常不能作为自动回滚策略。

### 5.5 APK 验收标准

- Android API 24+ 真机和模拟器可安装、登录、选 Unix 用户、连接 WebSocket、操作终端。
- APK 可配置并切换 Agentboard HTTPS 服务器，错误证书不会被静默接受。
- 后台恢复、屏幕旋转、系统返回键、软键盘和触摸滚动不破坏终端会话。
- 通知点击可打开正确服务器、Unix 用户和 session；未登录时先登录再继续导航。
- PR 的 GitHub Actions 无 secrets 完成全部静态门禁；维护者可从 GitHub 手动触发 EAS preview APK。
- 版本 tag 经受保护环境审批后，由 EAS 生成签名 APK/AAB，GitHub 下载、复核签名并创建 draft Release。
- Release 的 tag、根 `package.json`、Expo app config、APK/AAB `versionName` 和 `versionCode` 完全一致；下载者可校验 SHA-256，并能追溯到 EAS build ID 和源码 commit。
- APK 只是 Agentboard 客户端；tmux、Codex 和 Agentboard 服务端仍运行在服务器上。

## 6. 消息推送

### 6.1 通知事件模型

服务端只根据稳定状态转换创建事件，不根据每次轮询快照直接发送：

| 事件 | 触发条件 | 默认 | 优先级 |
|---|---|---:|---|
| `permission_required` | 非 `permission` -> `permission` | 开 | 高 |
| `task_completed` | `working` -> `waiting`，且工作持续超过阈值 | 开 | 普通 |
| `session_ended` | 活跃会话意外消失或命令失败 | 关 | 普通 |
| `host_offline` | 主机连续失败超过 stale 阈值 | 关 | 普通 |

必须避免：

- 服务启动、重连或切换 Unix 用户时把初始快照误判为新事件。
- 同一 session 在短时间状态抖动产生通知风暴。
- 已在当前前台页面看到的事件再次弹系统通知。
- 一个 Unix 用户的 session 名称被推送到订阅另一个用户的设备。

建议事件键：`systemUser + sessionId + eventType + transitionVersion`，并设置事件冷却、投递幂等和失效时间。

### 6.2 订阅与数据模型

新增 SQLite 表（名称可在实现时调整）：

```text
notification_endpoints
- id
- channel: webpush | expo | webhook
- system_user
- device_name
- locale
- endpoint/token + channel credentials
- event_preferences
- quiet_hours
- enabled
- created_at / last_seen_at / failure_count

notification_deliveries
- endpoint_id
- event_key
- status
- attempted_at
- provider_message_id
```

Web Push endpoint 是 capability URL，Expo push token 也属于敏感设备标识；日志不得输出完整值。可以使用部署级 `AGENTBOARD_NOTIFICATION_ENCRYPTION_KEY` 加密静态存储字段，数据库只额外保存不可逆 hash 用于去重。

建议 API：

```text
GET    /api/notifications/capabilities
GET    /api/notifications/endpoints
POST   /api/notifications/endpoints
PATCH  /api/notifications/endpoints/:id
DELETE /api/notifications/endpoints/:id
POST   /api/notifications/test
```

所有写 API 都使用 WebView 页面现有的同源登录会话，并保留 Origin/CSRF 防护；原生壳只把 Expo push token 通过受限 bridge 交给已登录页面。订阅必须绑定当前设备选择的 `systemUser`，切换用户时显式更新订阅，不广播修改其他设备。

### 6.3 Web/PWA 推送

- 将 Vite PWA 配置改为可处理自定义 `push`、`notificationclick`、`pushsubscriptionchange` 的 service worker。
- 用户只能从 Settings 中点击“启用通知”后请求权限；不在登录后自动弹权限框。
- 使用 VAPID/Web Push，把 `PushSubscription` 提交给服务端。
- service worker 收到事件后检查可见客户端；若对应页面正在前台，更新 UI/播放现有声音而不重复弹系统通知。
- 失效 endpoint 返回 404/410 时自动禁用并最终删除。
- Web Push 必须运行在 HTTPS secure context，并依赖活动 service worker。

配置建议：

```text
AGENTBOARD_NOTIFICATIONS_ENABLED=false
AGENTBOARD_WEB_PUSH_PUBLIC_KEY=
AGENTBOARD_WEB_PUSH_PRIVATE_KEY=
AGENTBOARD_WEB_PUSH_SUBJECT=mailto:admin@example.com
AGENTBOARD_NOTIFICATION_ENCRYPTION_KEY=
```

### 6.4 Android 原生推送

- 使用 `expo-notifications` 和固定的 EAS `projectId` 获取并轮换 Expo push token；token listener 收到轮换事件后立即重新登记。
- 推送必须在 development/release build 测试，不能用 Expo Go 代替；Android 的远程推送从 Expo SDK 53 起不在 Expo Go 中可用。
- Android 13+ 只在用户从 Settings 点击启用后调用通知权限 API。
- 建立 `agentboard_attention`（高优先级）和 `agentboard_updates`（普通）两个 Android notification channel。
- Expo 前台 listener 将事件交给 WebView 更新页面；后台/进程结束时由系统显示 notification payload。
- 原生壳将 token 交给同源 WebView 页面，由页面携带现有 Cookie 调用 endpoint API；服务端不接收未经网页登录会话授权的原生登记请求。
- 服务端首版调用 Expo Push API，并保存 push ticket；约 15 分钟后检查 receipt。遇到 `DeviceNotRegistered` 立即停用 endpoint，429/5xx 使用指数退避。
- 在 EAS Dashboard 启用 push security 后，服务端用独立 `AGENTBOARD_EXPO_PUSH_ACCESS_TOKEN` 调用 Expo Push API；该 token 不进入 APK、GitHub Actions 或通知 payload。
- 通知点击 payload 只包含服务器 ID、Unix 用户、session ID 和事件类型，不包含终端内容或长期凭据。

Expo Push 在 Android 上最终仍依赖 FCM/Google Play 服务，而且 Expo Push Service 不提供 SLA。为无 GMS、不能访问 Expo 服务或需要完全自托管的环境保留 `NotificationProvider` 接口，并在后续增加以下任一方案：

- Gotify/ntfy webhook：实现快，用户需安装对应客户端。
- 使用 `getDevicePushTokenAsync()` 获取原生 token 并直连 FCM：控制更强，但服务端凭据和错误处理更复杂。
- UnifiedPush：更贴近原生体验，但需要额外 Android 集成与 distributor。
- 厂商通道（如 Huawei Push）：覆盖面明确，但维护成本最高。

MVP 推荐先完成 Web Push + Expo Push + 通用 webhook，不把直连 FCM 或多家厂商 SDK 放入首版关键路径。

### 6.5 文案、隐私和安静时段

- endpoint 保存 `locale`，服务端按稳定翻译键渲染系统通知，客户端保留英文 fallback。
- 默认正文示例：“`<session>` 需要你的授权”；不包含用户 prompt。
- 用户可按设备、Unix 用户和事件类型配置通知。
- 支持本地时区的 quiet hours；`permission_required` 是否绕过安静时段由用户选择。
- 设置页提供“发送测试通知”和“撤销此设备”操作。
- 维护最少量投递元数据；不保存完整通知正文。

### 6.6 推送验收标准

- 浏览器关闭页面、Android App 退到后台或进程结束后，仍能收到相应测试通知。
- 同一状态转换每个 endpoint 最多投递一次。
- 前台不会同时播放声音又重复弹系统通知。
- 切换 Unix 用户只改变当前设备订阅，不影响其他浏览器/设备。
- 无权访问某 Unix 用户的 endpoint 永远收不到其 session 事件。
- 被删除、过期和多次失败的 endpoint 自动停用。
- 通知点击能恢复应用并定位会话；会话已结束时显示明确的本地化提示。

## 7. 分阶段迭代计划

### 容量假设

当前没有团队人数、休假和最近三个迭代 velocity 数据，因此采用可替换的计划假设：

- 1 名全职开发者。
- 每个迭代 2 周，共 10 个工作日。
- 每迭代保留 20%（2 人日）处理缺陷、环境和未知问题。
- 可承诺容量：每迭代 8 理想人日；三个迭代共 24 理想人日。

### Sprint 1：本地化基础（8 人日）

Sprint Goal：用户可以在 English 与简体中文之间切换，核心 UI、错误和主要文档保持一致。

| Story | 人日 | 依赖 |
|---|---:|---|
| 文案盘点、术语表、翻译键规范 | 0.5 | 无 |
| i18next、类型安全资源和语言持久化 | 1.5 | 文案规范 |
| 迁移登录、会话、终端、设置、目录 UI | 3.0 | i18n 基础 |
| 服务端/WS 错误码与英文兼容回退 | 1.5 | 翻译键规范 |
| README、PWA 文档中文镜像与贡献说明 | 1.0 | 术语表 |
| key parity、组件和 E2E 测试 | 0.5 | 上述故事 |

### Sprint 2：Android 客户端与打包（8 人日）

Sprint Goal：CI 能生成可安装 APK，客户端可以安全连接自托管 Agentboard 并完成核心终端操作。

| Story | 人日 | 依赖 |
|---|---:|---|
| Expo workspace、服务器选择与受限 WebView 导航 | 2.0 | Sprint 1 UI |
| 同源网页登录、生命周期与版本化 WebView bridge | 1.5 | Expo 壳 |
| `expo-notifications`、深链和原生 channel 壳层 | 1.5 | bridge |
| GitHub Actions + EAS Build、版本、签名、APK/AAB 与 draft Release | 2.0 | Expo 壳 |
| Android 真机 smoke test 与双语构建文档 | 1.0 | 全部 |

### Sprint 3：系统消息推送（8 人日）

Sprint Goal：每台设备按选定 Unix 用户可靠收到不重复、可配置、可本地化的状态通知。

| Story | 人日 | 依赖 |
|---|---:|---|
| endpoint/delivery 数据库与状态转换事件引擎 | 2.0 | 错误码、本地化 |
| Web Push、VAPID 与 service worker 点击处理 | 1.5 | 事件引擎 |
| Expo push token、ticket/receipt 与服务端投递 | 1.5 | Sprint 2、事件引擎 |
| 设置页、按 Unix 用户隔离、locale/quiet hours | 1.0 | 两种 provider |
| 幂等、冷却、过期 endpoint 与隐私加固 | 1.0 | delivery |
| 测试通知、provider mock、集成测试和双语文档 | 1.0 | 全部 |

关键路径：错误码与 i18n -> Expo WebView 壳/bridge -> EAS APK -> 通知 endpoint -> 事件引擎 -> Web Push/Expo Push -> 发布验证。

## 8. 开始实施前的决策门

以下项目需要在进入对应 Sprint 前确定；当前推荐值列在右侧：

| 决策 | 推荐值 |
|---|---|
| 首批语言 | `en` + `zh-CN` |
| Android application ID | `io.github.fubuki233.agentboard` |
| 最低 Android 版本 | API 24 |
| Android 技术路线 | Expo SDK 57 + `react-native-webview`，不重写现有 Web UI |
| CD 平台 | GitHub Actions 编排 EAS Build + GitHub Releases |
| 分发方式 | GitHub Release 提供签名 APK；AAB 作为后续应用商店输入 |
| 服务器连接 | APK 首次配置可信 HTTPS URL |
| 原生身份 | WebView 内沿用同源 HttpOnly Cookie；原生层不读取凭据 |
| 推送 Provider | Web Push + Expo Push；通用 webhook 预留 |
| 默认事件 | 需要授权、任务完成 |
| 通知内容 | session 名称 + 状态；不含 prompt/终端内容 |
| 发布签名 key 所有者 | 项目维护者；EAS 托管、离线双份备份 |

Expo account/project、Firebase 项目、最终 application ID、发布签名 key 和无 GMS 设备是否属于首版支持范围，是唯一需要外部准备或产品确认的关键依赖。

## 9. 风险与缓解

- **恶意页面或跳转滥用 WebView bridge** -> 只加载用户验证过的精确 HTTPS origin；所有导航和 bridge 消息校验 origin、schema、长度与版本；bridge 不暴露命令执行能力。
- **自签证书导致 APK 连接失败** -> 生产只支持系统信任的 HTTPS（含正确配置的 Tailscale HTTPS）；debug 明文模式不得进入 release。
- **状态抖动造成通知风暴** -> 服务端转换事件、最短工作时长、冷却、幂等键和启动快照抑制共同控制。
- **共享网页登录泄露跨用户信息** -> endpoint 必须绑定 Unix 用户，发送前再次进行服务端 scope 检查；默认隐藏 prompt。
- **翻译长期漂移** -> key parity、类型检查、source revision 和 CI 文档检查。
- **Android 签名 key 丢失** -> EAS 托管后仍导出离线双份备份；GitHub 只保存 Expo token；发布前验证凭据恢复流程。
- **fork PR 或依赖 Action 窃取发布密钥** -> PR job 永远无 secrets；不使用 `pull_request_target`；release Environment 人工审批；Actions 固定完整 SHA；job 权限最小化。
- **同一版本被覆盖或 EAS 产物不可追溯** -> tag/version 严格匹配，Release 资产禁止覆盖；保存 EAS build ID、commit metadata 和 SHA-256；修复只创建新 patch 版本。
- **Expo Push/FCM 在无 GMS 或受限网络不可用** -> provider 抽象先行，MVP 提供 webhook，后续按实际设备选择直连 FCM、UnifiedPush 或厂商通道。
- **EAS 服务不可用或供应商锁定** -> `eas.json` 和 app config 全部入库；保留 `eas build --local` 构建路径，GitHub Release 不依赖 Expo 托管下载地址长期存活。
- **远程 WebView 壳不满足应用商店审核** -> MVP 以 GitHub Release 侧载为主；Google Play 上线前单独进行政策与审核验证，不把商店发布放入关键路径。
- **Expo/React Native 工具链升级快** -> 固定 Expo SDK、EAS CLI 和 Actions 完整 SHA；升级作为独立 PR，先通过 preview APK smoke test。

## 10. 官方依据

- [Expo SDK 版本支持](https://docs.expo.dev/versions/latest/)：Expo SDK 57 的 React Native/Node 对应关系，以及 Android 7+、API 36 编译目标。
- [Expo WebView](https://docs.expo.dev/versions/latest/sdk/webview/)：在 Expo 原生视图中承载远程 Web 内容。
- [EAS Android APK](https://docs.expo.dev/build-reference/apk/)：`android.buildType: apk`、internal distribution、APK/AAB profile 配置。
- [在 CI 中触发 EAS Build](https://docs.expo.dev/build/building-on-ci/) 与 [EAS CLI](https://docs.expo.dev/eas/cli/)：GitHub Actions 使用 token 非交互构建和按 build ID 下载产物。
- [EAS monorepo](https://docs.expo.dev/build-reference/build-with-monorepos/) 与 [本地 EAS Build](https://docs.expo.dev/build-reference/local-builds/)：子目录 app 配置及云构建故障时的本地回退。
- [Expo Notifications](https://docs.expo.dev/versions/latest/sdk/notifications/) 与 [Expo Push Service](https://docs.expo.dev/push-notifications/sending-notifications/)：Expo/native token、Android channel、ticket/receipt、失效 token 和重试要求。
- [Expo SecureStore](https://docs.expo.dev/versions/latest/sdk/securestore/)：Android 使用 Keystore 加密设备端敏感值。
- [Android 发布构建](https://developer.android.com/build/build-for-release) 与 [应用签名](https://developer.android.com/studio/publish/app-signing)：签名 APK/AAB 和发布密钥要求。
- [GitHub Deployments 与 Environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)：tag 限制、required reviewers，以及审批前不可读取 Environment secrets。
- [GitHub Actions 安全使用](https://docs.github.com/en/actions/reference/security/secure-use)：最小权限与将 Actions 固定到完整 commit SHA 的供应链安全建议。
- [GitHub artifact attestations](https://docs.github.com/en/actions/concepts/security/artifact-attestations)：attestation 可证明 GitHub workflow 对资产的处理来源；本方案由 EAS 执行编译，因此不能将其误表述为 GitHub 原生构建证明。
- [GitHub CLI `gh release create`](https://cli.github.com/manual/gh_release_create)：校验已存在 tag、创建 draft Release 和上传资产。
- [Web Push API](https://developer.mozilla.org/en-US/docs/Web/API/Push_API) 与 [Notifications API](https://developer.mozilla.org/en-US/docs/Web/API/Notifications_API/Using_the_Notifications_API)：service worker、订阅、安全上下文和用户手势权限要求。
- [react-i18next 指南](https://react.i18next.com/latest)、[i18next namespaces](https://www.i18next.com/principles/namespaces) 与 [TypeScript 配置](https://www.i18next.com/overview/typescript)：React 集成、资源拆分和类型安全翻译键。

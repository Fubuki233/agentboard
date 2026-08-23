# Agentboard

[English](README.md) · [简体中文](README.zh-CN.md) · **日本語**

Agentboard は Claude Code、Codex、Pi などの Agent TUI に最適化された `tmux` Web ワークスペースです。PC またはサーバー上で起動し、デスクトップブラウザー、スマートフォン、PWA、ネイティブ Android アプリから Agent をまとめて管理できます。

> Web UI の表示言語は英語と簡体字中国語です。このページは日本語の利用ガイドです。

<p align="center">
  <img src="assets/agentboard-workspace.png" alt="構造化ストリーミングを表示する Codex App Server ワークスペース" width="100%" />
</p>

## 主な機能

- **リアルタイム Agent ワークスペース**：ローカルおよび SSH ホストの tmux ウィンドウを検出し、ターミナル操作と作業中・入力待ち・権限待ちの状態確認ができます。
- **ネイティブ Codex App Server モード**：新規セッションでは構造化会話、delta ごとのストリーミング、TUI 風の色とコード強調、折りたたみ可能な推論・コマンド・ツール・ファイル変更を既定で利用します。Legacy TUI にも切り替えられます。
- **分かりやすいセッション名**：App Server のスレッドタイトル更新を即時反映し、従来のセッションでは Codex CLI の自動タイトルと `/rename` 名を再利用します。
- **信頼性の高いライブ更新**：再接続前に既存ソケットを確認し、スマートフォンやタブの休止中に欠けた revision を修復します。実行中に送ったメッセージは **Queued** としてすぐ表示し、受付または応答後に同期します。
- **共有 Web ログインと Unix ユーザー分離**：1 つの Agentboard アカウントを共有しながら、各ブラウザーで root 以外のサーバーユーザーを選択できます。Home、tmux、セッション、ディレクトリ選択、新規セッションのパスはユーザーごとに分離されます。
- **固定・非表示設定の永続化**：実行中のセッションを上部に固定したり、折りたたみ可能な Hidden 欄へ移動したりできます。設定はブラウザー内で Unix ユーザー別に保存されます。
- **作業完了通知**：WSL の Windows ネイティブ通知を優先し、ブラウザー／PWA と Android にフォールバックします。ブラウザー権限は Settings の明示操作からのみ要求します。
- **デスクトップ・モバイル操作**：ショートカット、タッチ用ターミナルキー、画像貼り付け、Android ファイルアップロード、tmux マウスモード、ホイール／タッチパッド転送、重複する上部バーのないモバイルドロワーに対応します。
- **セッションファイル管理**：ターミナルの三点メニューから、現在のセッションを離れずにアップロード、ダウンロード、閲覧、名前変更、削除ができます。
- **休止と履歴**：tmux ウィンドウを閉じても履歴を残し、必要なときに再開できます。

## 新しい画面

| 簡潔なログインとバックエンド自動選択 | App Server とブラウザー設定 |
| --- | --- |
| <img src="assets/agentboard-login.png" alt="簡潔なログイン、言語、サーバーユーザー選択" /> | <img src="assets/agentboard-settings.png" alt="Codex App Server モードとサーバーユーザー設定" /> |

| 明示的な通知権限とフォールバック | モバイル App Server 会話とアップロード |
| --- | --- |
| <img src="assets/agentboard-notifications.png" alt="ブラウザー通知権限と Windows フォールバック状態" /> | <img src="assets/agentboard-mobile.png" alt="モバイル App Server 会話とファイルアップロード" width="300" /> |

## インストール

`tmux` が必要です。リモート接続には [Tailscale](https://tailscale.com/download) などの信頼できるネットワークを推奨します。

```bash
# Homebrew
brew tap gbasin/tap
brew install agentboard
agentboard

# npm
npm install -g @gbasin/agentboard
agentboard

# 一度だけ実行
npx @gbasin/agentboard
```

`http://localhost:4040` を開きます。常駐運用は [systemd](systemd/README.md) または [launchd](launchd/README.md) を参照してください。

### ソースから起動

Bun 1.3.14 以降が必要です。

```bash
bun install
bun run dev
```

本番起動：`bun run build && bun run start`。

## 安全なリモート接続

Agentboard は実際の Shell を公開するため、localhost 以外からの接続にはパスワード認証と Host 許可リストが必要です。

```bash
read -rsp "Agentboard password: " AGENTBOARD_PASSWORD; echo
printf '%s' "$AGENTBOARD_PASSWORD" | bun run auth:hash
unset AGENTBOARD_PASSWORD
```

平文パスワードではなく、出力された Argon2id ハッシュを設定します。

```dotenv
AGENTBOARD_AUTH_USERNAME=agentboard
AGENTBOARD_AUTH_PASSWORD_HASH='$argon2id$...'
AGENTBOARD_ALLOWED_HOSTS=console.example.com,100.64.0.4
```

公開環境では HTTPS、強力な専用パスワード、受信トラフィック制限を使用してください。

## 共有ログインと Unix ユーザー分離

通常ユーザーの許可リストを設定します。`root` は常に拒否されます。

```dotenv
AGENTBOARD_SYSTEM_USERS=alice,bob
AGENTBOARD_SYSTEM_USER_SSH_HOST=127.0.0.1
AGENTBOARD_SYSTEM_USER_SSH_PORT=22
```

Agentboard のサービスアカウントから各ユーザーへ、localhost のパスワードなし SSH 接続が必要です。ログイン画面と設定画面でユーザーを選択でき、選択内容はブラウザーごとに保存されます。切り替えると、そのユーザー専用の tmux ワークスペースと Home 起点のパス選択へ再接続します。

## ファイル管理

実行中のセッションを開き、ターミナル見出しの三点メニューから **File manager** を選びます。画面遷移せず、ターミナル上にダイアログが開いてセッションのプロジェクトディレクトリを表示します。1 ファイル 200 MB までのドラッグ＆ドロップアップロード、ダウンロード、フォルダー作成、名前変更、削除に対応します。アクセス権は選択中の Unix ユーザーに従い、セッションディレクトリの外には移動できません。

## Codex App Server モード

新規 Codex セッションは既定で **App Server** を使用します。受信した各テキスト delta を即座に描画し、ツール、コマンド、推論、計画、ファイル変更は折りたたんで表示します。実行中に送信したメッセージは **Queued** としてすぐ表示され、サーバーの受付または応答後にスナップショットと同期されます。ターミナル専用の動作が必要な場合は **Settings → Codex Session Mode** で **Legacy TUI** に切り替えてください。詳細は [App Server ガイド](docs/codex-app-server.md) を参照してください。

## Android APK

`apps/mobile` のネイティブ Kotlin クライアントは WebView で既存 UI を利用し、作業完了イベントを Android のシステム通知へ転送します。アドレス 1 とアドレス 2 はビルド時に固定され、起動時は進行表示だけを出して自動測定し、ログインは最も速い利用可能なバックエンドを使います。測定遅延は Settings で確認できます。ネイティブ上部のアドレスバーと自由入力欄はありません。保存した認証情報は Android Keystore で暗号化され、アップロードは Android のファイル選択、ダウンロードはシステム Download Manager を使用します。

```bash
cd apps/mobile
AGENTBOARD_DEFAULT_URLS='http://lan-host:4040,https://agentboard.example.com' \
./gradlew testDebugUnitTest lintDebug assembleDebug
```

デバッグ APK は `app/build/outputs/apk/debug/app-debug.apk` に生成されます。`main` または `master` への push でも GitHub Actions が APK をビルドします。署名 secrets を設定すると更新可能な release APK を生成できます。詳細は [Android ビルドガイド](docs/android-build.md) を参照してください。

## よく使う設定

| 変数 | 用途 |
| --- | --- |
| `PORT`、`HOSTNAME` | HTTP ポートと bind アドレス。既定値は `4040` と localhost |
| `TMUX_SESSION` | Agentboard が管理する tmux セッション名 |
| `AGENTBOARD_SYSTEM_USERS` | 選択を許可する root 以外の Unix ユーザー |
| `AGENTBOARD_SERVER_URLS` | Web 設定で表示・測定する最大 2 件の固定バックエンドアドレス |
| `DISCOVER_PREFIXES` | 外部 tmux セッションを接頭辞で絞り込み |
| `ALLOW_KILL_EXTERNAL_PREFIXES` | 一致するローカル外部セッションの終了を UI で許可 |
| `AGENTBOARD_PREFER_WINDOW_NAME=true` | 外部セッションで明示的な tmux ウィンドウ名を優先 |
| `AGENTBOARD_REMOTE_HOSTS` | 監視する SSH ホストの一覧 |
| `AGENTBOARD_AUTH_*` | ログイン、Cookie、Host、Origin のセキュリティ設定 |

コピー可能なテンプレートは [.env.example](.env.example) を参照してください。

## キーボードショートカット

| 操作 | macOS | Windows/Linux |
| --- | --- | --- |
| 前 / 次のセッション | `Ctrl+Option+[` / `]` | `Ctrl+Shift+[` / `]` |
| セッション 1–9 へ移動 | `Ctrl+Option+1..9` | `Ctrl+Shift+1..9` |
| 新規セッション | `Ctrl+Option+N` | `Ctrl+Shift+N` |
| セッション終了 | `Ctrl+Option+X` | `Ctrl+Shift+X` |

## ガイド

- [作業完了通知](docs/notifications.md)
- [Codex App Server モード](docs/codex-app-server.md)
- [Android ビルドと署名](docs/android-build.md)
- [PWA インストール](docs/pwa-install.md)
- [Linux systemd サービス](systemd/README.md) · [macOS launchd サービス](launchd/README.md)

Agentboard は [MIT License](LICENSE) で公開されています。

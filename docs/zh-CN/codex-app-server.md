# Codex App Server 与结构化新界面

Agentboard 默认使用 **Codex App Server** 新建本机 Codex 会话。后端会启动 `codex app-server --stdio`，把 Codex 线程持续关联到 Agentboard 会话，再将结构化对话事件发送到浏览器。浏览器直接把这些事件渲染成对话，不再把原生 Codex TUI 放进 xterm 终端。

<p align="center">
  <img src="../../assets/agentboard-workspace.png" alt="显示 Codex App Server 结构化对话的 Agentboard 桌面工作台" width="100%" />
</p>

## App Server 与 Legacy TUI 的区别

| | App Server | Legacy TUI |
| --- | --- | --- |
| 界面 | 结构化对话 | xterm 中的原生 Codex 终端 |
| 流式输出 | 收到一个文本增量就立即显示一个 | 按终端输出流显示 |
| 执行过程 | 推理、计划、命令、工具、文件变更分别显示 | 沿用原生 TUI 排版 |
| 文件 | 输入框附件按钮和 Android 文件选择器 | 以终端工作流为主 |
| 适合场景 | 桌面和手机上的日常 Agentboard 使用 | 必须依赖纯终端行为的扩展或流程 |

模式偏好只在新建**本机 Codex**会话时生效。已有会话继续使用创建时的界面；远程主机会话和其他 Agent 仍使用终端工作流。

## 新建 App Server 会话

1. 打开**设置**，在 **Codex 会话模式**中选择 **App Server** 并保存。全新安装默认已经选择此项。
2. 点击**新建会话**，选择 **Codex** 命令预设，再选择项目目录；显示名称可以留空。
3. 点击**创建**。新会话会直接打开结构化对话，不会出现 xterm 画布或原生 Codex 输入提示符。

<p align="center">
  <img src="../../assets/agentboard-settings.png" alt="在 Agentboard 设置中选择 App Server 作为 Codex 会话模式" width="760" />
</p>

修改 **Codex 会话模式**不会转换正在运行的会话。切换设置后需要新建 Codex 会话；如需回到终端界面，选择 **Legacy TUI** 后再新建一个 Codex 会话。

## 新界面导览

| 区域 | 内容与操作 |
| --- | --- |
| 会话列表 | 显示自动生成的线程标题、用户重命名、当前状态和会话操作；App Server 标题事件到达后会立即更新卡片。 |
| 对话时间线 | 显示用户与 Assistant 消息、Markdown、代码高亮和 diff；文本增量到达时，Assistant 消息会连续增长。 |
| 过程折叠块 | 分别显示推理、计划、命令、工具调用和文件变更；默认收起，展开内容支持独立的触摸与滚轮滚动。 |
| 状态与控制 | 显示工作中或等待中状态，并提供停止和会话控制。 |
| 输入区 | 显示当前 Agent 和模型，提供附件、斜杠命令建议、文本输入和发送；文本框默认保持紧凑，只随内容增高。 |

手机端的会话入口位于侧边抽屉，不会在对话顶部重复显示快捷会话栏。点击紧凑输入框旁的 **+**，可以上传文件或打开终端快捷键。

<p align="center">
  <img src="../../assets/agentboard-mobile.png" alt="带队列消息和文件上传的 Agentboard 移动端 Codex App Server 对话" width="390" />
</p>

## 流式、队列与消息状态

- App Server 每到达一个 Assistant 文本增量，Agentboard 都会立即追加显示，不等待段落或整个条目完成。
- 活跃轮次中再次发送时，用户消息会立刻出现在对话里并标记为**队列中**，不会在网络请求期间消失。
- Agentboard 会分配客户端消息 ID，并把本地乐观消息与后续服务端条目对账。服务端接收或 Assistant 回复后，队列标记会清除，同一条用户消息只保留一次。
- 发送失败时会改变本地投递状态，而不是无提示地删除消息。

## 结构化输出与文件

Markdown、带或不带语言标签的代码块、diff 和结构化工具数据会使用接近原生 Codex TUI 的语义色彩。推理和工具活动仍可查看，同时不会长期占用主回复的纵向空间。

桌面端可点击输入框中的回形针。手机或 Android 端点击 **+ → 上传文件**，会调用系统文件选择器。选中的文件会上传到会话项目目录，其路径会随提示词一并发送。会话菜单中还提供完整文件管理器，可浏览、下载、重命名或删除项目文件。

## 标题与断线恢复

App Server 的线程标题事件会立即更新会话列表。用户在 Agentboard 中明确重命名仍然有效；Legacy TUI 会话则继续复用 Codex CLI 自动标题和 `/rename` 名称。

Agentboard 会先检查现有 WebSocket，再决定是否重新连接，并合并重复的聚焦、联网、页面可见和恢复事件。对话保持附加时，revision 检查会发现手机或浏览器标签页挂起期间漏掉的推送，只在出现版本缺口时请求权威快照。正常输出因此保持完全流式，漏掉的更新也能自动修复，无需退出并重启应用。

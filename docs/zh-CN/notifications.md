# 工作完成通知

Agent 每次结束一轮工作时，Agentboard 都会发送系统通知。通知标题使用 Codex/Agent 会话标题，正文是最新终端输出的摘要；摘要会自动移除 ANSI 控制序列和常见终端边框。

## 启用通知

打开 **设置 → 通知**，启用 **工作完成通知**。该选项默认开启，并保存在当前浏览器中。浏览器尚未决定权限时，点击 **允许浏览器通知**，由明确的用户操作触发授权请求。如果之前拒绝过授权，需要在浏览器的网站设置中重新允许通知。

Agentboard 在 WSL 中运行时，会优先通过 Windows PowerShell 显示 Windows 原生任务栏通知，此通道不需要浏览器通知权限。可用 `AGENTBOARD_WINDOWS_NOTIFICATIONS=false` 关闭，也可用 `AGENTBOARD_WINDOWS_POWERSHELL` 指定 `powershell.exe` 路径。桥接不可用时，在浏览器已授权的前提下自动降级为浏览器/PWA 通知；**测试** 操作也按同样顺序尝试，并会显示实际使用的通知通道。原生 Android 应用继续使用 Android 系统通知。

至少需要一个已连接的 Agentboard 客户端观察到工作结束事件。多个浏览器标签重复上报时，服务端会在 15 秒内去重。

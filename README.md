# Codex Status Float

Codex Status Float 是一个轻量的桌面悬浮状态提示工具，用于监听本机 Codex 对话日志，并用悬浮球、屏幕边缘光和提示音提醒当前对话状态。

当前发布：`v0.1.1-beta.1`

> 测试版说明：目前只在 Windows 环境验证可用。macOS 和 Linux 尚未完成验证，Codex 本地日志格式变化也可能影响状态识别。

## 功能

- 桌面悬浮球显示 Codex 状态。
- 支持监听最近活跃对话，或固定监听勾选的多个对话。
- 多对话监听时，显示被监听对话里最新检测到的有效状态。
- 支持读取自定义 Codex 数据目录。
- 支持自动检索、目录选择、手动输入和测试读取。
- 支持完成、错误、等待等状态的屏幕边缘提示。
- 支持按状态配置合成提示音和音量。
- 支持系统托盘入口、右键快捷菜单、独立配置窗口。

## 状态规则

- `空闲`：所有被监听对话都没有有效状态。
- `运行中`：检测到 Codex 正在输出、调用工具或执行命令。
- `等待用户`：检测到 Codex 等待用户确认或输入。
- `任务完成`：检测到最终回答完成。
- `发生错误`：检测到当前对话的失败事件。

固定监听多个对话时，悬浮球展示这些对话中最新检测到的有效状态；`未知/未更新` 不会覆盖其他有效状态。

## Codex 数据目录

工具会读取 Codex 本地数据目录中的这些文件：

- `state_5.sqlite`：对话列表、标题、项目目录、更新时间。
- `logs_2.sqlite`：最近活动日志，用于推断运行、等待、完成和错误。
- `session_index.jsonl`：Codex 对话命名索引。

默认会尝试自动检测：

- `%USERPROFILE%\.codex`
- `%CODEX_HOME%`
- 常见的 `APPDATA` / `LOCALAPPDATA` Codex 目录

也可以在配置中心手动选择或输入目录。选择父目录时，如果存在 `.codex` 子目录，会自动使用该子目录。

## 隐私

本工具只读取本机 Codex 数据文件，不上传日志、不连接远程服务、不发送对话内容。GitHub Release 中的安装包由本地 Tauri 构建产物生成。

## 安装

从 GitHub Release 下载 Windows 安装包：

- `codex-status-float_0.1.1_x64-setup.exe`

也可以直接运行 release 里的便携版可执行文件：

- `codex-status-float.exe`

## 开发

环境要求：

- Node.js
- Rust
- Tauri 2 支持的 Windows 构建环境

安装依赖：

```powershell
npm install
```

开发运行：

```powershell
npm run tauri -- dev
```

构建：

```powershell
npm run tauri -- build
```

测试：

```powershell
cd src-tauri
cargo test --lib
```

## 已知限制

- 当前只验证 Windows。
- 状态判断依赖 Codex 本地日志格式，日志结构变化后可能需要更新解析逻辑。
- 开机自启仍处于测试状态，不同安装方式下可能需要重新确认。
- 这是非官方辅助工具，不属于 OpenAI 或 Codex 官方产品。

## License

MIT

import {
  availableMonitors,
  cursorPosition,
  getCurrentWindow,
  Monitor,
  PhysicalPosition,
  PhysicalSize,
  primaryMonitor,
  Window,
} from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { disable as disableAutoStart, enable as enableAutoStart, isEnabled as isAutoStartEnabled } from "@tauri-apps/plugin-autostart";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

type AssistantState = "idle" | "running" | "completed" | "error" | "waiting";
type RunningSubState = "thinking" | "responding" | "tool" | "command" | "reading" | "writing";
type ThemeMode = "light" | "dark" | "system";
type SizeMode = "small" | "medium" | "large";
type ListenMode = "auto" | "fixed";
type ThreadStatus = "running" | "completed" | "error" | "waiting" | "interrupted" | "unknown";
type SoundId =
  | "none"
  | "beep"
  | "chime"
  | "ding"
  | "chord"
  | "running_pro"
  | "completed_pro"
  | "error_pro"
  | "waiting_pro"
  | "aborted_pro";

interface StateMeta {
  id: AssistantState;
  label: string;
  color: string;
  glowColor: string;
  icon: string;
  animation: "none" | "flowing" | "glow" | "pulse-fast" | "breathe";
}

interface RunningSubStateMeta {
  id: RunningSubState;
  label: string;
  icon: string;
}

interface SettingsState {
  schemaVersion: number;
  theme: ThemeMode;
  sizeMode: SizeMode;
  opacity: number;
  edgeGlow: boolean;
  sound: boolean;
  autoStart: boolean;
  soundVolume: number;
  soundByState: Record<AssistantState, SoundId>;
  listenMode: ListenMode;
  listenTarget: string;
  selectedThreadIds: string[];
  codexDataDir: string;
}

interface EdgeGlowPayload {
  state: AssistantState;
  color: string;
  persistent: boolean;
}

interface CodexThreadSummary {
  id: string;
  title: string;
  cwd: string;
  updatedAt: string;
  updatedAtMs: number;
  preview: string;
  status: ThreadStatus;
}

interface WatchProjectGroup {
  key: string;
  name: string;
  path: string;
  latestAtMs: number;
  threads: CodexThreadSummary[];
}

interface CodexDataDirStatus {
  path: string;
  source: string;
  stateDb: boolean;
  logsDb: boolean;
  sessionIndex: boolean;
  usable: boolean;
}

interface StoredFloatPosition {
  x: number;
  y: number;
}

const appWindow = getCurrentWindow();
const SETTINGS_SCHEMA_VERSION = 3;
const STORAGE_KEY = "codex-status-float-settings";
const FLOAT_POSITION_KEY = "codex-status-float-position";
const WATCH_PROJECT_STATE_KEY = "codex-status-float-watch-project-state";
const AUTO_START_AVAILABLE = !((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV ?? false);
const WATCH_LIST_BLUR_CLOSE_KEY = "codex-status-float-watch-blur-close-at";
const WATCH_LIST_BLUR_SUPPRESS_MS = 700;
const WATCH_LIST_DRAG_GUARD_CLEAR_MS = 700;
const QUICK_MENU_BLUR_CLOSE_KEY = "codex-status-float-menu-blur-close-at";
const QUICK_MENU_BLUR_SUPPRESS_MS = 500;
const WATCH_PROJECT_VISIBLE_LIMIT = 5;
const TRANSIENT_COMPLETED_VISUAL_MS = 1200;
const FLOAT_CURSOR_HIT_PADDING = 4;
const FLOAT_CURSOR_WATCH_INTERVAL = 45;
const FLOAT_POSITION_CHECK_INTERVAL = 5000;
const FLOAT_POSITION_CORRECTION_DELAY = 260;
const QUICK_MENU_SIZE = {
  width: 252,
  height: 340,
};
const SETTINGS_WINDOW_SIZE = {
  width: 568,
  height: 720,
};
const WATCH_LIST_SIZE = {
  width: 480,
  height: 640,
};
const EDGE_GLOW_DURATION = 5200;
const EDGE_GLOW_CLEAR_DURATION = 520;
const soundStateOrder: AssistantState[] = ["running", "completed", "error", "waiting"];
const threadStatusLabels: Record<ThreadStatus, string> = {
  running: "运行中",
  completed: "已完成",
  error: "错误",
  waiting: "等待用户",
  interrupted: "已中止",
  unknown: "未更新",
};

const soundLibrary: Array<{ id: SoundId; label: string }> = [
  { id: "beep", label: "提示 (Beep)" },
  { id: "chime", label: "和弦 (Chime)" },
  { id: "ding", label: "清脆 (Ding)" },
  { id: "chord", label: "低沉 (Chord)" },
  { id: "running_pro", label: "运行 (Running)" },
  { id: "completed_pro", label: "完成 (Completed)" },
  { id: "error_pro", label: "错误 (Error)" },
  { id: "waiting_pro", label: "等待 (Waiting)" },
  { id: "aborted_pro", label: "中止 (Aborted)" },
];

const icons = {
  star: `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M9 4.5a.75.75 0 0 1 .721.544l.813 2.846a3.75 3.75 0 0 0 2.576 2.576l2.846.813a.75.75 0 0 1 0 1.442l-2.846.813a3.75 3.75 0 0 0-2.576 2.576l-.813 2.846a.75.75 0 0 1-1.442 0l-.813-2.846a3.75 3.75 0 0 0-2.576-2.576l-2.846-.813a.75.75 0 0 1 0-1.442l2.846-.813A3.75 3.75 0 0 0 7.466 7.89l.813-2.846A.75.75 0 0 1 9 4.5ZM18 1.5a.75.75 0 0 1 .728.568l.258 1.036c.236.94.97 1.674 1.91 1.91l1.036.258a.75.75 0 0 1 0 1.456l-1.036.258c-.94.236-1.674.97-1.91 1.91l-.258 1.036a.75.75 0 0 1-1.456 0l-.258-1.036a2.625 2.625 0 0 0-1.91-1.91l-1.036-.258a.75.75 0 0 1 0-1.456l1.036-.258a2.625 2.625 0 0 0 1.91-1.91l.258-1.036A.75.75 0 0 1 18 1.5ZM16.5 15a.75.75 0 0 1 .712.513l.394 1.183c.15.447.5.799.948.948l1.183.395a.75.75 0 0 1 0 1.422l-1.183.395c-.447.15-.799.5-.948.948l-.395 1.183a.75.75 0 0 1-1.422 0l-.395-1.183a1.5 1.5 0 0 0-.948-.948l-1.183-.395a.75.75 0 0 1 0-1.422l1.183-.395c.447-.15.799-.5.948-.948l.395-1.183A.75.75 0 0 1 16.5 15Z"/>
    </svg>
  `,
  bolt: `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M14.615 1.595a.75.75 0 0 1 .359.852L12.982 9.75h7.268a.75.75 0 0 1 .548 1.262l-10.5 11.25a.75.75 0 0 1-1.272-.71l1.992-7.302H3.75a.75.75 0 0 1-.548-1.262l10.5-11.25a.75.75 0 0 1 .913-.143Z"/>
    </svg>
  `,
  message: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M5 5.5h14a2 2 0 0 1 2 2v7.4a2 2 0 0 1-2 2H9.4L5.6 20a.55.55 0 0 1-.9-.42V16.9A2 2 0 0 1 3 14.9V7.5a2 2 0 0 1 2-2Z" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/>
      <path d="M8 10h8M8 13h5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
    </svg>
  `,
  wrench: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M14.7 5.3a5.2 5.2 0 0 0 5.9 6.8l-8.5 8.5a2.5 2.5 0 0 1-3.5-3.5l8.5-8.5a5.2 5.2 0 0 0-6.8-5.9l2.7 2.7-1.6 1.6-2.7-2.7Z" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `,
  terminal: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" stroke="currentColor" stroke-width="2.3"/>
      <path d="m7 10 3 2.5L7 15M12 15h5" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `,
  fileSearch: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6 3h7l5 5v5.2a5.2 5.2 0 0 0-8.6 4H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/>
      <path d="M13 3v5h5" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/>
      <circle cx="14.5" cy="16.5" r="3.2" stroke="currentColor" stroke-width="2.2"/>
      <path d="m17 19 2.3 2.3" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
    </svg>
  `,
  edit: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 20h4.6L19.4 9.2a2.3 2.3 0 0 0 0-3.2L18 4.6a2.3 2.3 0 0 0-3.2 0L4 15.4V20Z" stroke="currentColor" stroke-width="2.25" stroke-linejoin="round"/>
      <path d="m13.5 5.9 4.6 4.6" stroke="currentColor" stroke-width="2.25" stroke-linecap="round"/>
    </svg>
  `,
  check: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M20 6 9 17l-5-5" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `,
  exclamation: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 4v10" stroke="currentColor" stroke-width="5" stroke-linecap="round"/>
      <path d="M12 20h.01" stroke="currentColor" stroke-width="5" stroke-linecap="round"/>
    </svg>
  `,
  hourglass: `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M7 2.75A1.75 1.75 0 0 0 5.25 4.5v.35c0 2.44 1.16 4.72 3.12 6.15l1.38 1-1.38 1a7.58 7.58 0 0 0-3.12 6.15v.35c0 .97.78 1.75 1.75 1.75h10a1.75 1.75 0 0 0 1.75-1.75v-.35c0-2.44-1.16-4.72-3.12-6.15l-1.38-1 1.38-1a7.58 7.58 0 0 0 3.12-6.15V4.5A1.75 1.75 0 0 0 17 2.75H7Zm.25 2.1v-.1h9.5v.1a5.58 5.58 0 0 1-2.3 4.53L12 11.16 9.55 9.38a5.58 5.58 0 0 1-2.3-4.53Zm2.3 9.77L12 12.84l2.45 1.78a5.58 5.58 0 0 1 2.3 4.53v.1h-9.5v-.1a5.58 5.58 0 0 1 2.3-4.53Z"/>
      <path fill="currentColor" d="M10 17.5h4l-2-1.55-2 1.55Z"/>
    </svg>
  `,
  settings: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.09a2 2 0 0 1-1-1.74v-.51a2 2 0 0 1 1-1.72l.15-.1a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="2.2"/>
    </svg>
  `,
  volume2: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M11 5 6 9H2v6h4l5 4V5Z" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/>
      <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
    </svg>
  `,
  volumeX: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M11 5 6 9H2v6h4l5 4V5Z" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/>
      <path d="m22 9-6 6M16 9l6 6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
    </svg>
  `,
  monitor: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="4" width="18" height="12" rx="2" stroke="currentColor" stroke-width="2.2"/>
      <path d="M8 20h8M12 16v4" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
    </svg>
  `,
  moon: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M20.9 14.7A8.5 8.5 0 0 1 9.3 3.1 8.7 8.7 0 1 0 20.9 14.7Z" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/>
    </svg>
  `,
  sun: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="4" stroke="currentColor" stroke-width="2.2"/>
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
    </svg>
  `,
  x: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M18 6 6 18M6 6l12 12" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
    </svg>
  `,
  tray: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 7h16l-1.2 11.2A2 2 0 0 1 16.82 20H7.18a2 2 0 0 1-1.98-1.8L4 7Z" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/>
      <path d="M8 7V5.5A1.5 1.5 0 0 1 9.5 4h5A1.5 1.5 0 0 1 16 5.5V7M9 11h6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
    </svg>
  `,
  listFilter: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M3 6h18M7 12h10M10 18h4" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/>
    </svg>
  `,
  radio: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="8" stroke="currentColor" stroke-width="2.3"/>
      <circle cx="12" cy="12" r="3.4" fill="currentColor"/>
    </svg>
  `,
  folder: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M3.5 6.8A2.3 2.3 0 0 1 5.8 4.5h4l2 2h6.4a2.3 2.3 0 0 1 2.3 2.3v8.4a2.3 2.3 0 0 1-2.3 2.3H5.8a2.3 2.3 0 0 1-2.3-2.3V6.8Z" fill="currentColor" opacity=".2"/>
      <path d="M3.5 6.8A2.3 2.3 0 0 1 5.8 4.5h4l2 2h6.4a2.3 2.3 0 0 1 2.3 2.3v8.4a2.3 2.3 0 0 1-2.3 2.3H5.8a2.3 2.3 0 0 1-2.3-2.3V6.8Z" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round"/>
    </svg>
  `,
  folderOpen: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M3.5 9.5h17l-1.7 8.1a2.3 2.3 0 0 1-2.25 1.9H5.75a2.3 2.3 0 0 1-2.25-2.8V9.5Z" fill="currentColor" opacity=".2"/>
      <path d="M3.5 9.5V6.8A2.3 2.3 0 0 1 5.8 4.5h4l2 2h5.4a2.3 2.3 0 0 1 2.3 2.3v.7M3.5 9.5h17l-1.7 8.1a2.3 2.3 0 0 1-2.25 1.9H5.75a2.3 2.3 0 0 1-2.25-2.8V9.5Z" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round"/>
    </svg>
  `,
  chevronDown: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="m6 9 6 6 6-6" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `,
  chevronsDown: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="m7 6 5 5 5-5M7 13l5 5 5-5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `,
  chevronsUp: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="m7 18 5-5 5 5M7 11l5-5 5 5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `,
  square: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="3" stroke="currentColor" stroke-width="2.3"/>
    </svg>
  `,
  checkSquare: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="3" fill="currentColor"/>
      <path d="m8 12 2.8 2.8L16.5 9" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `,
  rotateCcw: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M3 7v5h5M3.5 12a8.5 8.5 0 1 0 2.5-6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `,
  minimize2: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="m14 10 6-6M20 4h-5M20 4v5M10 14l-6 6M4 20h5M4 20v-5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `,
  play: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M8 5.8v12.4a1.2 1.2 0 0 0 1.86 1l9.2-6.2a1.2 1.2 0 0 0 0-2L9.86 4.8A1.2 1.2 0 0 0 8 5.8Z" fill="currentColor"/>
    </svg>
  `,
  power: `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 2v10M18.4 5.6a9 9 0 1 1-12.8 0" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/>
    </svg>
  `,
};

const STATES: Record<AssistantState, StateMeta> = {
  idle: {
    id: "idle",
    label: "系统空闲",
    color: "#94a3b8",
    glowColor: "rgba(148, 163, 184, 0)",
    icon: icons.star,
    animation: "none",
  },
  running: {
    id: "running",
    label: "正在处理",
    color: "#3b82f6",
    glowColor: "rgba(59, 130, 246, 0.4)",
    icon: icons.bolt,
    animation: "flowing",
  },
  completed: {
    id: "completed",
    label: "任务完成",
    color: "#10b981",
    glowColor: "rgba(16, 185, 129, 0.4)",
    icon: icons.check,
    animation: "glow",
  },
  error: {
    id: "error",
    label: "发生错误",
    color: "#f43f5e",
    glowColor: "rgba(244, 63, 94, 0.4)",
    icon: icons.exclamation,
    animation: "pulse-fast",
  },
  waiting: {
    id: "waiting",
    label: "等待确认",
    color: "#f59e0b",
    glowColor: "rgba(245, 158, 11, 0.4)",
    icon: icons.hourglass,
    animation: "breathe",
  },
};

const RUNNING_SUB_STATES: Record<RunningSubState, RunningSubStateMeta> = {
  thinking: {
    id: "thinking",
    label: "思考中",
    icon: icons.bolt,
  },
  responding: {
    id: "responding",
    label: "输出中",
    icon: icons.message,
  },
  tool: {
    id: "tool",
    label: "调用工具",
    icon: icons.wrench,
  },
  command: {
    id: "command",
    label: "执行命令",
    icon: icons.terminal,
  },
  reading: {
    id: "reading",
    label: "读取上下文",
    icon: icons.fileSearch,
  },
  writing: {
    id: "writing",
    label: "写入修改",
    icon: icons.edit,
  },
};

const sizeByMode: Record<SizeMode, number> = {
  small: 52,
  medium: 60,
  large: 72,
};

const defaultSettings: SettingsState = {
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  theme: "system",
  sizeMode: "medium",
  opacity: 0.85,
  edgeGlow: true,
  sound: true,
  autoStart: false,
  soundVolume: 100,
  soundByState: {
    idle: "none",
    running: "none",
    completed: "completed_pro",
    error: "error_pro",
    waiting: "waiting_pro",
  },
  listenMode: "auto",
  listenTarget: "当前最近活动对话",
  selectedThreadIds: [],
  codexDataDir: "",
};

let settings = loadSettings();
const initialWatchProjectState = loadWatchProjectState();
let currentState: AssistantState = "idle";
let currentRunningSubState: RunningSubState = "thinking";
let edgeGlowTimer: number | undefined;
let edgeGlowClearTimer: number | undefined;
let edgeGlowMode: "flash" | "persistent" | null = null;
let watchThreads: CodexThreadSummary[] = [];
let watchListLoading = false;
let watchListError = "";
let collapsedProjectKeys = new Set<string>(initialWatchProjectState.collapsed);
let expandedProjectKeys = new Set<string>(initialWatchProjectState.expanded);
let suppressNextFloatMoveSave = false;
let floatMoveSaveTimer: number | undefined;
let floatPositionCorrectionTimer: number | undefined;
let floatPositionCheckInterval: number | undefined;
let floatCursorWatchInterval: number | undefined;
let floatClickTimer: number | undefined;
let floatCursorHitTestBusy = false;
let floatIgnoresCursorEvents = false;
let watchListBlurClosedAt = 0;
let quickMenuBlurClosedAt = 0;
let watchListDragActive = false;
let watchListDragResetTimer: number | undefined;
let openSoundMenuState: AssistantState | null = null;
let tooltipElement: HTMLDivElement | null = null;
let transientVisualState: AssistantState | null = null;
let transientVisualTimer: number | undefined;
let codexDataDirStatus: CodexDataDirStatus | null = null;
let codexDataDirCandidates: CodexDataDirStatus[] = [];
let codexDataDirMessage = "";
let codexDataDirBusy = false;

function loadSettings(): SettingsState {
  const raw = localStorage.getItem(STORAGE_KEY);

  if (!raw) {
    return { ...defaultSettings };
  }

  try {
    const parsed = JSON.parse(raw) as Partial<SettingsState>;
    const shouldMigrateRunningSound = parsed.schemaVersion !== SETTINGS_SCHEMA_VERSION && parsed.soundByState?.running === "running_pro";
    const soundByState = {
      ...defaultSettings.soundByState,
      ...(parsed.soundByState ?? {}),
      ...(shouldMigrateRunningSound ? { running: "none" as SoundId } : {}),
    };

    return {
      ...defaultSettings,
      ...parsed,
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      autoStart: AUTO_START_AVAILABLE && parsed.autoStart === true,
      soundVolume: normalizeSoundVolume(parsed.soundVolume),
      soundByState: {
        idle: normalizeSoundId(soundByState.idle, defaultSettings.soundByState.idle),
        running: normalizeSoundId(soundByState.running, defaultSettings.soundByState.running),
        completed: normalizeSoundId(soundByState.completed, defaultSettings.soundByState.completed),
        error: normalizeSoundId(soundByState.error, defaultSettings.soundByState.error),
        waiting: normalizeSoundId(soundByState.waiting, defaultSettings.soundByState.waiting),
      },
      selectedThreadIds: parsed.selectedThreadIds ?? defaultSettings.selectedThreadIds,
      codexDataDir: normalizeCodexDataDirSetting(parsed.codexDataDir),
    };
  } catch {
    return { ...defaultSettings };
  }
}

function normalizeCodexDataDirSetting(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeSoundId(value: unknown, fallback: SoundId): SoundId {
  if (value === "success_pro") {
    return "completed_pro";
  }

  if (value === "buzz") {
    return "error_pro";
  }

  return typeof value === "string" && isSoundId(value) ? value : fallback;
}

function isSoundId(value: string): value is SoundId {
  return (
    value === "none" ||
    value === "beep" ||
    value === "chime" ||
    value === "ding" ||
    value === "chord" ||
    value === "running_pro" ||
    value === "completed_pro" ||
    value === "error_pro" ||
    value === "waiting_pro" ||
    value === "aborted_pro"
  );
}

function normalizeSoundVolume(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? clampSoundVolume(value) : defaultSettings.soundVolume;
}

function clampSoundVolume(value: number): number {
  return Math.min(500, Math.max(1, Math.round(value)));
}

function loadWatchProjectState(): { collapsed: string[]; expanded: string[] } {
  const raw = localStorage.getItem(WATCH_PROJECT_STATE_KEY);

  if (!raw) {
    return { collapsed: [], expanded: [] };
  }

  try {
    const parsed = JSON.parse(raw) as Partial<{ collapsed: string[]; expanded: string[] }>;

    return {
      collapsed: Array.isArray(parsed.collapsed) ? parsed.collapsed.filter(Boolean) : [],
      expanded: Array.isArray(parsed.expanded) ? parsed.expanded.filter(Boolean) : [],
    };
  } catch {
    return { collapsed: [], expanded: [] };
  }
}

function saveWatchProjectState(): void {
  localStorage.setItem(
    WATCH_PROJECT_STATE_KEY,
    JSON.stringify({
      collapsed: Array.from(collapsedProjectKeys),
      expanded: Array.from(expandedProjectKeys),
    }),
  );
}

function saveSettings(nextSettings: SettingsState): void {
  settings = nextSettings;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  applyTheme();
  void syncStatusWatchConfig();

  for (const label of ["float", "settings", "watch-list", "quick-menu", "edge-glow"]) {
    if (appWindow.label !== label) {
      void appWindow.emitTo(label, "settings-updated", settings);
    }
  }
}

async function syncStatusWatchConfig(): Promise<void> {
  try {
    await invoke("configure_status_watch", {
      config: {
        listenMode: settings.listenMode,
        selectedThreadIds: settings.selectedThreadIds,
        codexDataDir: settings.codexDataDir || null,
      },
    });
  } catch (error) {
    console.error("Failed to sync status watch config", error);
  }
}

async function refreshAutoStartState(): Promise<void> {
  if (!AUTO_START_AVAILABLE) {
    if (settings.autoStart) {
      saveSettings({ ...settings, autoStart: false });
    }
    return;
  }

  try {
    const enabled = await isAutoStartEnabled();

    if (settings.autoStart !== enabled) {
      saveSettings({ ...settings, autoStart: enabled });
      if (appWindow.label === "settings") {
        renderSettings();
      }
    }
  } catch (error) {
    console.error("Failed to read autostart state", error);
  }
}

async function setAutoStartEnabled(enabled: boolean): Promise<void> {
  if (!AUTO_START_AVAILABLE) {
    return;
  }

  try {
    if (enabled) {
      await enableAutoStart();
    } else {
      await disableAutoStart();
    }
    saveSettings({ ...settings, autoStart: enabled });
    renderSettings();
  } catch (error) {
    console.error("Failed to update autostart state", error);
  }
}

async function detectAndApplyCodexDataDir(): Promise<void> {
  codexDataDirBusy = true;
  codexDataDirMessage = "正在检索 Codex 数据目录...";
  renderSettings();

  try {
    const candidates = await invoke<CodexDataDirStatus[]>("detect_codex_data_dirs");
    const usable = candidates.find((candidate) => candidate.usable) ?? null;
    codexDataDirCandidates = candidates;
    codexDataDirStatus = usable;

    if (usable) {
      codexDataDirMessage = "已自动选择可用目录。";
      saveSettings({ ...settings, codexDataDir: usable.path });
    } else {
      codexDataDirMessage = "未检索到可用目录，请手动选择或输入。";
    }
  } catch (error) {
    codexDataDirMessage = `自动检索失败：${String(error)}`;
  } finally {
    codexDataDirBusy = false;
    renderSettings();
  }
}

async function chooseCodexDataDir(): Promise<void> {
  try {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: "选择 Codex 数据目录",
    });

    if (typeof selected === "string") {
      await applyCodexDataDir(selected);
    }
  } catch (error) {
    codexDataDirMessage = `选择目录失败：${String(error)}`;
    renderSettings();
  }
}

async function applyCodexDataDir(path: string): Promise<void> {
  const nextPath = path.trim();
  codexDataDirBusy = true;
  codexDataDirMessage = nextPath ? "正在检查目录..." : "已恢复自动检测。";
  renderSettings();

  if (!nextPath) {
    codexDataDirStatus = null;
    codexDataDirCandidates = [];
    saveSettings({ ...settings, codexDataDir: "" });
    codexDataDirBusy = false;
    renderSettings();
    return;
  }

  try {
    const status = await invoke<CodexDataDirStatus>("validate_codex_data_dir", { path: nextPath });
    codexDataDirStatus = status;
    codexDataDirMessage = status.usable ? "目录可用，已保存。" : "目录缺少 state_5.sqlite，无法读取对话列表。";
    saveSettings({ ...settings, codexDataDir: status.path });
  } catch (error) {
    codexDataDirMessage = `目录检查失败：${String(error)}`;
    saveSettings({ ...settings, codexDataDir: nextPath });
  } finally {
    codexDataDirBusy = false;
    renderSettings();
  }
}

async function validateCurrentCodexDataDir(): Promise<void> {
  if (!settings.codexDataDir.trim()) {
    await detectAndApplyCodexDataDir();
    return;
  }

  await applyCodexDataDir(settings.codexDataDir);
}

function applyTheme(): void {
  document.documentElement.dataset.theme = settings.theme;
}

function applyStateVars(state: StateMeta): void {
  document.documentElement.style.setProperty("--state-color", state.color);
  document.documentElement.style.setProperty("--state-glow-color", state.glowColor);
  document.documentElement.style.setProperty("--ball-size", `${sizeByMode[settings.sizeMode]}px`);
  document.documentElement.style.setProperty("--ball-opacity", `${settings.opacity}`);
}

function setAssistantState(nextState: AssistantState): void {
  if (currentState === nextState) {
    return;
  }

  const previousState = currentState;
  currentState = nextState;

  if (nextState === "error") {
    clearTransientVisualState();
  }

  if (nextState === "running" && previousState !== "running") {
    currentRunningSubState = "thinking";
  }

  renderFloat();
  void triggerEdgeGlow(nextState);
  playNotificationSound(nextState);
}

function clearTransientVisualState(): void {
  if (transientVisualTimer) {
    window.clearTimeout(transientVisualTimer);
    transientVisualTimer = undefined;
  }

  transientVisualState = null;
}

function showThreadCompletedFeedback(): void {
  playNotificationSound("completed");
  void triggerEdgeGlow("completed");

  if (transientVisualTimer) {
    window.clearTimeout(transientVisualTimer);
  }

  transientVisualState = "completed";
  renderFloat();

  transientVisualTimer = window.setTimeout(() => {
    transientVisualState = null;
    transientVisualTimer = undefined;
    renderFloat();
  }, TRANSIENT_COMPLETED_VISUAL_MS);
}

function setRunningSubState(nextSubState: RunningSubState): void {
  if (currentRunningSubState === nextSubState) {
    return;
  }

  currentRunningSubState = nextSubState;

  if (currentState === "running") {
    renderFloat();
  }
}

function renderFloat(): void {
  const root = requireRoot();
  const visualState = transientVisualState ?? currentState;
  const state = STATES[visualState];
  const runningSubState = RUNNING_SUB_STATES[currentRunningSubState];
  const visibleIcon = visualState === "running" ? runningSubState.icon : state.icon;
  const visibleLabel = visualState === "running" ? `${state.label}：${runningSubState.label}` : state.label;

  applyStateVars(state);
  document.body.className = "view-float";

  root.innerHTML = `
    <main class="float-stage">
      <div
        id="float-ball"
        class="floating-ball state-${state.id} anim-${state.animation}"
        role="button"
        tabindex="0"
        data-tooltip="${visibleLabel}"
        aria-label="${visibleLabel}"
      >
        <span class="ball-core">
          <span class="state-icon">${visibleIcon}</span>
        </span>
      </div>
    </main>
  `;

  const ball = root.querySelector<HTMLElement>("#float-ball");
  ball?.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }

    void setFloatCursorPassthrough(false);
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    let dragStarted = false;

    const cleanup = () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };

    const scheduleIdleClick = () => {
      if (floatClickTimer) {
        window.clearTimeout(floatClickTimer);
      }

      floatClickTimer = window.setTimeout(() => {
        void toggleWatchListWindow();
      }, 160);
    };

    const handlePointerMove = (moveEvent: PointerEvent) => {
      if (dragStarted) {
        return;
      }

      const distance = Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY);

      if (distance <= 4) {
        return;
      }

      dragStarted = true;
      cleanup();
      void appWindow.startDragging().catch((error) => {
        console.error("Failed to start dragging floating window", error);
      });
    };

    const handlePointerUp = () => {
      cleanup();

      if (!dragStarted) {
        scheduleIdleClick();
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
  });
  ball?.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    void setFloatCursorPassthrough(false);
    void toggleQuickMenu("float");
  });
  ball?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      void openSettingsWindow();
    }
  });
  bindTooltips(root);
}

function renderSettings(): void {
  const root = requireRoot();
  applyTheme();
  document.body.className = "view-settings";
  const selectedCount = settings.selectedThreadIds.length;

  root.innerHTML = `
    <main class="settings-shell">
      <header class="settings-header">
        <div class="settings-title">
          ${icons.settings}
          <span>详细配置中心</span>
        </div>
        <button class="icon-button" data-action="hide-settings" aria-label="隐藏设置" data-tooltip="隐藏配置中心">
          ${icons.x}
        </button>
      </header>

      <section class="settings-body">
        <section class="settings-section">
          <h2>主题模式</h2>
          <div class="theme-grid">
            ${renderThemeCard("light", "浅色", icons.sun)}
            ${renderThemeCard("dark", "深色", icons.moon)}
            ${renderThemeCard("system", "跟随系统", icons.monitor)}
          </div>
        </section>

        <section class="settings-section">
          <h2>悬浮球</h2>
          <div class="settings-card">
            <div class="settings-inline-row">
              <span class="settings-row-title">尺寸选择</span>
              <div class="segmented">
                ${renderSegment("small", "小")}
                ${renderSegment("medium", "中")}
                ${renderSegment("large", "大")}
              </div>
            </div>
            <div>
              <div class="range-label">
                <label>空闲透明度</label>
                <span>${Math.round(settings.opacity * 100)}%</span>
              </div>
              <input class="range-control" data-action="opacity" type="range" min="0.2" max="1" step="0.05" value="${settings.opacity}" />
            </div>
            <button class="settings-link-button" data-action="reset-float-position" data-tooltip="把悬浮球移动回默认位置">
              <span>${icons.rotateCcw}</span>
              <span>默认位置重置</span>
            </button>
          </div>
        </section>

        <section class="settings-section">
          <h2>监听设置</h2>
          <div class="settings-card">
            <div class="settings-inline-row">
              <span class="settings-row-title">自动监听最近活动对话</span>
              ${renderSwitchControl("listen-mode", settings.listenMode === "auto")}
            </div>
            <div class="settings-inline-row">
              <span class="settings-row-title">固定监听指定对话</span>
              <span class="settings-count-badge">已选: ${selectedCount} 个</span>
            </div>
            <button class="settings-primary-button" data-action="open-watch-list" data-tooltip="打开对话列表并选择监听目标">
              <span>${icons.listFilter}</span>
              <span>打开监听对话中心</span>
            </button>
            ${renderCodexDataDirSettings()}
          </div>
        </section>

        <section class="settings-section">
          <h2>状态提示</h2>
          <div class="settings-card">
            ${renderSwitch("屏幕边缘提示开关", "", "edgeGlow", settings.edgeGlow)}
            ${renderSwitch("全局状态提示音开关", "", "sound", settings.sound)}
            <div class="volume-row">
              <div class="range-label">
                <label>提示音音量</label>
              </div>
              <div class="volume-control-line">
                <input class="range-control volume-range" data-action="sound-volume" type="range" min="1" max="500" step="5" value="${settings.soundVolume}" />
                <button class="volume-preview" data-action="preview-volume" aria-label="试听当前音量" data-tooltip="使用当前音量试听完成音">
                  ${icons.play}
                  <span>试听</span>
                </button>
              </div>
            </div>
          </div>
        </section>

        <section class="settings-section">
          <h2>提示音配置</h2>
          <div class="settings-card sound-card">
            ${renderSoundRows()}
          </div>
        </section>

        <section class="settings-section">
          <h2>应用操作</h2>
          <div class="settings-card">
            ${renderAutoStartSwitch()}
          </div>
          <div class="settings-action-grid">
            <button class="settings-secondary-button" data-action="hide-to-tray" data-tooltip="隐藏悬浮球，只保留托盘入口">
              <span>${icons.minimize2}</span>
              <span>收进托盘</span>
            </button>
            <button class="settings-danger-button" data-action="quit-app" data-tooltip="关闭悬浮球工具">
              <span>${icons.power}</span>
              <span>退出应用</span>
            </button>
          </div>
        </section>
      </section>
    </main>
  `;

  bindSettingsEvents();
  bindTooltips(root);
}

function renderWatchList(): void {
  const root = requireRoot();
  applyTheme();
  document.body.className = "view-watch-list";
  const selectedCount = settings.selectedThreadIds.length;
  const autoListen = settings.listenMode === "auto";

  root.innerHTML = `
    <main class="watch-shell">
      <header class="watch-header">
        <div class="watch-title">
          <span class="watch-title-badge">${icons.listFilter}</span>
          <span>对话监听中心</span>
        </div>
        <div class="watch-header-actions">
          <button class="watch-icon-button" data-watch-action="refresh" aria-label="刷新对话列表" data-tooltip="刷新对话列表">刷新</button>
          <button class="icon-button" data-watch-action="hide-watch-list" aria-label="隐藏监听列表" data-tooltip="隐藏监听中心">
            ${icons.x}
          </button>
        </div>
      </header>

      <section class="watch-toolbar">
        <div class="watch-toolbar-left">
          <button class="watch-auto-toggle ${autoListen ? "is-active" : ""}" data-watch-action="listen-mode-toggle" data-tooltip="${autoListen ? "切换为固定监听" : "切换为自动监听最近活动"}">
            <span>${icons.radio}</span>
            <span>自动监听活跃</span>
          </button>
          <span class="watch-count">已选: ${selectedCount}</span>
        </div>
        <div class="watch-toolbar-actions">
          <button class="watch-small-icon" data-watch-action="expand-all-projects" aria-label="全部展开" data-tooltip="全部展开">${icons.chevronsDown}</button>
          <button class="watch-small-icon" data-watch-action="collapse-all-projects" aria-label="全部折叠" data-tooltip="全部折叠">${icons.chevronsUp}</button>
        </div>
      </section>

      <section class="watch-body">
        ${renderWatchListBody()}
      </section>
    </main>
  `;

  bindWatchListEvents();
  bindTooltips(root);
}

function renderWatchListBody(): string {
  if (watchListLoading) {
    return `<div class="watch-empty">正在读取本地对话列表...</div>`;
  }

  if (watchListError) {
    return `
      <div class="watch-empty watch-error">
        <strong>读取失败</strong>
        <span>${escapeHtml(watchListError)}</span>
      </div>
    `;
  }

  if (watchThreads.length === 0) {
    return `<div class="watch-empty">没有读取到本地对话。</div>`;
  }

  const groups = groupWatchThreads(watchThreads);

  return `
    <div class="watch-list">
      ${groups.map(renderWatchProjectGroup).join("")}
    </div>
  `;
}

function groupWatchThreads(threads: CodexThreadSummary[]): WatchProjectGroup[] {
  const groupsByPath = new Map<string, WatchProjectGroup>();

  for (const thread of threads) {
    const projectPath = cleanProjectPath(thread.cwd);
    const key = projectPath || "__no_project__";
    const existing = groupsByPath.get(key);

    if (existing) {
      existing.threads.push(thread);
      existing.latestAtMs = Math.max(existing.latestAtMs, thread.updatedAtMs);
      continue;
    }

    groupsByPath.set(key, {
      key,
      name: getProjectName(projectPath),
      path: projectPath,
      latestAtMs: thread.updatedAtMs,
      threads: [thread],
    });
  }

  return Array.from(groupsByPath.values())
    .map((group) => ({
      ...group,
      threads: [...group.threads].sort((a, b) => b.updatedAtMs - a.updatedAtMs),
    }))
    .sort((a, b) => b.latestAtMs - a.latestAtMs);
}

function renderWatchProjectGroup(group: WatchProjectGroup): string {
  const latest = formatUpdatedAt(group.latestAtMs, "");
  const isCollapsed = collapsedProjectKeys.has(group.key);
  const isExpanded = expandedProjectKeys.has(group.key);
  const visibleThreads = isCollapsed ? [] : getVisibleProjectThreads(group);
  const hiddenCount = Math.max(0, group.threads.length - visibleThreads.length);

  return `
    <section class="watch-project ${isCollapsed ? "is-collapsed" : ""}" data-project-key="${escapeHtml(group.key)}">
      <button class="watch-project-header" data-watch-action="project-toggle" data-project-key="${escapeHtml(group.key)}" aria-expanded="${!isCollapsed}" data-tooltip="${escapeHtml(group.path || group.name)}">
        <span class="watch-project-left">
          <span class="watch-project-folder">${isCollapsed ? icons.folder : icons.folderOpen}</span>
          <span class="watch-project-name">${escapeHtml(group.name)}</span>
          <span class="watch-project-count">${group.threads.length}</span>
        </span>
        <span class="watch-project-right">
          <span class="watch-project-time">${escapeHtml(latest)}</span>
          <span class="watch-project-chevron ${isCollapsed ? "is-collapsed" : ""}">${icons.chevronDown}</span>
        </span>
      </button>
      ${
        isCollapsed
          ? ""
          : `
            <div class="watch-project-threads">
              <span class="watch-project-guide"></span>
              ${visibleThreads.map(renderWatchThreadRow).join("")}
            </div>
            ${renderProjectOverflowControl(group, isExpanded, hiddenCount)}
          `
      }
    </section>
  `;
}

function getVisibleProjectThreads(group: WatchProjectGroup): CodexThreadSummary[] {
  if (expandedProjectKeys.has(group.key) || group.threads.length <= WATCH_PROJECT_VISIBLE_LIMIT) {
    return group.threads;
  }

  const selectedThreadIds = new Set(settings.selectedThreadIds);
  const visibleThreads = group.threads.slice(0, WATCH_PROJECT_VISIBLE_LIMIT);
  const visibleIds = new Set(visibleThreads.map((thread) => thread.id));
  const selectedExtraThreads = group.threads.filter(
    (thread) => selectedThreadIds.has(thread.id) && !visibleIds.has(thread.id),
  );

  return [...visibleThreads, ...selectedExtraThreads];
}

function renderProjectOverflowControl(
  group: WatchProjectGroup,
  isExpanded: boolean,
  hiddenCount: number,
): string {
  if (group.threads.length <= WATCH_PROJECT_VISIBLE_LIMIT && !isExpanded) {
    return "";
  }

  if (!isExpanded && hiddenCount <= 0) {
    return "";
  }

  const label = isExpanded ? "收起到最近 5 个" : `展开剩余 ${hiddenCount} 个`;

  return `
    <button class="watch-project-more" data-watch-action="project-more" data-project-key="${escapeHtml(group.key)}">
      ${label}
    </button>
  `;
}

function renderWatchThreadRow(thread: CodexThreadSummary): string {
  const checked = settings.selectedThreadIds.includes(thread.id);
  const title = thread.title || "未命名对话";
  const time = formatUpdatedAt(thread.updatedAtMs, thread.updatedAt);
  const status = thread.status ?? "unknown";

  return `
    <label class="watch-row ${checked ? "is-selected" : ""}">
      <input class="watch-row-input" type="checkbox" data-watch-action="thread-toggle" data-thread-id="${escapeHtml(thread.id)}" ${checked ? "checked" : ""} />
      <span class="watch-check-icon">${checked ? icons.checkSquare : icons.square}</span>
      <span class="watch-row-main">
        <span class="watch-title-line">
          <span class="watch-row-title" data-tooltip="${escapeHtml(title)}">${escapeHtml(title)}</span>
          <span class="thread-status status-${status}">${threadStatusLabels[status]}</span>
        </span>
      </span>
      <span class="watch-row-time">${escapeHtml(time)}</span>
    </label>
  `;
}

function renderQuickMenu(): void {
  const root = requireRoot();
  applyTheme();
  document.body.className = "view-quick-menu";

  root.innerHTML = `
    <main class="quick-menu-shell">
      <section class="quick-menu-section">
        <button class="quick-menu-item" data-menu-action="open-watch-list" data-tooltip="打开监听对话中心">
          <span class="quick-menu-icon">${icons.message}</span>
          <span>打开监听对话中心</span>
        </button>
        <button class="quick-menu-item" data-menu-action="open-settings" data-tooltip="打开详细配置中心">
          <span class="quick-menu-icon">${icons.settings}</span>
          <span>打开配置</span>
        </button>
      </section>

      <div class="quick-divider"></div>

      <section class="quick-menu-section">
        <div class="quick-menu-control">
          <span>屏幕边缘提示</span>
          <button class="quick-toggle ${settings.edgeGlow ? "is-on" : ""}" data-menu-action="toggle-edge" data-tooltip="${settings.edgeGlow ? "关闭屏幕边缘提示" : "开启屏幕边缘提示"}">
            ${settings.edgeGlow ? "开启" : "关闭"}
          </button>
        </div>
        <div class="quick-menu-control">
          <span>悬浮球尺寸</span>
          <div class="quick-size-group" aria-label="悬浮球大小">
            ${renderQuickSizeButton("small", "小")}
            ${renderQuickSizeButton("medium", "中")}
            ${renderQuickSizeButton("large", "大")}
          </div>
        </div>
        <div class="quick-menu-control">
          <span>状态提示音</span>
          <button class="quick-toggle ${settings.sound ? "is-on" : ""}" data-menu-action="toggle-sound" data-tooltip="${settings.sound ? "关闭状态提示音" : "开启状态提示音"}">
            ${settings.sound ? "开启" : "关闭"}
          </button>
        </div>
      </section>

      <div class="quick-divider"></div>

      <section class="quick-menu-section">
        <button class="quick-menu-item" data-menu-action="hide-to-tray" data-tooltip="隐藏悬浮球，只保留托盘入口">
          <span class="quick-menu-icon">${icons.minimize2}</span>
          <span>收进托盘</span>
        </button>
        <button class="quick-menu-item is-danger" data-menu-action="quit-app" data-tooltip="关闭悬浮球工具">
          <span class="quick-menu-icon">${icons.power}</span>
          <span>退出应用</span>
        </button>
      </section>
    </main>
  `;

  bindQuickMenuEvents();
  bindTooltips(root);
}

function renderQuickSizeButton(sizeMode: SizeMode, label: string): string {
  return `
    <button class="quick-size ${settings.sizeMode === sizeMode ? "is-active" : ""}" data-menu-action="size" data-size="${sizeMode}" data-tooltip="悬浮球${label}尺寸">
      ${label}
    </button>
  `;
}

function renderThemeCard(theme: ThemeMode, label: string, icon: string): string {
  return `
    <button class="theme-card ${settings.theme === theme ? "is-active" : ""}" data-action="theme" data-theme="${theme}" data-tooltip="切换到${label}主题">
      ${icon}
      <span>${label}</span>
    </button>
  `;
}

function renderSegment(sizeMode: SizeMode, label: string): string {
  return `
    <button class="segment ${settings.sizeMode === sizeMode ? "is-active" : ""}" data-action="size" data-size="${sizeMode}" data-tooltip="悬浮球${label}尺寸">
      ${label}
    </button>
  `;
}

function renderSwitch(
  label: string,
  description: string,
  key: keyof Pick<SettingsState, "edgeGlow" | "sound">,
  active: boolean,
): string {
  return `
    <div class="switch-row">
      <div>
        <strong>${label}</strong>
        ${description ? `<p>${description}</p>` : ""}
      </div>
      <div class="switch-actions">
        <button class="switch ${active ? "is-on" : ""}" data-action="switch" data-key="${key}" aria-label="${label}" data-tooltip="${active ? "关闭" : "开启"}${label}">
          <span></span>
        </button>
      </div>
    </div>
  `;
}

function renderSwitchControl(action: string, active: boolean): string {
  return `
    <button class="switch ${active ? "is-on" : ""}" data-action="${action}" aria-label="切换监听模式" data-tooltip="${active ? "切换为固定监听" : "切换为自动监听最近活动"}">
      <span></span>
    </button>
  `;
}

function renderAutoStartSwitch(): string {
  const disabled = !AUTO_START_AVAILABLE;
  const description = disabled ? "开发环境不可开启，打包安装后可用。" : "打包安装后随系统启动自动运行。";

  return `
    <div class="switch-row">
      <div>
        <strong>开机自启</strong>
        <p>${description}</p>
      </div>
      <div class="switch-actions">
        <button
          class="switch ${settings.autoStart ? "is-on" : ""} ${disabled ? "is-disabled" : ""}"
          data-action="auto-start"
          aria-label="开机自启"
          aria-disabled="${disabled}"
          data-tooltip="${disabled ? "打包安装后才可以开启开机自启" : settings.autoStart ? "关闭开机自启" : "开启开机自启"}"
        >
          <span></span>
        </button>
      </div>
    </div>
  `;
}

function renderCodexDataDirSettings(): string {
  const status = codexDataDirStatus;
  const candidateRows = codexDataDirCandidates
    .slice(0, 4)
    .map(
      (candidate) => `
        <button
          class="codex-dir-candidate ${candidate.usable ? "is-usable" : ""}"
          data-action="use-codex-dir-candidate"
          data-path="${escapeHtml(candidate.path)}"
          data-tooltip="${escapeHtml(candidate.path)}"
        >
          <span>${escapeHtml(candidate.source)}</span>
          <span>${candidate.usable ? "可用" : "缺少状态库"}</span>
        </button>
      `,
    )
    .join("");

  return `
    <div class="codex-dir-block">
      <div class="codex-dir-header">
        <div>
          <strong>Codex 数据目录</strong>
          <p>用于读取对话列表、活动状态和对话命名。</p>
        </div>
        <span class="codex-dir-mode">${settings.codexDataDir ? "手动" : "自动"}</span>
      </div>
      <input
        class="settings-text-input"
        data-action="codex-data-dir-input"
        value="${escapeHtml(settings.codexDataDir)}"
        placeholder="自动检测，或填写包含 state_5.sqlite 的目录"
        spellcheck="false"
      />
      <div class="codex-dir-actions">
        <button class="settings-mini-button" data-action="detect-codex-data-dir" ${codexDataDirBusy ? "disabled" : ""}>自动检索</button>
        <button class="settings-mini-button" data-action="choose-codex-data-dir" ${codexDataDirBusy ? "disabled" : ""}>选择目录</button>
        <button class="settings-mini-button" data-action="validate-codex-data-dir" ${codexDataDirBusy ? "disabled" : ""}>测试读取</button>
      </div>
      ${renderCodexDataDirStatus(status)}
      ${codexDataDirMessage ? `<div class="codex-dir-message">${escapeHtml(codexDataDirMessage)}</div>` : ""}
      ${candidateRows ? `<div class="codex-dir-candidates">${candidateRows}</div>` : ""}
    </div>
  `;
}

function renderCodexDataDirStatus(status: CodexDataDirStatus | null): string {
  if (!status) {
    return "";
  }

  const items = [
    ["state_5.sqlite", status.stateDb],
    ["logs_2.sqlite", status.logsDb],
    ["session_index.jsonl", status.sessionIndex],
  ];

  return `
    <div class="codex-dir-status ${status.usable ? "is-usable" : "is-missing"}">
      <div class="codex-dir-status-path" data-tooltip="${escapeHtml(status.path)}">${escapeHtml(status.path)}</div>
      <div class="codex-dir-file-row">
        ${items
          .map(
            ([label, ok]) => `
              <span class="${ok ? "is-ok" : "is-missing"}">${ok ? "✓" : "!"} ${label}</span>
            `,
          )
          .join("")}
      </div>
    </div>
  `;
}

function renderSoundRows(): string {
  return soundStateOrder
    .map((stateId) => {
      const state = STATES[stateId];
      const selected = settings.soundByState[stateId] ?? defaultSettings.soundByState[stateId];
      const selectedLabel = getSoundLabel(selected);
      const open = openSoundMenuState === stateId;

      return `
        <div class="sound-row">
          <span class="sound-state">${state.label}提示音</span>
          <div class="sound-picker ${open ? "is-open" : ""}">
            <button
              class="sound-select-trigger"
              data-action="toggle-sound-menu"
              data-state="${stateId}"
              aria-label="${state.label}音效"
              aria-expanded="${open}"
              data-tooltip="选择${state.label}提示音"
            >
              <span>${selectedLabel}</span>
              <span class="sound-select-chevron">${icons.chevronDown}</span>
            </button>
            ${
              open
                ? `<div class="sound-options" role="listbox">
                    ${renderSoundOptions(stateId, selected)}
                  </div>`
                : ""
            }
          </div>
          <button class="sound-preview" data-action="preview-sound" data-state="${stateId}" aria-label="试听${state.label}音效" data-tooltip="试听${state.label}提示音">
            ${icons.play}
          </button>
        </div>
      `;
    })
    .join("");
}

function getSoundLabel(soundId: SoundId): string {
  if (soundId === "none") {
    return "不播放";
  }

  return soundLibrary.find((sound) => sound.id === soundId)?.label ?? "不播放";
}

function renderSoundOptions(stateId: AssistantState, selected: SoundId): string {
  return [
    { id: "none" as SoundId, label: "不播放" },
    ...soundLibrary.map((sound) => {
      return sound;
    }),
  ]
    .map((sound) => {
      return `
        <button
          class="sound-option ${selected === sound.id ? "is-selected" : ""}"
          data-action="sound-option"
          data-state="${stateId}"
          data-sound="${sound.id}"
          role="option"
          aria-selected="${selected === sound.id}"
        >
          <span>${sound.label}</span>
          ${selected === sound.id ? `<span class="sound-option-check">${icons.check}</span>` : ""}
        </button>
      `;
    })
    .join("");
}

function bindTooltips(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>("[data-tooltip]").forEach((element) => {
    element.addEventListener("pointerenter", () => showTooltip(element));
    element.addEventListener("focus", () => showTooltip(element));
    element.addEventListener("pointerleave", hideTooltip);
    element.addEventListener("blur", hideTooltip);
    element.addEventListener("pointerdown", hideTooltip);
  });
}

function showTooltip(target: HTMLElement): void {
  const text = target.dataset.tooltip?.trim();

  if (!text) {
    return;
  }

  hideTooltip();

  const tooltip = document.createElement("div");
  tooltip.className = "ui-tooltip";
  tooltip.textContent = text;
  document.body.appendChild(tooltip);
  tooltipElement = tooltip;

  window.requestAnimationFrame(() => {
    const targetRect = target.getBoundingClientRect();
    const tooltipRect = tooltip.getBoundingClientRect();
    const gap = 8;
    let top = targetRect.top - tooltipRect.height - gap;

    if (top < gap) {
      top = targetRect.bottom + gap;
    }

    const left = Math.min(
      Math.max(gap, targetRect.left + targetRect.width / 2 - tooltipRect.width / 2),
      window.innerWidth - tooltipRect.width - gap,
    );

    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
    tooltip.classList.add("is-visible");
  });
}

function hideTooltip(): void {
  tooltipElement?.remove();
  tooltipElement = null;
}

function bindSettingsEvents(): void {
  document.querySelector<HTMLElement>(".settings-header")?.addEventListener("pointerdown", (event) => {
    const target = event.target as HTMLElement;

    if (event.button === 0 && !target.closest("button")) {
      void appWindow.startDragging();
    }
  });

  document.querySelector<HTMLElement>(".settings-shell")?.addEventListener("pointerdown", (event) => {
    if (!openSoundMenuState) {
      return;
    }

    const target = event.target as HTMLElement;

    if (!target.closest(".sound-picker")) {
      openSoundMenuState = null;
      renderSettings();
    }
  });

  document.querySelectorAll<HTMLElement>("[data-action]").forEach((element) => {
    const action = element.dataset.action;

    if (action === "hide-settings") {
      element.addEventListener("click", () => {
        void appWindow.hide();
      });
    }

    if (action === "open-watch-list") {
      element.addEventListener("click", () => {
        void openWatchListWindow();
      });
    }

    if (action === "reset-float-position") {
      element.addEventListener("click", () => {
        void resetFloatPosition();
      });
    }

    if (action === "hide-to-tray") {
      element.addEventListener("click", () => {
        void hideFloatToTray();
      });
    }

    if (action === "quit-app") {
      element.addEventListener("click", () => {
        void invoke("quit_app");
      });
    }

    if (action === "listen-mode") {
      element.addEventListener("click", () => {
        saveSettings({
          ...settings,
          listenMode: settings.listenMode === "auto" ? "fixed" : "auto",
        });
        renderSettings();
      });
    }

    if (action === "theme") {
      element.addEventListener("click", () => {
        saveSettings({ ...settings, theme: element.dataset.theme as ThemeMode });
        renderSettings();
      });
    }

    if (action === "size") {
      element.addEventListener("click", () => {
        saveSettings({ ...settings, sizeMode: element.dataset.size as SizeMode });
        renderSettings();
      });
    }

    if (action === "switch") {
      element.addEventListener("click", () => {
        const key = element.dataset.key as keyof Pick<SettingsState, "edgeGlow" | "sound">;
        saveSettings({ ...settings, [key]: !settings[key] });
        renderSettings();
      });
    }

    if (action === "auto-start") {
      element.addEventListener("click", () => {
        if (!AUTO_START_AVAILABLE) {
          return;
        }

        void setAutoStartEnabled(!settings.autoStart);
      });
    }

    if (action === "toggle-sound-menu") {
      element.addEventListener("click", () => {
        const stateId = element.dataset.state as AssistantState;
        openSoundMenuState = openSoundMenuState === stateId ? null : stateId;
        renderSettings();
      });
    }

    if (action === "sound-option") {
      element.addEventListener("click", () => {
        const stateId = element.dataset.state as AssistantState;
        const soundId = normalizeSoundId(element.dataset.sound, defaultSettings.soundByState[stateId]);
        openSoundMenuState = null;
        saveSettings({
          ...settings,
          soundByState: {
            ...settings.soundByState,
            [stateId]: soundId,
          },
        });
        renderSettings();
      });
    }

    if (action === "preview-sound") {
      element.addEventListener("click", () => {
        const stateId = element.dataset.state as AssistantState;
        void playSoundById(settings.soundByState[stateId]);
      });
    }

    if (action === "preview-volume") {
      element.addEventListener("click", () => {
        void playSoundById(settings.soundByState.completed);
      });
    }

    if (action === "detect-codex-data-dir") {
      element.addEventListener("click", () => {
        void detectAndApplyCodexDataDir();
      });
    }

    if (action === "choose-codex-data-dir") {
      element.addEventListener("click", () => {
        void chooseCodexDataDir();
      });
    }

    if (action === "validate-codex-data-dir") {
      element.addEventListener("click", () => {
        void validateCurrentCodexDataDir();
      });
    }

    if (action === "use-codex-dir-candidate") {
      element.addEventListener("click", () => {
        const path = element.dataset.path;

        if (path) {
          void applyCodexDataDir(path);
        }
      });
    }
  });

  document.querySelector<HTMLInputElement>('[data-action="opacity"]')?.addEventListener("input", (event) => {
    const input = event.currentTarget as HTMLInputElement;
    saveSettings({ ...settings, opacity: Number(input.value) });
    renderSettings();
  });

  document.querySelector<HTMLInputElement>('[data-action="sound-volume"]')?.addEventListener("change", (event) => {
    const input = event.currentTarget as HTMLInputElement;
    saveSettings({ ...settings, soundVolume: clampSoundVolume(Number(input.value)) });
    renderSettings();
  });

  document.querySelectorAll<HTMLInputElement>('input[name="listen-mode"]').forEach((input) => {
    input.addEventListener("change", () => {
      saveSettings({ ...settings, listenMode: input.value as ListenMode });
      renderSettings();
    });
  });

  document.querySelector<HTMLInputElement>('[data-action="listen-target"]')?.addEventListener("input", (event) => {
    const input = event.currentTarget as HTMLInputElement;
    saveSettings({ ...settings, listenTarget: input.value });
  });

  document.querySelector<HTMLInputElement>('[data-action="codex-data-dir-input"]')?.addEventListener("change", (event) => {
    const input = event.currentTarget as HTMLInputElement;
    void applyCodexDataDir(input.value);
  });

  document.querySelector<HTMLInputElement>('[data-action="codex-data-dir-input"]')?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      (event.currentTarget as HTMLInputElement).blur();
    }
  });
}

function bindWatchListEvents(): void {
  document.querySelector<HTMLElement>(".watch-header")?.addEventListener("pointerdown", (event) => {
    const target = event.target as HTMLElement;

    if (event.button === 0 && !target.closest("button")) {
      void startWatchListDragging();
    }
  });

  document.querySelectorAll<HTMLElement>("[data-watch-action]").forEach((element) => {
    const action = element.dataset.watchAction;

    if (action === "hide-watch-list") {
      element.addEventListener("click", () => {
        void appWindow.hide();
      });
    }

    if (action === "refresh") {
      element.addEventListener("click", () => {
        void loadWatchThreads();
      });
    }

    if (action === "collapse-all-projects") {
      element.addEventListener("click", () => {
        const groups = groupWatchThreads(watchThreads);
        collapsedProjectKeys = new Set(groups.map((group) => group.key));
        saveWatchProjectState();
        renderWatchList();
      });
    }

    if (action === "expand-all-projects") {
      element.addEventListener("click", () => {
        collapsedProjectKeys.clear();
        saveWatchProjectState();
        renderWatchList();
      });
    }

    if (action === "project-toggle") {
      element.addEventListener("click", () => {
        const projectKey = element.dataset.projectKey;

        if (!projectKey) {
          return;
        }

        if (collapsedProjectKeys.has(projectKey)) {
          collapsedProjectKeys.delete(projectKey);
        } else {
          collapsedProjectKeys.add(projectKey);
        }

        saveWatchProjectState();
        renderWatchList();
      });
    }

    if (action === "project-more") {
      element.addEventListener("click", () => {
        const projectKey = element.dataset.projectKey;

        if (!projectKey) {
          return;
        }

        if (expandedProjectKeys.has(projectKey)) {
          expandedProjectKeys.delete(projectKey);
        } else {
          expandedProjectKeys.add(projectKey);
        }

        saveWatchProjectState();
        renderWatchList();
      });
    }

    if (action === "listen-mode-toggle") {
      element.addEventListener("click", () => {
        saveSettings({
          ...settings,
          listenMode: settings.listenMode === "auto" ? "fixed" : "auto",
        });
        renderWatchList();
      });
    }

    if (action === "thread-toggle") {
      element.addEventListener("change", () => {
        const checkbox = element as HTMLInputElement;
        const threadId = checkbox.dataset.threadId;

        if (!threadId) {
          return;
        }

        const selected = new Set(settings.selectedThreadIds);

        if (checkbox.checked) {
          selected.add(threadId);
        } else {
          selected.delete(threadId);
        }

        saveSettings({
          ...settings,
          listenMode: settings.listenMode === "auto" ? "fixed" : settings.listenMode,
          selectedThreadIds: Array.from(selected),
          listenTarget: selected.size === 0 ? "未选择对话" : `${selected.size} 个已选对话`,
        });
        renderWatchList();
      });
    }
  });
}

async function loadWatchThreads(): Promise<void> {
  watchListLoading = true;
  watchListError = "";
  renderWatchList();

  try {
    watchThreads = await invoke<CodexThreadSummary[]>("list_codex_threads", {
      limit: 100,
      codexDataDir: settings.codexDataDir || null,
    });
    watchListError = "";
  } catch (error) {
    watchThreads = [];
    watchListError = String(error);
  } finally {
    watchListLoading = false;
    renderWatchList();
  }
}

function bindQuickMenuEvents(): void {
  document.querySelectorAll<HTMLElement>("[data-menu-action]").forEach((element) => {
    const action = element.dataset.menuAction;

    if (action === "open-settings") {
      element.addEventListener("click", () => {
        void hideQuickMenu();
        void openSettingsWindow();
      });
    }

    if (action === "open-watch-list") {
      element.addEventListener("click", () => {
        void hideQuickMenu();
        void openWatchListWindow();
      });
    }

    if (action === "toggle-edge") {
      element.addEventListener("click", () => {
        saveSettings({ ...settings, edgeGlow: !settings.edgeGlow });
        renderQuickMenu();
      });
    }

    if (action === "toggle-sound") {
      element.addEventListener("click", () => {
        saveSettings({ ...settings, sound: !settings.sound });
        renderQuickMenu();
      });
    }

    if (action === "size") {
      element.addEventListener("click", () => {
        saveSettings({ ...settings, sizeMode: element.dataset.size as SizeMode });
        renderQuickMenu();
      });
    }

    if (action === "hide-to-tray") {
      element.addEventListener("click", () => {
        void hideFloatToTray();
      });
    }

    if (action === "quit-app") {
      element.addEventListener("click", () => {
        void invoke("quit_app");
      });
    }
  });
}

function bindQuickMenuWindowEvents(): void {
  window.addEventListener("blur", () => {
    markQuickMenuBlurClosed();
    window.setTimeout(() => {
      void appWindow.hide();
    }, 80);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      void appWindow.hide();
    }
  });
}

function markQuickMenuBlurClosed(): void {
  const closedAt = Date.now();
  localStorage.setItem(QUICK_MENU_BLUR_CLOSE_KEY, String(closedAt));
  void appWindow.emitTo("float", "quick-menu-blur-closed", closedAt);
}

function consumeRecentQuickMenuBlurClose(): boolean {
  const storedClosedAt = Number(localStorage.getItem(QUICK_MENU_BLUR_CLOSE_KEY) ?? "0");
  const closedAt = Math.max(quickMenuBlurClosedAt, Number.isFinite(storedClosedAt) ? storedClosedAt : 0);

  if (closedAt > 0 && Date.now() - closedAt <= QUICK_MENU_BLUR_SUPPRESS_MS) {
    quickMenuBlurClosedAt = 0;
    localStorage.removeItem(QUICK_MENU_BLUR_CLOSE_KEY);
    return true;
  }

  return false;
}

function beginWatchListDragGuard(): void {
  watchListDragActive = true;

  if (watchListDragResetTimer) {
    window.clearTimeout(watchListDragResetTimer);
  }
}

function scheduleWatchListDragGuardClear(delay = WATCH_LIST_DRAG_GUARD_CLEAR_MS): void {
  if (watchListDragResetTimer) {
    window.clearTimeout(watchListDragResetTimer);
  }

  watchListDragResetTimer = window.setTimeout(() => {
    watchListDragActive = false;
    watchListDragResetTimer = undefined;
  }, delay);
}

async function startWatchListDragging(): Promise<void> {
  beginWatchListDragGuard();

  try {
    await appWindow.startDragging();
  } catch (error) {
    console.error("Failed to start dragging watch list window", error);
  } finally {
    scheduleWatchListDragGuardClear();
  }
}

function bindWatchListWindowEvents(): void {
  window.addEventListener("blur", () => {
    if (watchListDragActive) {
      scheduleWatchListDragGuardClear();
      return;
    }

    markWatchListBlurClosed();
    window.setTimeout(() => {
      void appWindow.hide();
    }, 220);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      void appWindow.hide();
    }
  });
}

function markWatchListBlurClosed(): void {
  const closedAt = Date.now();
  localStorage.setItem(WATCH_LIST_BLUR_CLOSE_KEY, String(closedAt));
  void appWindow.emitTo("float", "watch-list-blur-closed", closedAt);
}

function consumeRecentWatchListBlurClose(): boolean {
  const storedClosedAt = Number(localStorage.getItem(WATCH_LIST_BLUR_CLOSE_KEY) ?? "0");
  const closedAt = Math.max(watchListBlurClosedAt, Number.isFinite(storedClosedAt) ? storedClosedAt : 0);

  if (closedAt > 0 && Date.now() - closedAt <= WATCH_LIST_BLUR_SUPPRESS_MS) {
    watchListBlurClosedAt = 0;
    localStorage.removeItem(WATCH_LIST_BLUR_CLOSE_KEY);
    return true;
  }

  return false;
}

async function openSettingsWindow(): Promise<void> {
  try {
    const settingsWindow = await Window.getByLabel("settings");

    if (!settingsWindow) {
      return;
    }

    await centerWindowOnPrimaryMonitor(settingsWindow, SETTINGS_WINDOW_SIZE);
    await settingsWindow.show();
    await settingsWindow.setFocus();
  } catch (error) {
    console.error("Failed to open settings window", error);
  }
}

async function openWatchListWindow(): Promise<void> {
  try {
    const watchWindow = await Window.getByLabel("watch-list");

    if (!watchWindow) {
      return;
    }

    await positionWindowNearFloat(watchWindow, WATCH_LIST_SIZE, 10);
    await watchWindow.show();
    await watchWindow.setFocus();
    await appWindow.emitTo("watch-list", "watch-list-refresh");
  } catch (error) {
    console.error("Failed to open watch list window", error);
  }
}

async function toggleWatchListWindow(): Promise<void> {
  try {
    if (consumeRecentWatchListBlurClose()) {
      return;
    }

    const watchWindow = await Window.getByLabel("watch-list");

    if (!watchWindow) {
      return;
    }

    if (await watchWindow.isVisible()) {
      await watchWindow.hide();
      return;
    }

    await openWatchListWindow();
  } catch (error) {
    console.error("Failed to toggle watch list window", error);
  }
}

async function centerWindowOnPrimaryMonitor(
  targetWindow: Window,
  size: { width: number; height: number },
): Promise<void> {
  const monitor = await primaryMonitor();

  if (!monitor) {
    await targetWindow.center();
    return;
  }

  const preferred = {
    x: monitor.position.x + Math.round((monitor.size.width - size.width) / 2),
    y: monitor.position.y + Math.round((monitor.size.height - size.height) / 2),
  };
  const safePosition = await clampPositionToScreens(preferred, size);

  await targetWindow.setPosition(new PhysicalPosition(safePosition.x, safePosition.y));
}

async function positionWindowNearFloat(
  targetWindow: Window,
  size: { width: number; height: number },
  gap: number,
): Promise<void> {
  const floatWindow = await Window.getByLabel("float");
  const anchorWindow = floatWindow ?? appWindow;
  const anchorPosition = await anchorWindow.outerPosition();
  const anchorSize = await anchorWindow.outerSize();
  const monitors = await availableMonitors();
  const primary = await primaryMonitor();

  if (monitors.length === 0 && !primary) {
    await targetWindow.center();
    return;
  }

  const monitor = chooseMonitorForPosition(anchorPosition, anchorSize, monitors, primary ?? monitors[0]);
  const margin = 12;
  const left = monitor.position.x;
  const top = monitor.position.y;
  const right = left + monitor.size.width;
  const bottom = top + monitor.size.height;
  let x = anchorPosition.x + anchorSize.width + gap;
  let y = anchorPosition.y + Math.round((anchorSize.height - size.height) / 2);

  if (x + size.width + margin > right) {
    x = anchorPosition.x - size.width - gap;
  }

  const minX = left + margin;
  const minY = top + margin;
  const maxX = Math.max(minX, right - size.width - margin);
  const maxY = Math.max(minY, bottom - size.height - margin);
  const safePosition = {
    x: Math.round(Math.min(Math.max(x, minX), maxX)),
    y: Math.round(Math.min(Math.max(y, minY), maxY)),
  };

  await targetWindow.setPosition(new PhysicalPosition(safePosition.x, safePosition.y));
}

async function positionWindowNearCursor(
  targetWindow: Window,
  size: { width: number; height: number },
): Promise<void> {
  const cursor = await cursorPosition();
  const monitors = await availableMonitors();
  const primary = await primaryMonitor();

  if (monitors.length === 0 && !primary) {
    await targetWindow.center();
    return;
  }

  const monitor = chooseMonitorForPosition(
    { x: Math.round(cursor.x), y: Math.round(cursor.y) },
    { width: 1, height: 1 },
    monitors,
    primary ?? monitors[0],
  );
  const margin = 12;
  const left = monitor.position.x;
  const top = monitor.position.y;
  const right = left + monitor.size.width;
  const bottom = top + monitor.size.height;
  let x = Math.round(cursor.x + 10);
  let y = Math.round(cursor.y + 10);

  if (x + size.width + margin > right) {
    x = Math.round(cursor.x - size.width - 10);
  }

  if (y + size.height + margin > bottom) {
    y = Math.round(cursor.y - size.height - 10);
  }

  const minX = left + margin;
  const minY = top + margin;
  const maxX = Math.max(minX, right - size.width - margin);
  const maxY = Math.max(minY, bottom - size.height - margin);

  await targetWindow.setPosition(
    new PhysicalPosition(
      Math.round(Math.min(Math.max(x, minX), maxX)),
      Math.round(Math.min(Math.max(y, minY), maxY)),
    ),
  );
}

async function openQuickMenu(anchor: "float" | "cursor" = "float"): Promise<void> {
  try {
    const menuWindow = await Window.getByLabel("quick-menu");

    if (!menuWindow) {
      return;
    }

    if (anchor === "cursor") {
      await positionWindowNearCursor(menuWindow, QUICK_MENU_SIZE);
    } else {
      await positionWindowNearFloat(menuWindow, QUICK_MENU_SIZE, 8);
    }

    await menuWindow.show();
    await menuWindow.setFocus();
  } catch (error) {
    console.error("Failed to open quick menu", error);
  }
}

async function toggleQuickMenu(anchor: "float" | "cursor" = "float"): Promise<void> {
  try {
    if (consumeRecentQuickMenuBlurClose()) {
      return;
    }

    const menuWindow = await Window.getByLabel("quick-menu");

    if (!menuWindow) {
      return;
    }

    if (await menuWindow.isVisible()) {
      await menuWindow.hide();
      return;
    }

    await openQuickMenu(anchor);
  } catch (error) {
    console.error("Failed to toggle quick menu", error);
  }
}

async function hideQuickMenu(): Promise<void> {
  try {
    if (appWindow.label === "quick-menu") {
      await appWindow.hide();
      return;
    }

    const menuWindow = await Window.getByLabel("quick-menu");
    await menuWindow?.hide();
  } catch (error) {
    console.error("Failed to hide quick menu", error);
  }
}

async function hideFloatToTray(): Promise<void> {
  try {
    const floatWindow = await Window.getByLabel("float");
    await floatWindow?.hide();
    await appWindow.hide();
  } catch (error) {
    console.error("Failed to hide floating window to tray", error);
  }
}

async function resetFloatPosition(): Promise<void> {
  try {
    const floatWindow = await Window.getByLabel("float");

    if (!floatWindow) {
      return;
    }

    const monitor = await primaryMonitor();
    const size = await floatWindow.outerSize();
    const visibleGeometry = getFloatVisibleGeometry(size);
    const preferred = monitor
      ? {
          x: monitor.position.x + monitor.size.width - visibleGeometry.size - 24 - visibleGeometry.offsetX,
          y: monitor.position.y + 96 - visibleGeometry.offsetY,
        }
      : { x: 50, y: 100 };
    const safePosition = await clampFloatPositionToScreens(preferred, size);

    saveStoredFloatPosition(safePosition);
    await floatWindow.setPosition(new PhysicalPosition(safePosition.x, safePosition.y));
    await floatWindow.show();
    await floatWindow.setFocus();
  } catch (error) {
    console.error("Failed to reset floating window position", error);
  }
}

function loadStoredFloatPosition(): StoredFloatPosition | null {
  const raw = localStorage.getItem(FLOAT_POSITION_KEY);

  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<StoredFloatPosition>;

    if (typeof parsed.x === "number" && typeof parsed.y === "number") {
      return { x: parsed.x, y: parsed.y };
    }
  } catch {
    return null;
  }

  return null;
}

function saveStoredFloatPosition(position: StoredFloatPosition): void {
  localStorage.setItem(FLOAT_POSITION_KEY, JSON.stringify(position));
}

function scheduleSaveFloatPosition(): void {
  if (suppressNextFloatMoveSave) {
    return;
  }

  if (floatMoveSaveTimer) {
    window.clearTimeout(floatMoveSaveTimer);
  }

  floatMoveSaveTimer = window.setTimeout(() => {
    void ensureFloatPositionInBounds();
  }, 220);
}

function scheduleFloatPositionCorrection(): void {
  if (appWindow.label !== "float") {
    return;
  }

  if (floatPositionCorrectionTimer) {
    window.clearTimeout(floatPositionCorrectionTimer);
  }

  floatPositionCorrectionTimer = window.setTimeout(() => {
    void ensureFloatPositionInBounds();
  }, FLOAT_POSITION_CORRECTION_DELAY);
}

async function ensureFloatPositionInBounds(): Promise<void> {
  if (appWindow.label !== "float") {
    return;
  }

  try {
    const currentPosition = await appWindow.outerPosition();
    const currentSize = await appWindow.outerSize();
    const safePosition = await clampFloatPositionToScreens(currentPosition, currentSize);

    if (safePosition.x !== currentPosition.x || safePosition.y !== currentPosition.y) {
      suppressNextFloatMoveSave = true;
      await appWindow.setPosition(new PhysicalPosition(safePosition.x, safePosition.y));
      window.setTimeout(() => {
        suppressNextFloatMoveSave = false;
      }, 260);
    }

    saveStoredFloatPosition(safePosition);
  } catch (error) {
    suppressNextFloatMoveSave = false;
    console.error("Failed to keep floating window in bounds", error);
  }
}

function startFloatPositionWatchdog(): void {
  if (appWindow.label !== "float" || floatPositionCheckInterval) {
    return;
  }

  floatPositionCheckInterval = window.setInterval(() => {
    void ensureFloatPositionInBounds();
  }, FLOAT_POSITION_CHECK_INTERVAL);
}

function startFloatCursorPassthroughWatchdog(): void {
  if (appWindow.label !== "float" || floatCursorWatchInterval) {
    return;
  }

  void updateFloatCursorPassthrough();
  floatCursorWatchInterval = window.setInterval(() => {
    void updateFloatCursorPassthrough();
  }, FLOAT_CURSOR_WATCH_INTERVAL);
}

async function updateFloatCursorPassthrough(): Promise<void> {
  if (floatCursorHitTestBusy) {
    return;
  }

  floatCursorHitTestBusy = true;

  try {
    if (!(await appWindow.isVisible())) {
      await setFloatCursorPassthrough(false);
      return;
    }

    const cursor = await cursorPosition();
    const windowPosition = await appWindow.outerPosition();
    const windowSize = await appWindow.outerSize();
    const geometry = getFloatVisibleGeometry(windowSize);
    const centerX = windowPosition.x + geometry.offsetX + geometry.size / 2;
    const centerY = windowPosition.y + geometry.offsetY + geometry.size / 2;
    const radius = geometry.size / 2 + FLOAT_CURSOR_HIT_PADDING;
    const dx = cursor.x - centerX;
    const dy = cursor.y - centerY;
    const isInsideBall = dx * dx + dy * dy <= radius * radius;

    await setFloatCursorPassthrough(!isInsideBall);
  } catch (error) {
    console.error("Failed to update floating window hit test", error);
  } finally {
    floatCursorHitTestBusy = false;
  }
}

async function setFloatCursorPassthrough(shouldIgnore: boolean): Promise<void> {
  if (floatIgnoresCursorEvents === shouldIgnore) {
    return;
  }

  try {
    if (shouldIgnore) {
      hideTooltip();
    }

    await appWindow.setIgnoreCursorEvents(shouldIgnore);
    floatIgnoresCursorEvents = shouldIgnore;
  } catch (error) {
    console.error("Failed to update floating window cursor passthrough", error);
  }
}

async function restoreFloatPosition(): Promise<void> {
  if (appWindow.label !== "float") {
    return;
  }

  try {
    await setFloatCursorPassthrough(false);
    const storedPosition = loadStoredFloatPosition();
    const currentPosition = await appWindow.outerPosition();
    const currentSize = await appWindow.outerSize();
    const preferred = storedPosition ?? currentPosition;
    const safePosition = await clampFloatPositionToScreens(preferred, currentSize);

    suppressNextFloatMoveSave = true;

    if (safePosition.x !== currentPosition.x || safePosition.y !== currentPosition.y) {
      await appWindow.setPosition(new PhysicalPosition(safePosition.x, safePosition.y));
    }

    saveStoredFloatPosition(safePosition);
    window.setTimeout(() => {
      suppressNextFloatMoveSave = false;
    }, 260);
  } catch (error) {
    suppressNextFloatMoveSave = false;
    console.error("Failed to restore floating window position", error);
  }
}

async function clampPositionToScreens(
  position: StoredFloatPosition,
  size: { width: number; height: number },
): Promise<StoredFloatPosition> {
  const monitors = await availableMonitors();
  const primary = await primaryMonitor();

  if (monitors.length === 0 && !primary) {
    return position;
  }

  const monitor = chooseMonitorForPosition(position, size, monitors, primary ?? monitors[0]);
  const margin = 12;
  const left = monitor.position.x;
  const top = monitor.position.y;
  const right = left + monitor.size.width;
  const bottom = top + monitor.size.height;
  const minX = left + margin;
  const minY = top + margin;
  const maxX = Math.max(minX, right - size.width - margin);
  const maxY = Math.max(minY, bottom - size.height - margin);

  return {
    x: Math.round(Math.min(Math.max(position.x, minX), maxX)),
    y: Math.round(Math.min(Math.max(position.y, minY), maxY)),
  };
}

async function clampFloatPositionToScreens(
  position: StoredFloatPosition,
  windowSize: { width: number; height: number },
): Promise<StoredFloatPosition> {
  const monitors = await availableMonitors();
  const primary = await primaryMonitor();

  if (monitors.length === 0 && !primary) {
    return position;
  }

  const geometry = getFloatVisibleGeometry(windowSize);
  const visiblePosition = {
    x: position.x + geometry.offsetX,
    y: position.y + geometry.offsetY,
  };
  const visibleSize = {
    width: geometry.size,
    height: geometry.size,
  };
  const monitor = chooseMonitorForPosition(visiblePosition, visibleSize, monitors, primary ?? monitors[0]);
  const left = monitor.position.x;
  const top = monitor.position.y;
  const right = left + monitor.size.width;
  const bottom = top + monitor.size.height;
  const safeVisibleX = Math.min(Math.max(visiblePosition.x, left), Math.max(left, right - geometry.size));
  const safeVisibleY = Math.min(Math.max(visiblePosition.y, top), Math.max(top, bottom - geometry.size));

  return {
    x: Math.round(safeVisibleX - geometry.offsetX),
    y: Math.round(safeVisibleY - geometry.offsetY),
  };
}

function getFloatVisibleGeometry(windowSize: { width: number; height: number }): {
  offsetX: number;
  offsetY: number;
  size: number;
} {
  const size = sizeByMode[settings.sizeMode];

  return {
    offsetX: Math.round((windowSize.width - size) / 2),
    offsetY: Math.round((windowSize.height - size) / 2),
    size,
  };
}

function chooseMonitorForPosition(
  position: StoredFloatPosition,
  size: { width: number; height: number },
  monitors: Monitor[],
  fallback: Monitor,
): Monitor {
  let bestMonitor = fallback;
  let bestOverlap = 0;

  for (const monitor of monitors) {
    const overlap = calculateOverlapArea(position, size, monitor);

    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      bestMonitor = monitor;
    }
  }

  return bestMonitor;
}

function calculateOverlapArea(
  position: StoredFloatPosition,
  size: { width: number; height: number },
  monitor: Monitor,
): number {
  const left = Math.max(position.x, monitor.position.x);
  const top = Math.max(position.y, monitor.position.y);
  const right = Math.min(position.x + size.width, monitor.position.x + monitor.size.width);
  const bottom = Math.min(position.y + size.height, monitor.position.y + monitor.size.height);

  return Math.max(0, right - left) * Math.max(0, bottom - top);
}

async function triggerEdgeGlow(state: AssistantState): Promise<void> {
  try {
    const edgeWindow = await Window.getByLabel("edge-glow");

    if (!edgeWindow) {
      return;
    }

    if (!settings.edgeGlow) {
      await appWindow.emitTo("edge-glow", "edge-glow-clear", true);
      return;
    }

    if (state === "idle" || state === "running") {
      await appWindow.emitTo("edge-glow", "edge-glow-clear", false);
      return;
    }

    const monitor = await primaryMonitor();

    if (!monitor) {
      return;
    }

    await edgeWindow.setIgnoreCursorEvents(true);
    await edgeWindow.setPosition(new PhysicalPosition(monitor.position.x, monitor.position.y));
    await edgeWindow.setSize(new PhysicalSize(monitor.size.width, monitor.size.height));
    await edgeWindow.show();
    await appWindow.emitTo("edge-glow", "edge-glow-trigger", {
      state,
      color: STATES[state].color,
      persistent: state === "error",
    } satisfies EdgeGlowPayload);
  } catch (error) {
    console.error("Failed to trigger edge glow", error);
  }
}

function renderEdgeGlow(payload: EdgeGlowPayload): void {
  const root = requireRoot();
  edgeGlowMode = payload.persistent ? "persistent" : "flash";
  document.body.className = `view-edge-glow ${payload.persistent ? "is-persistent" : "is-flash"}`;
  document.documentElement.style.setProperty("--edge-glow-color", payload.color);
  root.innerHTML = `
    <main class="edge-glow-shell edge-${payload.state}" aria-hidden="true"></main>
  `;

  if (edgeGlowTimer) {
    window.clearTimeout(edgeGlowTimer);
  }
  if (edgeGlowClearTimer) {
    window.clearTimeout(edgeGlowClearTimer);
    edgeGlowClearTimer = undefined;
  }

  if (!payload.persistent) {
    edgeGlowTimer = window.setTimeout(() => {
      edgeGlowMode = null;
      void appWindow.hide();
    }, EDGE_GLOW_DURATION);
  }
}

function clearEdgeGlow(force = false): void {
  const root = requireRoot();

  if (edgeGlowMode === "flash" && !force) {
    return;
  }

  if (edgeGlowTimer) {
    window.clearTimeout(edgeGlowTimer);
    edgeGlowTimer = undefined;
  }

  if (!root.firstElementChild) {
    edgeGlowMode = null;
    void appWindow.hide();
    return;
  }

  document.body.className = "view-edge-glow is-clearing";

  if (edgeGlowClearTimer) {
    window.clearTimeout(edgeGlowClearTimer);
  }

  edgeGlowClearTimer = window.setTimeout(() => {
    root.innerHTML = "";
    edgeGlowMode = null;
    edgeGlowClearTimer = undefined;
    void appWindow.hide();
  }, EDGE_GLOW_CLEAR_DURATION);
}

function bindEdgeGlowWindowEvents(): void {
  void appWindow.setIgnoreCursorEvents(true);
  void appWindow.listen<EdgeGlowPayload>("edge-glow-trigger", (event) => {
    renderEdgeGlow(event.payload);
  });
  void appWindow.listen<boolean>("edge-glow-clear", (event) => {
    clearEdgeGlow(event.payload === true);
  });
  void appWindow.listen<SettingsState>("settings-updated", (event) => {
    settings = event.payload;

    if (!settings.edgeGlow) {
      clearEdgeGlow(true);
    }
  });
}

function bindFloatWindowEvents(): void {
  void appWindow.onMoved(() => {
    scheduleSaveFloatPosition();
  });
  void appWindow.listen("float-restore-requested", () => {
    void restoreFloatPosition();
  });
  void appWindow.onResized(() => {
    scheduleFloatPositionCorrection();
  });
  void appWindow.listen("tray-menu-requested", () => {
    void toggleQuickMenu("cursor");
  });
  void appWindow.listen<number>("watch-list-blur-closed", (event) => {
    watchListBlurClosedAt = event.payload;
  });
  void appWindow.listen<number>("quick-menu-blur-closed", (event) => {
    quickMenuBlurClosedAt = event.payload;
  });
}

function playNotificationSound(type: AssistantState): void {
  if (!settings.sound) {
    return;
  }

  void playSoundById(settings.soundByState[type]);
}

function playSoundById(soundId: SoundId): void {
  if (soundId === "none") {
    return;
  }

  try {
    const volume = clampSoundVolume(settings.soundVolume) / 100;

    if (volume <= 0) {
      return;
    }

    const gain = (value: number) => value * volume;
    const AudioContextConstructor =
      window.AudioContext ?? (globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

    if (!AudioContextConstructor) {
      return;
    }

    const ctx = new AudioContextConstructor();
    const osc = ctx.createOscillator();
    const gainNode = ctx.createGain();
    const now = ctx.currentTime;

    if (ctx.state === "suspended") {
      void ctx.resume();
    }

    osc.connect(gainNode);
    gainNode.connect(ctx.destination);
    osc.addEventListener("ended", () => {
      void ctx.close();
    });

    const playSequencedTone = (frequencies: number[], oscillatorType: OscillatorType, duration: number): void => {
      osc.type = oscillatorType;
      frequencies.forEach((frequency, index) => {
        osc.frequency.setValueAtTime(frequency, now + index * 0.1);
      });
      gainNode.gain.setValueAtTime(0, now);
      gainNode.gain.linearRampToValueAtTime(gain(0.2), now + 0.05);
      gainNode.gain.exponentialRampToValueAtTime(gain(0.001), now + duration);
      osc.start(now);
      osc.stop(now + duration);
    };

    if (soundId === "chime") {
      osc.type = "sine";
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.setValueAtTime(659.25, now + 0.1);
      gainNode.gain.setValueAtTime(gain(0.1), now);
      gainNode.gain.exponentialRampToValueAtTime(gain(0.01), now + 0.4);
      osc.start(now);
      osc.stop(now + 0.4);
      return;
    }

    if (soundId === "ding") {
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, now);
      gainNode.gain.setValueAtTime(gain(0.1), now);
      gainNode.gain.exponentialRampToValueAtTime(gain(0.01), now + 0.5);
      osc.start(now);
      osc.stop(now + 0.5);
      return;
    }

    if (soundId === "beep") {
      osc.type = "square";
      osc.frequency.setValueAtTime(440, now);
      gainNode.gain.setValueAtTime(gain(0.05), now);
      gainNode.gain.exponentialRampToValueAtTime(gain(0.01), now + 0.2);
      osc.start(now);
      osc.stop(now + 0.2);
      return;
    }

    if (soundId === "chord") {
      osc.type = "triangle";
      osc.frequency.setValueAtTime(220, now);
      gainNode.gain.setValueAtTime(gain(0.1), now);
      gainNode.gain.linearRampToValueAtTime(0, now + 0.4);
      osc.start(now);
      osc.stop(now + 0.4);
      return;
    }

    if (soundId === "running_pro") {
      playSequencedTone([440, 554], "sine", 0.6);
      return;
    }

    if (soundId === "completed_pro") {
      playSequencedTone([523, 659, 783, 1046], "triangle", 1);
      return;
    }

    if (soundId === "error_pro") {
      playSequencedTone([440, 415], "triangle", 0.8);
      return;
    }

    if (soundId === "waiting_pro") {
      playSequencedTone([659], "sine", 1.5);
      return;
    }

    if (soundId === "aborted_pro") {
      playSequencedTone([523, 392], "sine", 0.7);
    }
  } catch (error) {
    console.warn("当前环境不支持 Web Audio API", error);
  }
}

function requireRoot(): HTMLDivElement {
  const root = document.querySelector<HTMLDivElement>("#app");

  if (!root) {
    throw new Error("Missing #app root");
  }

  return root;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    const replacements: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;",
    };

    return replacements[char];
  });
}

function formatUpdatedAt(updatedAtMs: number, fallback: string): string {
  if (updatedAtMs > 0) {
    return new Date(updatedAtMs).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  return fallback || "未知时间";
}

function cleanProjectPath(cwd: string): string {
  return (cwd || "").replace(/^\\\\\?\\/, "").trim();
}

function getProjectName(projectPath: string): string {
  if (!projectPath) {
    return "无项目文件夹";
  }

  const parts = projectPath.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? projectPath;
}

applyTheme();
void syncStatusWatchConfig();

if (appWindow.label === "settings") {
  void appWindow.listen<SettingsState>("settings-updated", (event) => {
    settings = event.payload;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    applyTheme();
    renderSettings();
  });
  renderSettings();
  void refreshAutoStartState();
} else if (appWindow.label === "quick-menu") {
  void appWindow.listen<SettingsState>("settings-updated", (event) => {
    settings = event.payload;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    applyTheme();
    renderQuickMenu();
  });
  bindQuickMenuWindowEvents();
  renderQuickMenu();
} else if (appWindow.label === "watch-list") {
  void appWindow.listen<SettingsState>("settings-updated", (event) => {
    const previousCodexDataDir = settings.codexDataDir;
    settings = event.payload;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    applyTheme();
    renderWatchList();
    if (previousCodexDataDir !== settings.codexDataDir) {
      void loadWatchThreads();
    }
  });
  void appWindow.listen("watch-list-refresh", () => {
    void loadWatchThreads();
  });
  bindWatchListWindowEvents();
  renderWatchList();
  void loadWatchThreads();
} else if (appWindow.label === "edge-glow") {
  bindEdgeGlowWindowEvents();
} else {
  void appWindow.listen<AssistantState>("assistant-state-updated", (event) => {
    setAssistantState(event.payload);
  });
  void appWindow.listen<string>("assistant-thread-completed", () => {
    showThreadCompletedFeedback();
  });
  void appWindow.listen<RunningSubState>("assistant-running-substate-updated", (event) => {
    setRunningSubState(event.payload);
  });
  void appWindow.listen<SettingsState>("settings-updated", (event) => {
    settings = event.payload;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    applyTheme();
    renderFloat();
  });
  bindFloatWindowEvents();
  renderFloat();
  void restoreFloatPosition();
  startFloatPositionWatchdog();
  startFloatCursorPassthroughWatchdog();
}

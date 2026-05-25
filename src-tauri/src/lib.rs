use rusqlite::{params, types::ValueRef, Connection, OpenFlags, Row};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    env,
    fs::File,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    thread,
    time::Duration,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{
    image::Image,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, Runtime,
};

const STATUS_WATCH_INTERVAL: Duration = Duration::from_secs(2);
const STATUS_WATCH_THREAD_LIMIT: usize = 120;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct CodexThreadSummary {
    id: String,
    title: String,
    cwd: String,
    updated_at: String,
    updated_at_ms: i64,
    preview: String,
    status: InferredThreadStatus,
}

#[derive(Debug, Copy, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum InferredThreadStatus {
    Running,
    Completed,
    Error,
    Waiting,
    Interrupted,
    Unknown,
}

#[derive(Debug, Copy, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum AssistantState {
    Idle,
    Running,
    Completed,
    Error,
    Waiting,
}

#[derive(Debug, Copy, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum WatchListenMode {
    Auto,
    Fixed,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct WatchConfig {
    listen_mode: WatchListenMode,
    selected_thread_ids: Vec<String>,
    #[serde(default)]
    codex_data_dir: Option<String>,
}

impl Default for WatchConfig {
    fn default() -> Self {
        Self {
            listen_mode: WatchListenMode::Auto,
            selected_thread_ids: Vec::new(),
            codex_data_dir: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct CodexDataDirStatus {
    path: String,
    source: String,
    state_db: bool,
    logs_db: bool,
    session_index: bool,
    usable: bool,
}

#[derive(Clone)]
struct StatusWatcherState {
    config: Arc<Mutex<WatchConfig>>,
    last_state: Arc<Mutex<Option<AssistantState>>>,
    last_thread_statuses: Arc<Mutex<HashMap<String, InferredThreadStatus>>>,
}

impl Default for StatusWatcherState {
    fn default() -> Self {
        Self {
            config: Arc::new(Mutex::new(WatchConfig::default())),
            last_state: Arc::new(Mutex::new(None)),
            last_thread_statuses: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ThreadLogEvent {
    ts: i64,
    level: String,
    target: String,
    body: String,
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn configure_status_watch(
    state: tauri::State<'_, StatusWatcherState>,
    config: WatchConfig,
) -> Result<(), String> {
    let mut next_config = config;
    next_config
        .selected_thread_ids
        .retain(|thread_id| !thread_id.trim().is_empty());
    next_config.selected_thread_ids.sort();
    next_config.selected_thread_ids.dedup();
    next_config.codex_data_dir = normalize_codex_data_dir_string(next_config.codex_data_dir);

    let mut current_config = state
        .config
        .lock()
        .map_err(|_| "状态监听配置锁已损坏。".to_string())?;
    *current_config = next_config;

    Ok(())
}

#[tauri::command]
fn detect_codex_data_dirs() -> Vec<CodexDataDirStatus> {
    detect_codex_data_dir_candidates()
}

#[tauri::command]
fn validate_codex_data_dir(path: String) -> CodexDataDirStatus {
    inspect_codex_data_dir(Path::new(path.trim()), "manual")
}

fn show_window<R: Runtime>(app: &tauri::AppHandle<R>, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.show();
        let _ = window.set_focus();

        if label == "float" {
            let _ = window.emit("float-restore-requested", ());
        }
    }
}

fn user_home_dir() -> Result<PathBuf, String> {
    let home = env::var_os("USERPROFILE")
        .or_else(|| env::var_os("HOME"))
        .map(PathBuf::from)
        .ok_or_else(|| "无法定位用户目录，不能读取 Codex 本地日志。".to_string())?;

    Ok(home)
}

fn default_codex_data_dir() -> Result<PathBuf, String> {
    detect_codex_data_dir_candidates()
        .into_iter()
        .find(|candidate| candidate.usable)
        .map(|candidate| PathBuf::from(candidate.path))
        .or_else(|| user_home_dir().ok().map(|home| home.join(".codex")))
        .ok_or_else(|| "无法定位用户目录，不能读取 Codex 本地日志。".to_string())
}

fn normalize_codex_data_dir_string(path: Option<String>) -> Option<String> {
    let path = path?.trim().to_string();

    if path.is_empty() {
        return None;
    }

    Some(normalize_codex_data_dir(Path::new(&path)).display().to_string())
}

fn normalize_codex_data_dir(path: &Path) -> PathBuf {
    let candidate = if path.is_file() {
        path.parent().unwrap_or(path).to_path_buf()
    } else {
        path.to_path_buf()
    };

    if looks_like_codex_data_dir(&candidate) {
        return candidate;
    }

    let child = candidate.join(".codex");
    if looks_like_codex_data_dir(&child) {
        return child;
    }

    candidate
}

fn looks_like_codex_data_dir(path: &Path) -> bool {
    path.join("state_5.sqlite").exists()
        || path.join("logs_2.sqlite").exists()
        || path.join("session_index.jsonl").exists()
}

fn inspect_codex_data_dir(path: &Path, source: impl Into<String>) -> CodexDataDirStatus {
    let normalized = normalize_codex_data_dir(path);
    let state_db = normalized.join("state_5.sqlite").is_file();
    let logs_db = normalized.join("logs_2.sqlite").is_file();
    let session_index = normalized.join("session_index.jsonl").is_file();

    CodexDataDirStatus {
        path: normalized.display().to_string(),
        source: source.into(),
        state_db,
        logs_db,
        session_index,
        usable: state_db,
    }
}

fn detect_codex_data_dir_candidates() -> Vec<CodexDataDirStatus> {
    let mut candidates = Vec::new();

    if let Some(path) = env::var_os("CODEX_HOME").map(PathBuf::from) {
        candidates.push((path, "CODEX_HOME".to_string()));
    }

    if let Some(home) = env::var_os("USERPROFILE").map(PathBuf::from) {
        candidates.push((home.join(".codex"), "用户目录 .codex".to_string()));
    }

    if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
        candidates.push((home.join(".codex"), "HOME .codex".to_string()));
    }

    if let Some(app_data) = env::var_os("APPDATA").map(PathBuf::from) {
        candidates.push((app_data.join("Codex"), "APPDATA Codex".to_string()));
        candidates.push((app_data.join("codex"), "APPDATA codex".to_string()));
    }

    if let Some(local_app_data) = env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        candidates.push((
            local_app_data.join("Codex"),
            "LOCALAPPDATA Codex".to_string(),
        ));
        candidates.push((
            local_app_data.join("codex"),
            "LOCALAPPDATA codex".to_string(),
        ));
    }

    let mut seen = HashSet::new();
    let mut statuses = Vec::new();

    for (path, source) in candidates {
        let status = inspect_codex_data_dir(&path, source);
        let dedupe_key = status.path.to_lowercase();

        if seen.insert(dedupe_key) {
            statuses.push(status);
        }
    }

    statuses.sort_by(|a, b| b.usable.cmp(&a.usable));
    statuses
}

fn read_codex_threads_from_connection(
    connection: &Connection,
    limit: usize,
) -> rusqlite::Result<Vec<CodexThreadSummary>> {
    let limit = limit.clamp(1, 200) as i64;
    let mut statement = connection.prepare(
        r#"
        SELECT
            id,
            COALESCE(NULLIF(title, ''), '未命名对话') AS title,
            COALESCE(cwd, '') AS cwd,
            COALESCE(updated_at, '') AS updated_at,
            COALESCE(updated_at_ms, 0) AS updated_at_ms,
            COALESCE(preview, '') AS preview
        FROM threads
        ORDER BY COALESCE(updated_at_ms, 0) DESC
        LIMIT ?1
        "#,
    )?;

    let rows = statement.query_map(params![limit], |row| {
        let mut title = column_as_string(row, 1)?;

        if title.trim().is_empty() {
            title = "未命名对话".to_string();
        }

        Ok(CodexThreadSummary {
            id: column_as_string(row, 0)?,
            title,
            cwd: column_as_string(row, 2)?,
            updated_at: column_as_string(row, 3)?,
            updated_at_ms: column_as_i64(row, 4)?,
            preview: column_as_string(row, 5)?,
            status: InferredThreadStatus::Unknown,
        })
    })?;

    rows.collect()
}

fn read_session_index_names_from_path(path: &Path) -> Result<HashMap<String, String>, String> {
    let file = File::open(path).map_err(|error| format!("打开 Codex 会话索引失败：{error}"))?;
    let reader = BufReader::new(file);
    let mut names = HashMap::new();

    for line in reader.lines() {
        let line = line.map_err(|error| format!("读取 Codex 会话索引失败：{error}"))?;

        if line.trim().is_empty() {
            continue;
        }

        let value: serde_json::Value = match serde_json::from_str(&line) {
            Ok(value) => value,
            Err(_) => continue,
        };
        let Some(id) = value.get("id").and_then(|item| item.as_str()) else {
            continue;
        };
        let Some(thread_name) = value.get("thread_name").and_then(|item| item.as_str()) else {
            continue;
        };
        let thread_name = thread_name.trim();

        if !thread_name.is_empty() {
            names.insert(id.to_string(), thread_name.to_string());
        }
    }

    Ok(names)
}

fn apply_session_index_titles(threads: &mut [CodexThreadSummary], names: &HashMap<String, String>) {
    for thread in threads {
        if let Some(name) = names.get(&thread.id) {
            if !name.trim().is_empty() {
                thread.title = name.clone();
            }
        }
    }
}

fn now_unix_seconds() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

fn attach_recent_statuses(
    threads: &mut [CodexThreadSummary],
    log_connection: &Connection,
    now_sec: i64,
) -> rusqlite::Result<()> {
    let thread_ids: HashSet<String> = threads.iter().map(|thread| thread.id.clone()).collect();
    let statuses = infer_thread_statuses_from_logs(log_connection, &thread_ids, now_sec)?;

    for thread in threads {
        thread.status = statuses
            .get(&thread.id)
            .copied()
            .unwrap_or(InferredThreadStatus::Unknown);
    }

    Ok(())
}

fn infer_thread_statuses_from_logs(
    connection: &Connection,
    thread_ids: &HashSet<String>,
    now_sec: i64,
) -> rusqlite::Result<HashMap<String, InferredThreadStatus>> {
    let mut events_by_thread: HashMap<String, Vec<ThreadLogEvent>> = HashMap::new();
    let mut statement = connection.prepare(
        r#"
        SELECT
            thread_id,
            ts,
            level,
            target,
            COALESCE(feedback_log_body, '') AS feedback_log_body
        FROM logs
        WHERE thread_id IS NOT NULL AND thread_id != ''
        ORDER BY id DESC
        LIMIT ?1
        "#,
    )?;

    let rows = statement.query_map(params![50_000_i64], |row| {
        Ok((
            column_as_string(row, 0)?,
            ThreadLogEvent {
                ts: column_as_i64(row, 1)?,
                level: column_as_string(row, 2)?,
                target: column_as_string(row, 3)?,
                body: column_as_string(row, 4)?,
            },
        ))
    })?;

    for row in rows {
        let (thread_id, event) = row?;

        if !thread_ids.contains(&thread_id) {
            continue;
        }

        let events = events_by_thread.entry(thread_id).or_default();

        if events.len() < 80 {
            events.push(event);
        }
    }

    Ok(events_by_thread
        .into_iter()
        .map(|(thread_id, events)| (thread_id, infer_status_from_log_events(&events, now_sec)))
        .collect())
}

fn infer_status_from_log_events(events: &[ThreadLogEvent], now_sec: i64) -> InferredThreadStatus {
    let mut latest_error = 0;
    let mut latest_waiting = 0;
    let mut latest_running = 0;
    let mut latest_completed = 0;
    let mut latest_interrupted = 0;

    for event in events {
        let classification = classify_log_event(event);

        match classification {
            Some(InferredThreadStatus::Error) => latest_error = latest_error.max(event.ts),
            Some(InferredThreadStatus::Waiting) => latest_waiting = latest_waiting.max(event.ts),
            Some(InferredThreadStatus::Running) => latest_running = latest_running.max(event.ts),
            Some(InferredThreadStatus::Completed) => {
                latest_completed = latest_completed.max(event.ts)
            }
            Some(InferredThreadStatus::Interrupted) => {
                latest_interrupted = latest_interrupted.max(event.ts)
            }
            _ => {}
        }
    }

    if latest_error > 0
        && latest_error >= latest_completed
        && latest_error >= latest_interrupted
        && latest_error >= latest_waiting
        && latest_error >= latest_running
    {
        return InferredThreadStatus::Error;
    }

    if latest_interrupted > 0
        && latest_interrupted >= latest_completed
        && latest_interrupted >= latest_waiting
        && latest_interrupted >= latest_running
    {
        return InferredThreadStatus::Interrupted;
    }

    if latest_waiting > 0
        && latest_waiting >= latest_completed
        && latest_waiting >= latest_error
        && latest_waiting >= latest_interrupted
        && latest_waiting >= latest_running
    {
        return InferredThreadStatus::Waiting;
    }

    if latest_completed > 0 && latest_completed >= latest_running {
        return InferredThreadStatus::Completed;
    }

    if latest_running > 0
        && latest_running > latest_completed
        && latest_running > latest_error
        && latest_running > latest_interrupted
        && latest_running > latest_waiting
        && now_sec.saturating_sub(latest_running) <= 30
    {
        return InferredThreadStatus::Running;
    }

    InferredThreadStatus::Unknown
}

fn aggregate_assistant_state(
    threads: &[CodexThreadSummary],
    config: &WatchConfig,
) -> AssistantState {
    watched_thread_statuses(threads, config)
        .into_iter()
        .filter(|(_, status, _)| *status != InferredThreadStatus::Unknown)
        .max_by_key(|(_, _, updated_at_ms)| *updated_at_ms)
        .map(|(_, status, _)| assistant_state_from_thread_status(status))
        .unwrap_or(AssistantState::Idle)
}

fn watched_thread_statuses<'a>(
    threads: &'a [CodexThreadSummary],
    config: &WatchConfig,
) -> Vec<(&'a str, InferredThreadStatus, i64)> {
    match config.listen_mode {
        WatchListenMode::Auto => threads
            .iter()
            .map(|thread| (thread.id.as_str(), thread.status, thread.updated_at_ms))
            .collect(),
        WatchListenMode::Fixed => {
            if config.selected_thread_ids.is_empty() {
                return Vec::new();
            }

            let selected_ids: HashSet<&str> = config
                .selected_thread_ids
                .iter()
                .map(String::as_str)
                .collect();

            threads
                .iter()
                .filter(|thread| selected_ids.contains(thread.id.as_str()))
                .map(|thread| (thread.id.as_str(), thread.status, thread.updated_at_ms))
                .collect()
        }
    }
}

fn watched_thread_completion_notifications(
    threads: &[CodexThreadSummary],
    config: &WatchConfig,
    previous_statuses: &mut HashMap<String, InferredThreadStatus>,
) -> Vec<String> {
    let mut current_statuses = HashMap::new();
    let mut completed_thread_ids = Vec::new();

    for (thread_id, status, _) in watched_thread_statuses(threads, config) {
        if status == InferredThreadStatus::Completed
            && matches!(
                previous_statuses.get(thread_id),
                Some(previous_status) if *previous_status != InferredThreadStatus::Completed
            )
        {
            completed_thread_ids.push(thread_id.to_string());
        }

        current_statuses.insert(thread_id.to_string(), status);
    }

    *previous_statuses = current_statuses;

    completed_thread_ids
}

fn assistant_state_from_thread_status(status: InferredThreadStatus) -> AssistantState {
    match status {
        InferredThreadStatus::Error => AssistantState::Error,
        InferredThreadStatus::Waiting => AssistantState::Waiting,
        InferredThreadStatus::Running => AssistantState::Running,
        InferredThreadStatus::Completed => AssistantState::Completed,
        InferredThreadStatus::Interrupted | InferredThreadStatus::Unknown => AssistantState::Idle,
    }
}

fn classify_log_event(event: &ThreadLogEvent) -> Option<InferredThreadStatus> {
    let target = event.target.to_ascii_lowercase();
    let body = event.body.to_ascii_lowercase();

    if body.contains("op.dispatch.shutdown") || body.contains("codex.op=\"shutdown\"") {
        return None;
    }

    if body.contains("op.dispatch.interrupt") || body.contains("codex.op=\"interrupt\"") {
        return Some(InferredThreadStatus::Interrupted);
    }

    if is_response_event(&body, "response.failed") {
        return Some(InferredThreadStatus::Error);
    }

    if is_request_user_input_event(&body) {
        return Some(InferredThreadStatus::Waiting);
    }

    if is_final_answer_completed_event(&body) {
        return Some(InferredThreadStatus::Completed);
    }

    if is_response_event(&body, "response.created")
        || is_response_event(&body, "response.in_progress")
        || is_response_event(&body, "response.output_text.delta")
        || is_response_event(&body, "response.output_item.added")
        || is_response_event(&body, "response.function_call_arguments.delta")
        || body.contains("item/started")
        || body.contains("agentmessage/delta")
        || body.contains("commandexecution/outputdelta")
        || body.contains("tool_call")
        || target.contains("sse::responses")
    {
        return Some(InferredThreadStatus::Running);
    }

    None
}

fn is_response_event(body: &str, event_type: &str) -> bool {
    let quoted_type = format!("\"type\":\"{event_type}\"");
    let sse_kind = format!("event.name=\"codex.sse_event\" event.kind={event_type}");

    body.contains(&sse_kind)
        || body.starts_with(&format!("received message {{{quoted_type}"))
        || body.contains(&format!(": websocket event: {{{quoted_type}"))
}

fn is_final_answer_completed_event(body: &str) -> bool {
    if !is_response_event(body, "response.output_item.done") {
        return false;
    }

    let Some(payload) = event_json_payload(body) else {
        return false;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(payload) else {
        return false;
    };

    if value.get("type").and_then(|item| item.as_str()) != Some("response.output_item.done") {
        return false;
    }

    let Some(item) = value.get("item") else {
        return false;
    };

    item.get("type").and_then(|value| value.as_str()) == Some("message")
        && item.get("status").and_then(|value| value.as_str()) == Some("completed")
        && item.get("phase").and_then(|value| value.as_str()) == Some("final_answer")
}

fn event_json_payload(body: &str) -> Option<&str> {
    for marker in [": websocket event: ", "received message "] {
        let Some(marker_index) = body.find(marker) else {
            continue;
        };
        let payload = body[marker_index + marker.len()..].trim();

        if payload.starts_with('{') {
            return Some(payload);
        }
    }

    None
}

fn is_request_user_input_event(body: &str) -> bool {
    body.contains(":handle_output_item_done: toolcall: request_user_input")
        || body.contains("otel.name=\"function_call\" from=\"output_item_done\" tool_name=request_user_input")
        || body.contains("otel.name=\"function_call\" from=\"output_item_done\" tool_name=\"request_user_input\"")
}

fn column_as_string(row: &Row<'_>, index: usize) -> rusqlite::Result<String> {
    Ok(match row.get_ref(index)? {
        ValueRef::Null => String::new(),
        ValueRef::Integer(value) => value.to_string(),
        ValueRef::Real(value) => value.to_string(),
        ValueRef::Text(value) => String::from_utf8_lossy(value).into_owned(),
        ValueRef::Blob(_) => String::new(),
    })
}

fn column_as_i64(row: &Row<'_>, index: usize) -> rusqlite::Result<i64> {
    Ok(match row.get_ref(index)? {
        ValueRef::Null => 0,
        ValueRef::Integer(value) => value,
        ValueRef::Real(value) => value.round() as i64,
        ValueRef::Text(value) => String::from_utf8_lossy(value).parse::<i64>().unwrap_or(0),
        ValueRef::Blob(_) => 0,
    })
}

#[tauri::command]
fn list_codex_threads(
    state: tauri::State<'_, StatusWatcherState>,
    limit: Option<usize>,
    codex_data_dir: Option<String>,
) -> Result<Vec<CodexThreadSummary>, String> {
    let configured_dir = codex_data_dir
        .and_then(|path| normalize_codex_data_dir_string(Some(path)))
        .or_else(|| {
            state
                .config
                .lock()
                .ok()
                .and_then(|config| config.codex_data_dir.clone())
        });

    read_codex_threads(limit.unwrap_or(80), configured_dir.as_deref())
}

fn read_codex_threads(limit: usize, codex_data_dir: Option<&str>) -> Result<Vec<CodexThreadSummary>, String> {
    let data_dir = codex_data_dir
        .map(|path| normalize_codex_data_dir(Path::new(path)))
        .map(Ok)
        .unwrap_or_else(default_codex_data_dir)?;

    read_codex_threads_from_data_dir(&data_dir, limit)
}

fn read_codex_threads_from_data_dir(data_dir: &Path, limit: usize) -> Result<Vec<CodexThreadSummary>, String> {
    let data_dir = normalize_codex_data_dir(data_dir);
    let path = data_dir.join("state_5.sqlite");

    if !path.exists() {
        return Err(format!("找不到 Codex 状态数据库：{}", path.display()));
    }

    let connection = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| format!("打开 Codex 状态数据库失败：{error}"))?;

    let mut threads = read_codex_threads_from_connection(&connection, limit)
        .map_err(|error| format!("读取 Codex 对话列表失败：{error}"))?;

    let index_path = data_dir.join("session_index.jsonl");
    if index_path.exists() {
        if let Ok(names) = read_session_index_names_from_path(&index_path) {
            apply_session_index_titles(&mut threads, &names);
        }
    }

    let log_path = data_dir.join("logs_2.sqlite");
    if log_path.exists() {
        if let Ok(log_connection) = Connection::open_with_flags(
            &log_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ) {
            let _ = attach_recent_statuses(&mut threads, &log_connection, now_unix_seconds());
        }
    }

    Ok(threads)
}

fn install_status_watcher(app: &tauri::App) {
    let state = StatusWatcherState::default();
    app.manage(state.clone());
    start_status_watcher(app.handle().clone(), state);
}

fn start_status_watcher(app: tauri::AppHandle, state: StatusWatcherState) {
    thread::spawn(move || loop {
        let config = state
            .config
            .lock()
            .map(|config| config.clone())
            .unwrap_or_else(|_| WatchConfig::default());

        if let Ok(threads) =
            read_codex_threads(STATUS_WATCH_THREAD_LIMIT, config.codex_data_dir.as_deref())
        {
            let next_state = aggregate_assistant_state(&threads, &config);
            let completed_thread_ids = state
                .last_thread_statuses
                .lock()
                .map(|mut previous_statuses| {
                    watched_thread_completion_notifications(
                        &threads,
                        &config,
                        &mut previous_statuses,
                    )
                })
                .unwrap_or_default();
            let should_emit = state
                .last_state
                .lock()
                .map(|mut last_state| {
                    if last_state.as_ref() == Some(&next_state) {
                        false
                    } else {
                        *last_state = Some(next_state);
                        true
                    }
                })
                .unwrap_or(true);

            if should_emit {
                let _ = app.emit("assistant-state-updated", next_state);
            }

            if !(should_emit && next_state == AssistantState::Completed) {
                for thread_id in completed_thread_ids {
                    let _ = app.emit("assistant-thread-completed", thread_id);
                }
            }
        }

        thread::sleep(STATUS_WATCH_INTERVAL);
    });
}

fn install_tray(app: &tauri::App) -> tauri::Result<()> {
    let icon = Image::from_bytes(include_bytes!("../icons/tray.ico"))?;

    TrayIconBuilder::with_id("codex-status-float")
        .icon(icon)
        .tooltip("Codex Status Float")
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_window(tray.app_handle(), "float");
            }

            if let TrayIconEvent::Click {
                button: MouseButton::Right,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let _ = tray.app_handle().emit("tray-menu-requested", ());
            }
        })
        .build(app)?;

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .invoke_handler(tauri::generate_handler![
            quit_app,
            configure_status_watch,
            detect_codex_data_dirs,
            validate_codex_data_dir,
            list_codex_threads
        ])
        .setup(|app| {
            install_tray(app)?;
            install_status_watcher(app);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::{
        aggregate_assistant_state, apply_session_index_titles, infer_status_from_log_events,
        inspect_codex_data_dir, normalize_codex_data_dir, read_codex_threads_from_connection,
        read_codex_threads_from_data_dir, read_session_index_names_from_path,
        watched_thread_completion_notifications, AssistantState, CodexThreadSummary,
        InferredThreadStatus, ThreadLogEvent, WatchConfig, WatchListenMode,
    };
    use rusqlite::Connection;
    use std::collections::HashMap;
    use std::fs::{self, File};
    use std::io::Write;

    #[test]
    fn reads_threads_sorted_by_latest_update() {
        let connection = Connection::open_in_memory().expect("open in-memory sqlite");
        connection
            .execute_batch(
                r#"
                CREATE TABLE threads (
                    id TEXT NOT NULL,
                    title TEXT,
                    cwd TEXT,
                    updated_at TEXT,
                    updated_at_ms INTEGER,
                    preview TEXT
                );
                INSERT INTO threads (id, title, cwd, updated_at, updated_at_ms, preview)
                VALUES
                    ('old-thread', '旧对话', 'C:\Old', '2026-05-24T12:00:00Z', 1779614400000, 'old preview'),
                    ('new-thread', '新对话', 'C:\New', '2026-05-25T12:00:00Z', 1779700800000, 'new preview');
                "#,
            )
            .expect("create test threads table");

        let threads = read_codex_threads_from_connection(&connection, 10).expect("read threads");

        assert_eq!(threads.len(), 2);
        assert_eq!(threads[0].id, "new-thread");
        assert_eq!(threads[0].title, "新对话");
        assert_eq!(threads[1].id, "old-thread");
    }

    #[test]
    fn limits_thread_rows() {
        let connection = Connection::open_in_memory().expect("open in-memory sqlite");
        connection
            .execute_batch(
                r#"
                CREATE TABLE threads (
                    id TEXT NOT NULL,
                    title TEXT,
                    cwd TEXT,
                    updated_at TEXT,
                    updated_at_ms INTEGER,
                    preview TEXT
                );
                INSERT INTO threads (id, title, cwd, updated_at, updated_at_ms, preview)
                VALUES
                    ('thread-a', 'A', 'C:\A', '2026-05-25T12:00:00Z', 3, ''),
                    ('thread-b', 'B', 'C:\B', '2026-05-25T11:00:00Z', 2, ''),
                    ('thread-c', 'C', 'C:\C', '2026-05-25T10:00:00Z', 1, '');
                "#,
            )
            .expect("create test threads table");

        let threads = read_codex_threads_from_connection(&connection, 2).expect("read threads");

        assert_eq!(threads.len(), 2);
        assert_eq!(threads[0].id, "thread-a");
        assert_eq!(threads[1].id, "thread-b");
    }

    #[test]
    fn accepts_integer_updated_at_column() {
        let connection = Connection::open_in_memory().expect("open in-memory sqlite");
        connection
            .execute_batch(
                r#"
                CREATE TABLE threads (
                    id TEXT NOT NULL,
                    title TEXT,
                    cwd TEXT,
                    updated_at INTEGER,
                    updated_at_ms INTEGER,
                    preview TEXT
                );
                INSERT INTO threads (id, title, cwd, updated_at, updated_at_ms, preview)
                VALUES ('thread-int-time', '整数时间', 'C:\Time', 1779700800, 1779700800000, 'preview');
                "#,
            )
            .expect("create test threads table");

        let threads = read_codex_threads_from_connection(&connection, 10).expect("read threads");

        assert_eq!(threads.len(), 1);
        assert_eq!(threads[0].updated_at, "1779700800");
    }

    #[test]
    fn applies_session_index_thread_name_over_title() {
        let mut index = tempfile::NamedTempFile::new().expect("create session index");
        writeln!(
            index,
            r#"{{"id":"thread-a","thread_name":"审查 ElasticScrollView 收尾","updated_at":"2026-05-24T06:09:02Z"}}"#
        )
        .expect("write session index");

        let names = read_session_index_names_from_path(index.path()).expect("read session index");
        let mut threads = vec![CodexThreadSummary {
            id: "thread-a".to_string(),
            title: "请接手当前 codex/elastic-end-region-refactor 分支的未提交改动".to_string(),
            cwd: "H:\\工作\\UI工作\\5.5新UI".to_string(),
            updated_at: "1779700800".to_string(),
            updated_at_ms: 1779700800000,
            preview: String::new(),
            status: InferredThreadStatus::Unknown,
        }];

        apply_session_index_titles(&mut threads, &names);

        assert_eq!(threads[0].title, "审查 ElasticScrollView 收尾");
    }

    #[test]
    fn normalizes_parent_directory_to_codex_child() {
        let parent = tempfile::tempdir().expect("create temp parent");
        let codex_dir = parent.path().join(".codex");
        fs::create_dir(&codex_dir).expect("create codex dir");
        File::create(codex_dir.join("state_5.sqlite")).expect("create state db marker");

        assert_eq!(normalize_codex_data_dir(parent.path()), codex_dir);
    }

    #[test]
    fn inspects_codex_data_dir_required_files() {
        let dir = tempfile::tempdir().expect("create codex data dir");
        File::create(dir.path().join("state_5.sqlite")).expect("create state db marker");
        File::create(dir.path().join("logs_2.sqlite")).expect("create logs db marker");
        File::create(dir.path().join("session_index.jsonl")).expect("create session index marker");

        let status = inspect_codex_data_dir(dir.path(), "manual");

        assert_eq!(status.source, "manual");
        assert!(status.state_db);
        assert!(status.logs_db);
        assert!(status.session_index);
        assert!(status.usable);
    }

    #[test]
    fn reads_threads_from_custom_codex_data_dir() {
        let dir = tempfile::tempdir().expect("create codex data dir");
        let state_path = dir.path().join("state_5.sqlite");
        let connection = Connection::open(&state_path).expect("open state sqlite");
        connection
            .execute_batch(
                r#"
                CREATE TABLE threads (
                    id TEXT NOT NULL,
                    title TEXT,
                    cwd TEXT,
                    updated_at TEXT,
                    updated_at_ms INTEGER,
                    preview TEXT
                );
                INSERT INTO threads (id, title, cwd, updated_at, updated_at_ms, preview)
                VALUES ('thread-a', '原始标题', 'C:\Project', '2026-05-25T12:00:00Z', 1779700800000, 'preview');
                "#,
            )
            .expect("create state database");
        drop(connection);

        let mut index = File::create(dir.path().join("session_index.jsonl")).expect("create index");
        writeln!(
            index,
            r#"{{"id":"thread-a","thread_name":"自定义目录对话名","updated_at":"2026-05-25T12:00:00Z"}}"#
        )
        .expect("write index");

        let threads = read_codex_threads_from_data_dir(dir.path(), 10).expect("read threads");

        assert_eq!(threads.len(), 1);
        assert_eq!(threads[0].title, "自定义目录对话名");
        assert_eq!(threads[0].status, InferredThreadStatus::Unknown);
    }

    #[test]
    fn infers_running_from_recent_delta_log() {
        let events = vec![ThreadLogEvent {
            ts: 95,
            level: "TRACE".to_string(),
            target: "codex_app_server::outgoing_message".to_string(),
            body: "item/agentMessage/delta".to_string(),
        }];

        assert_eq!(
            infer_status_from_log_events(&events, 100),
            InferredThreadStatus::Running
        );
    }

    #[test]
    fn infers_running_from_user_input_dispatch() {
        let events = vec![ThreadLogEvent {
            ts: 95,
            level: "TRACE".to_string(),
            target: "codex_api::sse::responses".to_string(),
            body: r#"submission_dispatch{otel.name="op.dispatch.user_input" submission.id="abc"}"#
                .to_string(),
        }];

        assert_eq!(
            infer_status_from_log_events(&events, 100),
            InferredThreadStatus::Running
        );
    }

    #[test]
    fn ignores_plain_turn_completed_text_as_completion() {
        let events = vec![ThreadLogEvent {
            ts: 95,
            level: "TRACE".to_string(),
            target: "codex_app_server::outgoing_message".to_string(),
            body: "turn/completed".to_string(),
        }];

        assert_eq!(
            infer_status_from_log_events(&events, 100),
            InferredThreadStatus::Unknown
        );
    }

    #[test]
    fn ignores_response_completed_as_completion() {
        let events = vec![ThreadLogEvent {
            ts: 105,
            level: "TRACE".to_string(),
            target: "log".to_string(),
            body: r#"Received message {"type":"response.completed","response":{"status":"completed","error":null,"instructions":"Avoid common failure modes and failed assumptions"}}"#.to_string(),
        }];

        assert_eq!(
            infer_status_from_log_events(&events, 110),
            InferredThreadStatus::Unknown
        );
    }

    #[test]
    fn ignores_completed_function_call_as_completion() {
        let events = vec![ThreadLogEvent {
            ts: 105,
            level: "TRACE".to_string(),
            target: "codex_api::endpoint::responses_websocket".to_string(),
            body: r#"session_loop: websocket event: {"type":"response.output_item.done","item":{"id":"fc_1","type":"function_call","status":"completed","name":"shell_command","arguments":"{}"},"output_index":1,"sequence_number":1}"#.to_string(),
        }];

        assert_eq!(
            infer_status_from_log_events(&events, 110),
            InferredThreadStatus::Unknown
        );
    }

    #[test]
    fn infers_completed_from_final_answer_message_done() {
        let events = vec![ThreadLogEvent {
            ts: 105,
            level: "TRACE".to_string(),
            target: "codex_api::endpoint::responses_websocket".to_string(),
            body: r#"session_loop: websocket event: {"type":"response.output_item.done","item":{"id":"msg_1","type":"message","status":"completed","role":"assistant","phase":"final_answer","content":[{"type":"output_text","text":"完成"}]},"output_index":1,"sequence_number":1}"#.to_string(),
        }];

        assert_eq!(
            infer_status_from_log_events(&events, 110),
            InferredThreadStatus::Completed
        );
    }

    #[test]
    fn ignores_shutdown_mcp_failed_warning_as_thread_status() {
        let events = vec![ThreadLogEvent {
            ts: 105,
            level: "WARN".to_string(),
            target: "codex_mcp::rmcp_client".to_string(),
            body: r#"submission_dispatch{otel.name="op.dispatch.shutdown" codex.op="shutdown"}: failed to initialize MCP client"#.to_string(),
        }];

        assert_eq!(
            infer_status_from_log_events(&events, 110),
            InferredThreadStatus::Unknown
        );
    }

    #[test]
    fn keeps_completed_when_tool_error_is_after_completion() {
        let events = vec![
            ThreadLogEvent {
                ts: 105,
                level: "ERROR".to_string(),
                target: "codex_core::tools::router".to_string(),
                body: "shell_command exited with exit code 1".to_string(),
            },
            ThreadLogEvent {
                ts: 100,
                level: "TRACE".to_string(),
                target: "codex_app_server::outgoing_message".to_string(),
                body: r#"session_loop: websocket event: {"type":"response.output_item.done","item":{"id":"msg_1","type":"message","status":"completed","role":"assistant","phase":"final_answer","content":[{"type":"output_text","text":"完成"}]},"output_index":1,"sequence_number":1}"#.to_string(),
            },
        ];

        assert_eq!(
            infer_status_from_log_events(&events, 110),
            InferredThreadStatus::Completed
        );
    }

    #[test]
    fn infers_interrupted_from_interrupt_dispatch() {
        let events = vec![ThreadLogEvent {
            ts: 105,
            level: "TRACE".to_string(),
            target: "codex_api::endpoint::responses_websocket".to_string(),
            body: r#"submission_dispatch{otel.name="op.dispatch.interrupt" codex.op="interrupt"} aborted=true"#.to_string(),
        }];

        assert_eq!(
            infer_status_from_log_events(&events, 110),
            InferredThreadStatus::Interrupted
        );
    }

    #[test]
    fn infers_waiting_from_input_request_log() {
        let events = vec![ThreadLogEvent {
            ts: 95,
            level: "INFO".to_string(),
            target: "codex_core::session".to_string(),
            body: r#"receiving_stream:handle_responses{otel.name="function_call" from="output_item_done" tool_name=request_user_input}"#.to_string(),
        }];

        assert_eq!(
            infer_status_from_log_events(&events, 100),
            InferredThreadStatus::Waiting
        );
    }

    #[test]
    fn completed_wins_over_same_second_running_delta() {
        let events = vec![
            ThreadLogEvent {
                ts: 100,
                level: "TRACE".to_string(),
                target: "codex_app_server::outgoing_message".to_string(),
                body: "item/agentMessage/delta".to_string(),
            },
            ThreadLogEvent {
                ts: 100,
                level: "TRACE".to_string(),
                target: "codex_app_server::outgoing_message".to_string(),
                body: r#"session_loop: websocket event: {"type":"response.output_item.done","item":{"id":"msg_1","type":"message","status":"completed","role":"assistant","phase":"final_answer","content":[{"type":"output_text","text":"完成"}]},"output_index":1,"sequence_number":1}"#.to_string(),
            },
        ];

        assert_eq!(
            infer_status_from_log_events(&events, 100),
            InferredThreadStatus::Completed
        );
    }

    #[test]
    fn waiting_wins_over_same_second_running_delta() {
        let events = vec![
            ThreadLogEvent {
                ts: 100,
                level: "TRACE".to_string(),
                target: "codex_app_server::outgoing_message".to_string(),
                body: "item/agentMessage/delta".to_string(),
            },
            ThreadLogEvent {
                ts: 100,
                level: "INFO".to_string(),
                target: "codex_core::session".to_string(),
                body: r#"receiving_stream:handle_responses{otel.name="function_call" from="output_item_done" tool_name=request_user_input}"#.to_string(),
            },
        ];

        assert_eq!(
            infer_status_from_log_events(&events, 100),
            InferredThreadStatus::Waiting
        );
    }

    #[test]
    fn fixed_watch_empty_selection_is_idle() {
        let config = WatchConfig {
            listen_mode: WatchListenMode::Fixed,
            selected_thread_ids: vec![],
            ..WatchConfig::default()
        };

        assert_eq!(
            aggregate_assistant_state(&sample_threads(), &config),
            AssistantState::Idle
        );
    }

    #[test]
    fn fixed_watch_aggregates_selected_threads_by_priority() {
        let config = WatchConfig {
            listen_mode: WatchListenMode::Fixed,
            selected_thread_ids: vec!["running-thread".to_string(), "waiting-thread".to_string()],
            ..WatchConfig::default()
        };

        assert_eq!(
            aggregate_assistant_state(&sample_threads(), &config),
            AssistantState::Waiting
        );
    }

    #[test]
    fn fixed_watch_uses_latest_known_status_instead_of_priority() {
        let config = WatchConfig {
            listen_mode: WatchListenMode::Fixed,
            selected_thread_ids: vec!["newer-running-thread".to_string(), "older-waiting-thread".to_string()],
            ..WatchConfig::default()
        };
        let threads = vec![
            CodexThreadSummary {
                id: "newer-running-thread".to_string(),
                title: "新的运行".to_string(),
                cwd: "C:\\Project".to_string(),
                updated_at: String::new(),
                updated_at_ms: 300,
                preview: String::new(),
                status: InferredThreadStatus::Running,
            },
            CodexThreadSummary {
                id: "older-waiting-thread".to_string(),
                title: "旧的等待".to_string(),
                cwd: "C:\\Project".to_string(),
                updated_at: String::new(),
                updated_at_ms: 200,
                preview: String::new(),
                status: InferredThreadStatus::Waiting,
            },
        ];

        assert_eq!(
            aggregate_assistant_state(&threads, &config),
            AssistantState::Running
        );
    }

    #[test]
    fn fixed_watch_ignores_unknown_when_any_selected_thread_has_status() {
        let config = WatchConfig {
            listen_mode: WatchListenMode::Fixed,
            selected_thread_ids: vec!["newer-unknown-thread".to_string(), "older-running-thread".to_string()],
            ..WatchConfig::default()
        };
        let threads = vec![
            CodexThreadSummary {
                id: "newer-unknown-thread".to_string(),
                title: "新的未知".to_string(),
                cwd: "C:\\Project".to_string(),
                updated_at: String::new(),
                updated_at_ms: 300,
                preview: String::new(),
                status: InferredThreadStatus::Unknown,
            },
            CodexThreadSummary {
                id: "older-running-thread".to_string(),
                title: "旧的运行".to_string(),
                cwd: "C:\\Project".to_string(),
                updated_at: String::new(),
                updated_at_ms: 200,
                preview: String::new(),
                status: InferredThreadStatus::Running,
            },
        ];

        assert_eq!(
            aggregate_assistant_state(&threads, &config),
            AssistantState::Running
        );
    }

    #[test]
    fn fixed_watch_is_idle_only_when_selected_threads_have_no_known_status() {
        let config = WatchConfig {
            listen_mode: WatchListenMode::Fixed,
            selected_thread_ids: vec!["unknown-thread".to_string()],
            ..WatchConfig::default()
        };
        let threads = vec![CodexThreadSummary {
            id: "unknown-thread".to_string(),
            title: "未知".to_string(),
            cwd: "C:\\Project".to_string(),
            updated_at: String::new(),
            updated_at_ms: 300,
            preview: String::new(),
            status: InferredThreadStatus::Unknown,
        }];

        assert_eq!(
            aggregate_assistant_state(&threads, &config),
            AssistantState::Idle
        );
    }

    #[test]
    fn auto_watch_uses_most_recent_thread_status() {
        let config = WatchConfig {
            listen_mode: WatchListenMode::Auto,
            selected_thread_ids: vec![],
            ..WatchConfig::default()
        };

        assert_eq!(
            aggregate_assistant_state(&sample_threads(), &config),
            AssistantState::Completed
        );
    }

    #[test]
    fn fixed_watch_notifies_completed_thread_when_completion_is_latest_state() {
        let config = WatchConfig {
            listen_mode: WatchListenMode::Fixed,
            selected_thread_ids: vec!["completed-thread".to_string(), "running-thread".to_string()],
            ..WatchConfig::default()
        };
        let mut previous_statuses = HashMap::from([
            (
                "completed-thread".to_string(),
                InferredThreadStatus::Running,
            ),
            ("running-thread".to_string(), InferredThreadStatus::Running),
        ]);

        assert_eq!(
            aggregate_assistant_state(&sample_threads(), &config),
            AssistantState::Completed
        );
        assert_eq!(
            watched_thread_completion_notifications(
                &sample_threads(),
                &config,
                &mut previous_statuses
            ),
            vec!["completed-thread".to_string()]
        );
        assert_eq!(
            previous_statuses.get("completed-thread"),
            Some(&InferredThreadStatus::Completed)
        );
    }

    #[test]
    fn watched_thread_completion_notifications_ignore_initial_completed_threads() {
        let config = WatchConfig {
            listen_mode: WatchListenMode::Fixed,
            selected_thread_ids: vec!["completed-thread".to_string()],
            ..WatchConfig::default()
        };
        let mut previous_statuses = HashMap::new();

        assert!(watched_thread_completion_notifications(
            &sample_threads(),
            &config,
            &mut previous_statuses
        )
        .is_empty());
        assert_eq!(
            previous_statuses.get("completed-thread"),
            Some(&InferredThreadStatus::Completed)
        );
    }

    fn sample_threads() -> Vec<CodexThreadSummary> {
        vec![
            CodexThreadSummary {
                id: "completed-thread".to_string(),
                title: "完成".to_string(),
                cwd: "C:\\Project".to_string(),
                updated_at: String::new(),
                updated_at_ms: 300,
                preview: String::new(),
                status: InferredThreadStatus::Completed,
            },
            CodexThreadSummary {
                id: "waiting-thread".to_string(),
                title: "等待".to_string(),
                cwd: "C:\\Project".to_string(),
                updated_at: String::new(),
                updated_at_ms: 200,
                preview: String::new(),
                status: InferredThreadStatus::Waiting,
            },
            CodexThreadSummary {
                id: "running-thread".to_string(),
                title: "运行".to_string(),
                cwd: "C:\\Project".to_string(),
                updated_at: String::new(),
                updated_at_ms: 100,
                preview: String::new(),
                status: InferredThreadStatus::Running,
            },
        ]
    }
}

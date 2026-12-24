use super::App;
use super::AppCommand;
use super::CommandPanel;
use super::requests::RequestOrigin;
use super::usage_tests::render;
use crate::config::Event as ConfigEvent;
use crate::config::TerminalSettings;
use crate::diff;
use crate::keymap::KeyEvent;
use crate::nls::Language;
use crate::thread::Event as ThreadEvent;
use crate::thread::composer::SlashCommandCatalog;
use crate::thread::composer::built_in_slash_command_definitions;
use ash_app_server_client::AppServerClient;
use ash_app_server_client::ClientError;
use ash_app_server_client::JsonRpcTransport;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use crossterm::event::KeyCode;
use crossterm::event::KeyModifiers;
use ratatui::layout::Rect;
use serde_json::Value;
use serde_json::json;
use std::collections::VecDeque;
use std::path::Path;
use std::sync::Arc;
use std::sync::Mutex;

fn key(code: KeyCode) -> KeyEvent {
    KeyEvent::new(code, KeyModifiers::NONE)
}

fn app() -> App {
    let mut app = App::for_dir_with_slash_commands(
        Path::new("."),
        SlashCommandCatalog::with_local_and_server(built_in_slash_command_definitions(), [])
            .unwrap(),
    );
    switch(&mut app, "session-a", "thread-a");
    app
}

fn switch(app: &mut App, session: &str, thread: &str) {
    app.update(ThreadEvent::ContextChanged {
        session_id: SessionId::new(session).unwrap(),
        thread_id: ThreadId::new(thread).unwrap(),
    });
}

fn open(app: &mut App) -> (diff::Command, RequestOrigin) {
    app.handle_paste("/diff".into());
    let Some(AppCommand::Diff(command)) = app.handle_key(key(KeyCode::Enter)) else {
        panic!("the /diff command did not request the active Thread");
    };
    (command, RequestOrigin::current(app))
}

fn summary() -> Value {
    json!({
        "sequence": 28,
        "revision": "checkpoint-a",
        "statistics": {"files": 2, "additions": 2, "deletions": 2},
        "repositories": [
            {"repositoryId": "app", "files": [{
                "path": "src/main.rs", "kind": "modified", "binary": false,
                "additions": 1, "deletions": 1
            }]},
            {"repositoryId": "tools", "files": [{
                "path": "src/main.rs", "kind": "modified", "binary": false,
                "additions": 1, "deletions": 1
            }]}
        ],
        "warnings": []
    })
}

fn changed_file() -> Value {
    let before = (1..=17)
        .map(|index| format!("let value_{index} = {index};\n"))
        .collect::<String>();
    let after = before.replace("let value_9 = 9;", "let value_9 = 90;");
    json!({"path":"src/main.rs","binary":false,"truncated":false,"before":before,"after":after})
}

struct Rpc {
    replies: VecDeque<Value>,
    requests: Arc<Mutex<Vec<Value>>>,
}

impl JsonRpcTransport for Rpc {
    async fn round_trip(&mut self, request: &str) -> Result<String, ClientError> {
        let request: Value = serde_json::from_str(request).unwrap();
        let reply = self.replies.pop_front().expect("unexpected RPC");
        self.requests.lock().unwrap().push(json!({
            "method": request["method"],
            "params": request["params"],
        }));
        let mut response = reply;
        response["jsonrpc"] = json!("2.0");
        response["id"] = request["id"].clone();
        Ok(response.to_string())
    }
}

fn client(replies: Vec<Value>) -> (AppServerClient<Rpc>, Arc<Mutex<Vec<Value>>>) {
    let requests = Arc::default();
    (
        AppServerClient::new(Rpc {
            replies: replies.into(),
            requests: Arc::clone(&requests),
        }),
        requests,
    )
}

fn select_second_file(app: &mut App) -> diff::Command {
    let area = Rect::new(0, 0, 80, 24);
    app.handle_key_in_area(key(KeyCode::Down), area);
    let Some(AppCommand::Diff(read)) = app.handle_key_in_area(key(KeyCode::Enter), area) else {
        panic!("selecting a file did not request its diff");
    };
    read
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn diff_file_list_is_scoped_to_the_active_thread() {
    let mut app = app();
    let (mut client, requests) = client(vec![json!({"result":summary()})]);
    let (load, origin) = open(&mut app);
    assert!(render(&app, 80, 24).contains("Loading…"));
    app.update_from_origin(origin, diff::execute(&mut client, load).await);
    assert_eq!(
        *requests.lock().unwrap(),
        vec![json!({
            "method":"turnChanges/summary","params":{"sessionId":"session-a","threadId":"thread-a"},
        })]
    );
    let screen = render(&app, 80, 24);
    assert!(screen.contains("app: src/main.rs"));
    assert!(screen.contains("tools: src/main.rs"));
    crate::tui_assert_snapshot!(app = &app; "diff_files", screen);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn diff_uses_the_right_sidebar_on_wide_screens_and_keeps_the_chat_visible() {
    let mut app = app();
    let (mut client, _) = client(vec![
        json!({"result":summary()}),
        json!({"result":changed_file()}),
    ]);
    let area = Rect::new(0, 0, 132, 27);
    let narrow = Rect::new(0, 0, 88, 27);
    let normal_width = super::fullscreen::layout(&app, area).input.width;
    let (load, origin) = open(&mut app);
    let sidebar = render(&app, area.width, area.height);
    assert!(sidebar.contains("Loading…"));
    let chat = super::fullscreen::layout(&app, area);
    assert!(chat.input.width < normal_width);
    assert!(chat.session.transcript.right() <= chat.input.right() + 2);
    assert!(super::fullscreen::layout(&app, narrow).input.width > chat.input.width);
    app.update_from_origin(origin, diff::execute(&mut client, load).await);

    let files = render(&app, area.width, area.height);
    let file_row = files
        .lines()
        .find(|line| line.contains("app: src/main.rs"))
        .unwrap();
    let before_file = file_row.split_once("app: src/main.rs").unwrap().0;
    assert!(crate::render::display_width(before_file) >= usize::from(chat.input.right()));
    assert!(files.contains("Build anything"));
    crate::tui_assert_snapshot!(app = &app; "diff_sidebar_files", files);

    app.handle_key_in_area(key(KeyCode::Down), area);
    let Some(AppCommand::Diff(read)) = app.handle_key_in_area(key(KeyCode::Enter), area) else {
        panic!("selecting a sidebar row must request that file");
    };
    app.update_from_origin(origin, diff::execute(&mut client, read).await);
    let patch = render(&app, area.width, area.height);
    assert!(patch.contains("+ let value_9 = 90;"));
    assert!(patch.contains("Expand 5 unchanged lines"));
    crate::tui_assert_snapshot!(app = &app; "diff_sidebar_file", patch);
    app.handle_key_in_area(key(KeyCode::Esc), area);
    assert_eq!(
        app.list_selection()
            .unwrap()
            .selected_item()
            .unwrap()
            .label(),
        "tools: src/main.rs"
    );
    app.handle_key_in_area(key(KeyCode::Esc), area);
    assert_eq!(
        super::fullscreen::layout(&app, area).input.width,
        normal_width
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn diff_opens_folds_and_returns_to_the_selected_file() {
    let mut app = app();
    let (mut client, requests) = client(vec![
        json!({"result":summary()}),
        json!({"result":changed_file()}),
    ]);
    let (load, origin) = open(&mut app);
    app.update_from_origin(origin, diff::execute(&mut client, load).await);
    let read = select_second_file(&mut app);
    app.update_from_origin(origin, diff::execute(&mut client, read).await);
    assert_eq!(
        requests.lock().unwrap()[1],
        json!({
            "method":"turnChanges/summaryFile",
            "params":{"sessionId":"session-a","threadId":"thread-a","revision":"checkpoint-a","repositoryId":"tools","path":"src/main.rs"},
        })
    );
    let screen = render(&app, 80, 24);
    assert!(screen.contains("Expand 5 unchanged lines"));
    assert!(screen.contains("- let value_9 = 9;"));
    assert!(screen.contains("+ let value_9 = 90;"));
    assert!(screen.contains("let value_6 = 6;"));
    assert!(screen.contains("let value_12 = 12;"));
    assert!(!screen.contains("let value_5 = 5;"));
    assert!(!screen.contains("let value_13 = 13;"));
    app.handle_key(key(KeyCode::Enter));
    let expanded = render(&app, 80, 24);
    assert!(expanded.contains("Collapse 5 unchanged lines"));
    assert!(expanded.contains("let value_1 = 1;"));
    app.handle_key(key(KeyCode::Enter));
    assert!(!render(&app, 80, 24).contains("let value_1 = 1;"));
    app.handle_key(key(KeyCode::Esc));
    let selection = app.command_panel().unwrap().list_selection().unwrap();
    assert_eq!(
        selection.selected_item().unwrap().label(),
        "tools: src/main.rs"
    );
    app.handle_key(key(KeyCode::Esc));
    assert!(app.command_panel().is_none());
    assert!(app.chat_input_focused());
    crate::tui_assert_snapshot!(app = &app; "diff_folded", screen);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn diff_ignores_closed_requests_and_loads_the_new_thread() {
    let mut app = app();
    let (mut client, requests) = client(vec![
        json!({"result":summary()}),
        json!({"result":summary()}),
    ]);
    let (load, closed) = open(&mut app);
    app.handle_key(key(KeyCode::Esc));
    app.update_from_origin(closed, diff::execute(&mut client, load).await);
    assert!(app.command_panel().is_none());
    switch(&mut app, "session-b", "thread-b");
    let (load, origin) = open(&mut app);
    app.update_from_origin(origin, diff::execute(&mut client, load).await);
    assert_eq!(
        requests.lock().unwrap()[1]["params"],
        json!({"sessionId":"session-b","threadId":"thread-b"})
    );
    switch(&mut app, "session-b", "thread-c");
    assert!(!matches!(app.command_panel(), Some(CommandPanel::Diff(_))));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn diff_localizes_a_stale_revision_without_refreshing_from_git() {
    let mut app = app();
    let mut settings = TerminalSettings::default();
    settings.set_language(Language::Chinese);
    app.update(ConfigEvent::SettingsReceived(settings));
    let (mut client, requests) = client(vec![
        json!({"result":summary()}),
        json!({"error":{"code":-32081,"message":"TurnChangesRevisionConflict"}}),
    ]);
    let (load, origin) = open(&mut app);
    app.update_from_origin(origin, diff::execute(&mut client, load).await);
    assert!(render(&app, 80, 24).contains("── 差异 "));
    let read = select_second_file(&mut app);
    app.update_from_origin(origin, diff::execute(&mut client, read).await);
    assert!(render(&app, 80, 24).contains("重新运行 /diff"));
    assert_eq!(requests.lock().unwrap().len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn diff_does_not_display_partial_or_binary_text() {
    for (binary, truncated, notice) in [
        (true, false, "Binary file."),
        (false, true, "File is too large"),
    ] {
        let mut app = app();
        let (mut client, _) = client(vec![
            json!({"result":summary()}),
            json!({"result":{
                "path":"src/main.rs","binary":binary,"truncated":truncated,
                "before":"partial original","after":"partial modified",
            }}),
        ]);
        let (load, origin) = open(&mut app);
        app.update_from_origin(origin, diff::execute(&mut client, load).await);
        let read = select_second_file(&mut app);
        app.update_from_origin(origin, diff::execute(&mut client, read).await);
        let screen = render(&app, 80, 24);
        assert!(screen.contains(notice), "{screen}");
        assert!(!screen.contains("partial modified"), "{screen}");
    }
}

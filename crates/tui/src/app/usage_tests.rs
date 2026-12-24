use super::App;
use super::AppCommand;
use super::CommandPanel;
use super::dispatch::execute_product_command;
use crate::config::Event as ConfigEvent;
use crate::config::TerminalSettings;
use crate::keymap::KeyEvent;
use crate::nls::Language;
use crate::terminal::ScreenMode;
use crate::thread::Command as ThreadCommand;
use crate::thread::composer::SlashCommandInvocation;
use crate::widgets::list_selection::pointer_target_at;
use ash_app_server_client::AppServerClient;
use ash_app_server_client::ClientError;
use ash_app_server_client::JsonRpcTransport;
use crossterm::event::KeyCode;
use crossterm::event::KeyModifiers;
use ratatui::Terminal;
use ratatui::backend::TestBackend;
use ratatui::layout::Position;
use ratatui::layout::Rect;
use serde_json::Value;
use serde_json::json;
use std::collections::VecDeque;
use std::path::Path;
use std::sync::Arc;
use std::sync::Mutex;
use unicode_width::UnicodeWidthStr;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_displays_xai_credits_without_rounding_or_inventing_missing_balances() {
    let accounts = json!({"revision":"1","accounts":[{"provider":"xai-subscription","accountId":"xai-1","status":"ready","credentialRevision":"1"}]});
    let data = json!({"provider":"xai-subscription","accountId":"xai-1","plan":"SuperGrok Heavy","limits":[],"credits":null,
        "xai":{"usedPercent":12.125,"allowed":true,"periodType":"USAGE_PERIOD_TYPE_WEEKLY","periodEnd":"2026-09-28T00:00:00Z","prepaidCents":"9007199254740993","onDemandUsedCents":"0"}});
    let (mut client, requests) = client(vec![accounts, data]);
    let mut app = App::new();
    open_quotas(&mut app, &mut client).await;
    assert_eq!(
        requests.lock().unwrap()[1],
        json!({"method":"account/rateLimits/read","params":{"provider":"xai-subscription","accountId":"xai-1"}})
    );
    let screen = render(&app, 90, 30);
    assert!(screen.contains("12.125%"));
    assert!(screen.contains("xAI plan  ·  SuperGrok Heavy"));
    assert!(screen.contains("USD 90071992547409.93"));
    assert!(screen.contains("Not reported"));
    assert!(!screen.contains("Auto top-up"));
    assert!(!screen.contains("Manage billing"));
    crate::tui_assert_snapshot!(app = &app; "usage_xai", screen);
    app.handle_key(key(KeyCode::Esc));
    assert!(app.command_panel().is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_displays_kimi_plan_and_only_the_returned_quota_windows() {
    let accounts = json!({"revision":"1","accounts":[{"provider":"kimi-subscription","accountId":"current","status":"ready","credentialRevision":"1"}]});
    let data = json!({"provider":"kimi-subscription","accountId":"current","plan":"Allegro","limits":[
        {"id":"five-hour","name":"5-hour limit","model":null,"allowed":null,"limitReached":false,"primary":{"usedPercent":13,"windowSeconds":18000,"resetsAt":1790553600},"secondary":null},
        {"id":"monthly","name":"Monthly limit","model":null,"allowed":null,"limitReached":false,"primary":{"usedPercent":1,"windowSeconds":0,"resetsAt":null},"secondary":null}
    ],"credits":null});
    let (mut client, requests) = client(vec![accounts, data]);
    let mut app = App::new();
    open_quotas(&mut app, &mut client).await;
    assert_eq!(
        requests.lock().unwrap()[1],
        json!({"method":"account/rateLimits/read","params":{"provider":"kimi-subscription","accountId":"current"}})
    );
    let screen = render(&app, 80, 28);
    assert!(screen.contains("Kimi plan"));
    assert!(screen.contains("Allegro"));
    assert!(screen.contains("5-hour limit"));
    assert!(screen.contains("Monthly limit"));
    assert!(screen.contains("Not reported"));
    assert!(!screen.contains("Weekly limit"));
    assert!(!screen.contains("Credits"));
    crate::tui_assert_snapshot!(app = &app; "usage_kimi", screen);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_opens_bigmodel_and_zai_coding_plan_tabs_with_reported_limits() {
    let accounts = json!({"revision":"1","accounts":[
        {"provider":"bigmodel-coding-plan","accountId":"bigmodel-1","status":"ready","credentialRevision":"1"},
        {"provider":"zai-coding-plan","accountId":"zai-1","status":"ready","credentialRevision":"1"}
    ]});
    let bigmodel = json!({"provider":"bigmodel-coding-plan","accountId":"bigmodel-1","plan":null,"limits":[
        {"id":"glm-0","name":"5-hour limit","model":null,"allowed":null,"limitReached":false,"primary":{"usedPercent":13,"windowSeconds":18000,"resetsAt":1790553600},"secondary":null}
    ],"credits":null});
    let zai = json!({"provider":"zai-coding-plan","accountId":"zai-1","plan":null,"limits":[
        {"id":"glm-0","name":"Weekly limit","model":null,"allowed":null,"limitReached":false,"primary":{"usedPercent":35,"windowSeconds":604800,"resetsAt":null},"secondary":null},
        {"id":"glm-1","name":"MCP limit","model":null,"allowed":null,"limitReached":false,"primary":{"usedPercent":2,"windowSeconds":0,"resetsAt":null},"secondary":null}
    ],"credits":null});
    let (mut client, requests) = client(vec![accounts, bigmodel, zai]);
    let mut app = App::new();
    open_quotas(&mut app, &mut client).await;
    assert_eq!(requests.lock().unwrap().len(), 3);
    assert_eq!(
        requests.lock().unwrap()[1]["params"]["provider"],
        "bigmodel-coding-plan"
    );
    assert_eq!(
        requests.lock().unwrap()[2]["params"]["provider"],
        "zai-coding-plan"
    );
    let bigmodel_screen = render(&app, 80, 28);
    assert!(bigmodel_screen.contains("BigModel plan  ·  Not reported"));
    assert!(bigmodel_screen.contains("87% left (13% used)"));
    crate::tui_assert_snapshot!(app = &app; "usage_bigmodel", bigmodel_screen);
    app.handle_key(key(KeyCode::Right));
    assert_eq!(
        app.list_selection()
            .unwrap()
            .selected_item()
            .unwrap()
            .label(),
        "Z.AI plan"
    );
    let zai_screen = render(&app, 80, 28);
    assert!(zai_screen.contains("Weekly limit"));
    assert!(zai_screen.contains("MCP limit"));
    crate::tui_assert_snapshot!(app = &app; "usage_zai", zai_screen);
    assert_eq!(
        crate::nls::localize(crate::nls::Language::Chinese, "BigModel plan"),
        "BigModel 套餐"
    );
    assert_eq!(
        crate::nls::localize(crate::nls::Language::Chinese, "MCP limit"),
        "MCP 额度"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_keeps_ready_subscription_visible_when_kimi_needs_reauthentication() {
    let accounts = json!({"revision":"1","accounts":[
        {"provider":"kimi-subscription","accountId":"current","status":"reauthenticationRequired","credentialRevision":"1"},
        {"provider":"chatgpt-subscription","accountId":"account-1","status":"ready","credentialRevision":"1"}
    ]});
    let (mut client, requests) = client(vec![accounts, quota()]);
    let mut app = App::new();
    open_quotas(&mut app, &mut client).await;
    let screen = render(&app, 80, 28);
    assert!(screen.contains("ChatGPT plan"));
    assert!(!screen.contains("Reconnect Kimi"));
    assert_eq!(requests.lock().unwrap().len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_keeps_successful_accounts_when_another_provider_query_fails() {
    let accounts = json!({"revision":"1","accounts":[
        {"provider":"bigmodel-coding-plan","accountId":"bigmodel-1","status":"ready","credentialRevision":"1"},
        {"provider":"chatgpt-subscription","accountId":"account-1","status":"ready","credentialRevision":"1"},
        {"provider":"xai-subscription","accountId":"xai-1","status":"ready","credentialRevision":"1"}
    ]});
    let requests = Arc::default();
    let replies = VecDeque::from([
        json!({"result":accounts}),
        json!({"error":{"code":-32030,"message":"AccountOperationFailed"}}),
        json!({"result":quota()}),
        json!({"error":{"code":-32030,"message":"AccountAuthenticationRequired"}}),
    ]);
    let transport = ScriptedTransport {
        replies: replies.clone(),
        requests: Arc::clone(&requests),
    };
    let mut client = AppServerClient::new(transport);
    let mut app = App::new();
    open_quotas(&mut app, &mut client).await;
    assert_eq!(requests.lock().unwrap().len(), 4);
    assert_eq!(
        app.list_selection()
            .unwrap()
            .selected_item()
            .unwrap()
            .description(),
        Some("Could not load account usage. Run /usage to retry.")
    );
    crate::tui_assert_snapshot!(app = &app; "usage_partial_failure", render(&app, 100, 24));
    app.handle_key(key(KeyCode::Right));
    assert_eq!(
        app.list_selection()
            .unwrap()
            .selected_item()
            .unwrap()
            .label(),
        "ChatGPT plan"
    );
    assert!(render(&app, 100, 24).contains("65% left (35% used)"));
    app.handle_key(key(KeyCode::Right));
    assert_eq!(
        app.list_selection()
            .unwrap()
            .selected_item()
            .unwrap()
            .description(),
        Some("Reconnect the account in /config > Providers.")
    );
    app.handle_key(key(KeyCode::Left));
    app.handle_key(key(KeyCode::Left));
    assert_eq!(
        app.list_selection()
            .unwrap()
            .selected_item()
            .unwrap()
            .description(),
        Some("Could not load account usage. Run /usage to retry.")
    );
    app.handle_key(key(KeyCode::Esc));
    let mut settings = TerminalSettings::default();
    settings.set_language(crate::nls::Language::Chinese);
    settings.set_screen_mode(ScreenMode::Inline);
    app.update(ConfigEvent::SettingsReceived(settings));
    let mut client = AppServerClient::new(ScriptedTransport {
        replies,
        requests: Arc::default(),
    });
    open_quotas(&mut app, &mut client).await;
    let screen = render(&app, 100, 24);
    assert!(
        screen.contains("无法读取账号额度，请运行 /usage 重试。"),
        "{screen}"
    );
    crate::tui_assert_snapshot!(app = &app; "usage_partial_failure_chinese_inline", screen);
    app.handle_key(key(KeyCode::Esc));
    assert!(app.command_panel().is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_displays_a_single_failed_account_in_its_own_panel() {
    let mut client = AppServerClient::new(ScriptedTransport {
        replies: VecDeque::from([
            json!({"result":account("ready")}),
            json!({"error":{"code":-32030,"message":"AccountChanged"}}),
        ]),
        requests: Arc::default(),
    });
    let mut app = App::new();
    open_quotas(&mut app, &mut client).await;
    assert_eq!(
        app.list_selection()
            .unwrap()
            .selected_item()
            .unwrap()
            .description(),
        Some("Account changed. Run /usage again.")
    );
    crate::tui_assert_snapshot!(app = &app; "usage_account_changed", render(&app, 100, 20));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_command_reads_the_selected_account_and_renders_both_screen_modes() {
    let mut app = App::new();
    let invocation = submit(&mut app);
    assert!(invocation.arguments.is_empty());
    let (mut client, requests) = client(vec![context_result(), account("ready"), quota()]);
    let output = execute_product_command(None, &mut client, Path::new("."), invocation)
        .await
        .unwrap();
    assert!(output.conversation.is_none());
    assert!(output.conversation_change.is_none());
    assert_eq!(
        requests.lock().unwrap().as_slice(),
        &[
            json!({"method":"context/read", "params":{"detail":"usage","scope":{"type":"environment"}}})
        ]
    );
    for event in output.events {
        app.update(event);
    }
    let context = render(&app, 80, 28);
    assert!(context.contains("400 tokens used"));
    assert!(!context.contains("ChatGPT plan"));
    crate::tui_assert_snapshot!(app = &app; "usage_context_fullscreen", context);
    select_quotas(&mut app);
    app.update(crate::usage::read_quotas(&mut client).await);
    assert_eq!(
        &requests.lock().unwrap()[1..],
        &[
            json!({"method":"account/read", "params":{}}),
            json!({"method":"account/rateLimits/read", "params":{"provider":"chatgpt-subscription", "accountId":"account-1"}}),
        ]
    );
    let selection = app.command_panel().unwrap().list_selection().unwrap();
    assert!(
        selection
            .visible_items()
            .iter()
            .all(|item| item.id().is_none())
    );
    assert_eq!(
        selection.visible_items()[2].description(),
        Some("65% left (35% used)")
    );
    let body = Rect::new(0, 0, 80, 24);
    for y in 0..24 {
        for x in 0..80 {
            assert_eq!(
                pointer_target_at(selection, Rect::default(), body, Position::new(x, y)),
                None
            );
        }
    }
    crate::tui_assert_snapshot!(app = &app; "usage_fullscreen", render(&app, 80, 28));
    crate::tui_assert_snapshot!(app = &app; "usage_narrow", render(&app, 48, 28));
    set_mode(&mut app, ScreenMode::Inline);
    crate::tui_assert_snapshot!(app = &app; "usage_inline", render(&app, 80, 24));
    assert!(app.handle_key(key(KeyCode::Enter)).is_none());
    assert!(matches!(app.command_panel(), Some(CommandPanel::Usage(_))));
    app.handle_key(key(KeyCode::Esc));
    assert!(app.command_panel().is_none());
    crate::tui_assert_snapshot!(app = &app; "usage_dismissed", render(&app, 80, 16));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_opens_on_the_first_enter_when_typed_or_selected_from_completion() {
    for mode in [ScreenMode::Fullscreen, ScreenMode::Inline] {
        for (text, move_inside_name) in [("/usage", false), ("/us", false), ("/usage", true)] {
            let mut app = App::new();
            set_mode(&mut app, mode);
            for character in text.chars() {
                assert_eq!(app.handle_key(key(KeyCode::Char(character))), None);
            }
            if move_inside_name {
                assert_eq!(app.handle_key(key(KeyCode::Left)), None);
            }
            let Some(AppCommand::Thread(ThreadCommand::ExecuteProductCommand(invocation))) =
                app.handle_key(key(KeyCode::Enter))
            else {
                panic!(
                    "Enter should execute /usage from {text}, draft: {:?}",
                    app.input()
                );
            };
            assert_eq!(invocation.command.name, "usage");
            assert!(invocation.arguments.is_empty());
            assert!(app.input().is_empty());

            let (mut client, requests) = client(vec![context_result()]);
            let output = execute_product_command(None, &mut client, Path::new("."), invocation)
                .await
                .unwrap();
            for event in output.events {
                app.update(event);
            }
            assert!(matches!(app.command_panel(), Some(CommandPanel::Usage(_))));
            assert!(render(&app, 80, 28).contains("400 tokens used"));
            assert_eq!(requests.lock().unwrap().len(), 1);
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_keeps_chatgpt_and_xai_in_separate_keyboard_selectable_groups() {
    let mut accounts = account("ready");
    accounts["accounts"].as_array_mut().unwrap().push(json!({"provider":"xai-subscription","accountId":"xai-1","status":"ready","credentialRevision":"1"}));
    let (mut client, requests) = client(vec![
        accounts,
        quota(),
        json!({"provider":"xai-subscription","accountId":"xai-1","plan":null,"limits":[],"credits":null,"xai":{"allowed":false,"usedPercent":105.125}}),
    ]);
    let mut app = App::new();
    open_quotas(&mut app, &mut client).await;
    assert_eq!(requests.lock().unwrap().len(), 3);
    assert_eq!(
        requests.lock().unwrap()[2]["params"]["provider"],
        "xai-subscription"
    );
    assert!(render(&app, 80, 28).contains("ChatGPT plan"));
    app.handle_key(key(KeyCode::Right));
    let selection = app.list_selection().unwrap();
    assert!(selection.items_focused());
    assert_eq!(selection.selected_item().unwrap().label(), "xAI plan");
    let screen = render(&app, 80, 28);
    assert!(screen.contains("xAI plan"));
    assert!(screen.contains("105.125%"));
    assert!(screen.contains("Unavailable"));
    crate::tui_assert_snapshot!(app = &app; "usage_subscriptions", screen);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_missing_fields_stay_unknown_and_additional_limits_can_be_scrolled() {
    let mut data = quota();
    data["credits"] = Value::Null;
    data["limits"][0]["primary"] = Value::Null;
    data["limits"][0]["secondary"] = Value::Null;
    data["limits"].as_array_mut().unwrap().push(json!({
        "id":"review", "name":"Code review", "model":null, "allowed":false,
        "limitReached":true, "primary":{"usedPercent":100,"windowSeconds":604800,"resetsAt":2000000000},"secondary":null
    }));
    let (mut client, _) = client(vec![account("ready"), data]);
    let mut app = App::new();
    open_quotas(&mut app, &mut client).await;
    let items = app
        .command_panel()
        .unwrap()
        .list_selection()
        .unwrap()
        .visible_items();
    assert_eq!(items[2].description(), Some("Not reported"));
    assert_eq!(items.last().unwrap().description(), Some("Not reported"));
    crate::tui_assert_snapshot!(app = &app; "usage_missing_and_exhausted", render(&app, 80, 28));
    for _ in 0..12 {
        app.handle_key(key(KeyCode::Down));
    }
    assert_eq!(
        app.command_panel()
            .unwrap()
            .list_selection()
            .unwrap()
            .selected_visible_index(),
        Some(7)
    );
    let screen = render(&app, 48, 11);
    assert!(screen.contains("Credits"));
    assert!(!screen.contains("ChatGPT plan"));
    crate::tui_assert_snapshot!(app = &app; "usage_scrolled", screen);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_requires_a_ready_chatgpt_account_before_querying_quota() {
    for (name, accounts, expected) in [
        (
            "usage_signed_out",
            json!({"revision":"1","accounts":[]}),
            "Sign in to a subscription",
        ),
        (
            "usage_reauthentication",
            account("reauthenticationRequired"),
            "Reconnect ChatGPT",
        ),
    ] {
        let (mut client, requests) = client(vec![accounts]);
        let mut app = App::new();
        open_quotas(&mut app, &mut client).await;
        assert_eq!(requests.lock().unwrap().len(), 1);
        let screen = render(&app, 80, 20);
        assert!(screen.contains(expected));
        crate::tui_assert_snapshot!(app = &app; name, screen);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_loading_failure_and_late_results_preserve_the_current_panel() {
    let mut app = App::new();
    open_context(&mut app).await;
    assert_eq!(
        app.handle_key(key(KeyCode::Tab)),
        Some(AppCommand::Usage(crate::usage::Command::ReadQuotas))
    );
    let generation = app.panels().generation();
    crate::tui_assert_snapshot!(app = &app; "usage_loading", render(&app, 80, 20));
    let transport = ScriptedTransport {
        replies: VecDeque::from([json!({"error":{
            "code":-32030, "message":"AccountOperationFailed", "data":{"message":"ChatGPT usage query failed"}
        }})]),
        requests: Arc::default(),
    };
    let mut client = AppServerClient::new(transport);
    assert_eq!(app.handle_key(key(KeyCode::Tab)), None);
    assert!(render(&app, 80, 20).contains("400 tokens used"));
    app.update_for_panel(generation, crate::usage::read_quotas(&mut client).await);
    assert!(render(&app, 80, 20).contains("400 tokens used"));
    assert_eq!(app.handle_key(key(KeyCode::Tab)), None);
    crate::tui_assert_snapshot!(app = &app; "usage_failed", render(&app, 80, 20));
    app.handle_key(key(KeyCode::Esc));
    app.open_command_panel(CommandPanel::loading("Settings", "Loading…"));
    let (mut client, _) = self::client(vec![account("ready"), quota()]);
    app.update_for_panel(generation, crate::usage::read_quotas(&mut client).await);
    assert_eq!(
        app.command_panel().unwrap().body().title(app.language()),
        "Settings"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_context_read_failure_does_not_block_account_quotas() {
    let mut app = App::new();
    let mut settings = TerminalSettings::default();
    settings.set_language(Language::Chinese);
    settings.set_screen_mode(ScreenMode::Inline);
    app.update(ConfigEvent::SettingsReceived(settings));
    let mut client = AppServerClient::new(ScriptedTransport {
        replies: VecDeque::from([
            json!({"error":{"code":-32030,"message":"ContextUnavailable"}}),
            json!({"result":account("ready")}),
            json!({"result":quota()}),
        ]),
        requests: Arc::default(),
    });
    app.update(crate::usage::open(&mut client, None).await);
    let screen = render(&app, 80, 24);
    assert!(screen.contains("无法读取上下文用量"), "{screen}");
    assert!(screen.contains("账户额度"));
    select_quotas(&mut app);
    app.update(crate::usage::read_quotas(&mut client).await);
    assert!(render(&app, 80, 24).contains("ChatGPT 套餐"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[cfg(feature = "in-process-tests")]
#[ignore = "Queries real ChatGPT usage through the local App Server using the installed Codex login"]
async fn live_usage_command_through_local_app_server() {
    let _guard = crate::test_support::in_process_test_guard();
    let codex_names = if cfg!(windows) {
        vec!["codex.exe", "codex.cmd", "codex.bat"]
    } else {
        vec!["codex"]
    };
    assert!(
        std::env::var_os("PATH").is_some_and(|paths| std::env::split_paths(&paths).any(
            |directory| codex_names
                .iter()
                .any(|name| directory.join(name).is_file())
        )),
        "installed Codex is required so production keeps auth read-only"
    );
    let codex_home = std::env::var_os("CODEX_HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| dirs::home_dir().unwrap().join(".codex"));
    let before = zeroize::Zeroizing::new(
        std::fs::read(codex_home.join("auth.json"))
            .expect("existing file-based Codex auth is required"),
    );
    let profile = tempfile::tempdir().unwrap();
    let mut client = ash_app_server_client::start_in_process_client(
        crate::test_support::in_process_options(
            profile.path(),
            ash_app_server_protocol::protocol::common::ClientInfo {
                name: "ash-usage-test".into(),
                version: "1".into(),
            },
        )
        .with_codex_home(codex_home.clone())
        .without_built_in_skills(),
    )
    .unwrap();
    let accounts = client.read_accounts().unwrap();
    assert!(
        accounts.accounts.iter().any(|account| {
            account.provider == "chatgpt-subscription"
                && account.status
                    == ash_app_server_protocol::protocol::account::AccountStatusDto::Ready
        }),
        "live ChatGPT login must be ready: {:?}",
        accounts
            .accounts
            .iter()
            .map(|account| (&account.provider, account.status))
            .collect::<Vec<_>>()
    );
    let mut app = App::new();
    let invocation = submit(&mut app);
    let result = execute_product_command(None, &mut client, profile.path(), invocation);
    let after = zeroize::Zeroizing::new(std::fs::read(codex_home.join("auth.json")).unwrap());
    assert!(*before == *after, "source auth.json changed during /usage");
    let output = result.expect("live /usage must succeed through the production App Server");
    assert!(output.conversation.is_none());
    for event in output.events {
        app.update(event);
    }
    select_quotas(&mut app);
    app.update(crate::usage::read_quotas(&mut client).await);
    let tabs = app.list_selection().unwrap().tabs().len();
    let mut screens = Vec::new();
    for _ in 0..tabs {
        screens.push(render(&app, 100, 30));
        if app
            .list_selection()
            .unwrap()
            .visible_items()
            .iter()
            .any(|item| item.label() == "ChatGPT plan")
        {
            break;
        }
        app.handle_key(key(KeyCode::Right));
    }
    let selection = app.command_panel().unwrap().list_selection().unwrap();
    assert!(
        selection
            .visible_items()
            .iter()
            .any(|item| item.label() == "ChatGPT plan"),
        "{}",
        screens.join("\n")
    );
    assert!(selection.visible_items().iter().any(|item| {
        item.description()
            .is_some_and(|text| text.contains("% left"))
    }));
    for item in selection.visible_items() {
        println!(
            "{}: {}",
            item.label(),
            item.description().unwrap_or_default()
        );
    }
    assert!(render(&app, 100, 40).contains("% left"));
}

fn context_result() -> Value {
    serde_json::to_value(
        ash_app_server_protocol::protocol::model::ContextReadResult {
            context: ash_protocol::ModelContextInspection {
                compaction_policy: Default::default(),
                model: None,
                estimated_tokens: 400,
                estimator_revision: "test".into(),
                categories: vec![],
                allocation: None,
                latest_request: None,
            },
            tool_definitions: vec![],
        },
    )
    .unwrap()
}

async fn open_context(app: &mut App) {
    let (mut stub, _) = client(vec![context_result()]);
    app.update(crate::usage::open(&mut stub, None).await);
}

fn select_quotas(app: &mut App) {
    assert_eq!(
        app.handle_key(key(KeyCode::Tab)),
        Some(AppCommand::Usage(crate::usage::Command::ReadQuotas))
    );
    assert_eq!(app.handle_key(key(KeyCode::Down)), None);
}

async fn open_quotas(app: &mut App, client: &mut AppServerClient<ScriptedTransport>) {
    open_context(app).await;
    select_quotas(app);
    app.update(crate::usage::read_quotas(client).await);
}

fn submit(app: &mut App) -> SlashCommandInvocation {
    app.insert_text("/usage");
    let command = app
        .handle_key(key(KeyCode::Enter))
        .expect("/usage must emit a command");
    assert_eq!(command.panel_title(), Some("Usage"));
    let AppCommand::Thread(ThreadCommand::ExecuteProductCommand(invocation)) = command else {
        panic!("/usage must use the product dispatcher");
    };
    assert_eq!(invocation.command.name, "usage");
    invocation
}

fn key(code: KeyCode) -> KeyEvent {
    KeyEvent::new(code, KeyModifiers::NONE)
}

fn set_mode(app: &mut App, mode: ScreenMode) {
    let mut settings = TerminalSettings::default();
    settings.set_screen_mode(mode);
    app.update(ConfigEvent::SettingsReceived(settings));
}

fn account(status: &str) -> Value {
    json!({"revision":"1","accounts":[{"provider":"chatgpt-subscription","accountId":"account-1",
        "email":null,"displayName":null,"organization":null,"plan":"pro","status":status,"credentialRevision":"1"}]})
}

fn quota() -> Value {
    json!({"provider":"chatgpt-subscription","accountId":"account-1","plan":"pro","limits":[{
        "id":"codex","name":null,"model":null,"allowed":true,"limitReached":false,
        "primary":{"usedPercent":35,"windowSeconds":18000,"resetsAt":2000000000},
        "secondary":{"usedPercent":80,"windowSeconds":604800,"resetsAt":2000500000}}],
        "credits":{"hasCredits":true,"unlimited":false,"balance":"10.25"}})
}

type Requests = Arc<Mutex<Vec<Value>>>;

fn client(results: Vec<Value>) -> (AppServerClient<ScriptedTransport>, Requests) {
    let requests = Arc::default();
    let transport = ScriptedTransport {
        replies: results
            .into_iter()
            .map(|result| json!({"result":result}))
            .collect(),
        requests: Arc::clone(&requests),
    };
    (AppServerClient::new(transport), requests)
}

struct ScriptedTransport {
    replies: VecDeque<Value>,
    requests: Requests,
}

impl JsonRpcTransport for ScriptedTransport {
    async fn round_trip(&mut self, request: &str) -> Result<String, ClientError> {
        let request: Value = serde_json::from_str(request).unwrap();
        self.requests
            .lock()
            .unwrap()
            .push(json!({"method":request["method"],"params":request["params"]}));
        let mut reply = self
            .replies
            .pop_front()
            .expect("unexpected backend request");
        reply["id"] = request["id"].clone();
        reply["jsonrpc"] = json!("2.0");
        Ok(reply.to_string())
    }
}

pub(super) fn render(app: &App, width: u16, height: u16) -> String {
    let mut terminal = Terminal::new(TestBackend::new(width, height)).unwrap();
    terminal
        .draw(|frame| super::frame::draw(frame, app))
        .unwrap();
    let buffer = terminal.backend().buffer();
    (0..height)
        .map(|row| {
            let mut text = String::new();
            let mut column = 0;
            while column < width {
                let symbol = buffer[(column, row)].symbol();
                text.push_str(symbol);
                column = column.saturating_add(
                    u16::try_from(UnicodeWidthStr::width(symbol).max(1)).unwrap_or(1),
                );
            }
            text.trim_end().to_owned()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_displays_start_plan_model_buckets_in_both_screen_modes() {
    for (mode, language, snapshot) in [
        (
            ScreenMode::Fullscreen,
            Language::English,
            "start_plan_usage_fullscreen",
        ),
        (
            ScreenMode::Inline,
            Language::English,
            "start_plan_usage_inline",
        ),
        (
            ScreenMode::Fullscreen,
            Language::Chinese,
            "start_plan_usage_chinese_fullscreen",
        ),
        (
            ScreenMode::Inline,
            Language::Chinese,
            "start_plan_usage_chinese_inline",
        ),
    ] {
        let accounts = json!({"revision":"1","accounts":[{"provider":"bigmodel-start-plan","accountId":"start-user","status":"ready","credentialRevision":"1"}]});
        let usage = json!({"provider":"bigmodel-start-plan","accountId":"start-user","plan":"Start Trial","credits":null,"limits":[{
            "id":"bucket","name":"GLM-5.3-Flash","model":"glm-5.3-flash","allowed":true,"limitReached":false,
            "primary":{"usedPercent":25,"windowSeconds":86400,"resetsAt":1790956800},"secondary":null}]});
        let (mut client, requests) = client(vec![accounts, usage]);
        let mut app = App::new();
        let mut settings = TerminalSettings::default();
        settings.set_screen_mode(mode);
        settings.set_language(language);
        app.update(ConfigEvent::SettingsReceived(settings));
        open_quotas(&mut app, &mut client).await;
        assert_eq!(
            requests.lock().unwrap()[1],
            json!({"method":"account/rateLimits/read","params":{"provider":"bigmodel-start-plan","accountId":"start-user"}})
        );
        let screen = render(&app, 80, 28);
        assert!(screen.contains("Start Trial"));
        assert!(screen.contains("GLM-5.3-Flash"));
        let selection = app.list_selection().unwrap();
        assert!(selection.visible_items()[1].section_heading());
        assert!(
            !selection
                .visible_items()
                .iter()
                .any(|item| matches!(item.label(), "Model" | "模型"))
        );
        app.handle_key(key(KeyCode::Down));
        assert!(
            app.list_selection()
                .unwrap()
                .selected_item()
                .unwrap()
                .description()
                .unwrap()
                .contains("75%")
        );
        app.handle_key(key(KeyCode::Up));
        crate::tui_assert_snapshot!(app = &app; snapshot, screen);
        crate::tui_assert_snapshot!(app = &app; format!("{snapshot}_narrow"), render(&app, 48, 28));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn usage_separates_main_and_reserve_quotas_and_skips_headings_during_navigation() {
    for (mode, language, snapshot) in [
        (
            ScreenMode::Fullscreen,
            Language::English,
            "usage_reserve_fullscreen",
        ),
        (
            ScreenMode::Inline,
            Language::English,
            "usage_reserve_inline",
        ),
        (
            ScreenMode::Fullscreen,
            Language::Chinese,
            "usage_reserve_chinese_fullscreen",
        ),
        (
            ScreenMode::Inline,
            Language::Chinese,
            "usage_reserve_chinese_inline",
        ),
    ] {
        let mut data = quota();
        data["limits"].as_array_mut().unwrap().push(json!({
            "id":"gpt-reserve", "name":"gpt-reserve", "model":"gpt-5.6-luna", "allowed":true,
            "limitReached":false, "primary":{"usedPercent":0,"windowSeconds":604800,"resetsAt":2000500000},"secondary":null
        }));
        let (mut client, _) = client(vec![account("ready"), data]);
        let mut app = App::new();
        let mut settings = TerminalSettings::default();
        settings.set_screen_mode(mode);
        settings.set_language(language);
        app.update(ConfigEvent::SettingsReceived(settings));
        open_quotas(&mut app, &mut client).await;
        let selection = app.list_selection().unwrap();
        let headings: Vec<_> = selection
            .visible_items()
            .iter()
            .filter(|item| item.section_heading())
            .map(|item| item.label())
            .collect();
        assert_eq!(
            headings,
            match language {
                Language::Chinese => vec!["Codex 额度", "gpt-reserve 额度"],
                Language::English => vec!["Codex quota", "gpt-reserve quota"],
                Language::Japanese => vec!["Codex の利用上限", "gpt-reserve の利用上限"],
                Language::French => vec!["Quota Codex", "Quota gpt-reserve"],
            }
        );
        assert!(
            selection
                .visible_items()
                .iter()
                .any(|item| item.description() == Some("gpt-5.6-luna"))
        );
        crate::tui_assert_snapshot!(app = &app; snapshot, render(&app, 80, 28));
        crate::tui_assert_snapshot!(app = &app; format!("{snapshot}_narrow"), render(&app, 48, 28));

        let mut terminal = Terminal::new(TestBackend::new(80, 28)).unwrap();
        terminal
            .draw(|frame| super::frame::draw(frame, &app))
            .unwrap();
        let buffer = terminal.backend().buffer();
        let (heading_cell, heading_row) = (0..28)
            .flat_map(|row| (0..75).map(move |column| (column, row)))
            .find(|&(column, row)| {
                ["C", "o", "d", "e", "x"]
                    .iter()
                    .enumerate()
                    .all(|(offset, symbol)| {
                        buffer[(column + offset as u16, row)].symbol() == *symbol
                    })
            })
            .unwrap();
        assert!(
            buffer[(heading_cell, heading_row)]
                .modifier
                .contains(ratatui::style::Modifier::BOLD)
        );

        for _ in 0..5 {
            app.handle_key(key(KeyCode::Down));
            assert!(
                !app.list_selection()
                    .unwrap()
                    .selected_item()
                    .unwrap()
                    .section_heading()
            );
        }
        assert_eq!(
            app.list_selection()
                .unwrap()
                .selected_item()
                .unwrap()
                .description(),
            Some("gpt-5.6-luna")
        );
        app.handle_key(key(KeyCode::Up));
        assert_eq!(
            app.list_selection()
                .unwrap()
                .selected_item()
                .unwrap()
                .description(),
            Some("2033-05-23 22:26 UTC")
        );
        app.handle_key(key(KeyCode::Esc));
        assert!(app.command_panel().is_none());
    }
}

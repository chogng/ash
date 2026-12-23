//! Exercise the shipped plugin entry point, including its real process and pipes.

use anyhow::Context;
use anyhow::Result;
use ash_plugin_host::MAX_INSTANCES;
use ash_plugin_host::PluginProcess;
use ash_plugin_host::protocol::ErrorCode;
use ash_plugin_host::protocol::HostMessage;
use ash_plugin_host::protocol::MAX_METHOD;
use ash_plugin_host::protocol::MAX_PENDING_PROMISES;
use ash_plugin_host::protocol::MAX_RESULT;
use ash_plugin_host::protocol::MAX_SCRIPT_ERROR_BYTES;
use ash_plugin_host::protocol::MAX_SOURCE;
use ash_plugin_host::protocol::Packet;
use ash_plugin_host::protocol::PluginScriptError;
use ash_plugin_host::protocol::ReturnMode;
use ash_plugin_host::protocol::RuntimeMessage;
use futures::SinkExt;
use futures::StreamExt;
use std::collections::BTreeSet;
use std::time::Duration;
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

const DEADLINE: Duration = Duration::from_secs(8);

struct Client(PluginProcess);

impl Client {
    async fn start() -> Result<Self> {
        let binary = cargo_bin::cargo_bin!("ash-code-mode-host")?;
        let token = CancellationToken::new();
        Ok(Self(
            timeout(DEADLINE, PluginProcess::spawn(&binary, &token)).await??,
        ))
    }

    async fn send(&mut self, instance: u64, message: HostMessage) -> Result<()> {
        let data = serde_json::to_vec(&Packet { instance, message })?;
        timeout(DEADLINE, self.0.pipes().0.send(data.as_slice())).await??;
        Ok(())
    }

    async fn next(&mut self, expected: u64) -> Result<RuntimeMessage> {
        let frame = timeout(DEADLINE, self.0.pipes().1.next())
            .await?
            .context("plugin disconnected")??;
        let packet: Packet<RuntimeMessage> = serde_json::from_slice(&frame)?;
        assert_eq!(packet.instance, expected);
        Ok(packet.message)
    }

    async fn load(&mut self, instance: u64, source: &str) -> Result<()> {
        self.send(
            instance,
            HostMessage::Initialize {
                source: source.into(),
            },
        )
        .await?;
        assert_eq!(self.next(instance).await?, RuntimeMessage::Initialized {});
        Ok(())
    }

    async fn call(&mut self, instance: u64, id: u64, name: &str, mode: ReturnMode) -> Result<()> {
        self.send(
            instance,
            HostMessage::Dispatch {
                id,
                export: name.into(),
                return_mode: mode,
            },
        )
        .await
    }

    async fn reply(&mut self, instance: u64, id: u64, expected: &str) -> Result<()> {
        assert_eq!(
            self.next(instance).await?,
            RuntimeMessage::Reply {
                id,
                value: expected.into()
            }
        );
        Ok(())
    }

    async fn failed(
        &mut self,
        instance: u64,
        expected: ErrorCode,
    ) -> Result<Option<PluginScriptError>> {
        let message = self.next(instance).await?;
        let RuntimeMessage::Error { code, script_error } = message else {
            anyhow::bail!("expected {expected:?} on instance {instance}, got {message:?}");
        };
        assert_eq!(code, expected, "instance {instance}");
        assert_eq!(self.next(instance).await?, RuntimeMessage::Closed {});
        Ok(script_error)
    }

    async fn finish(mut self) -> Result<()> {
        let exit = timeout(DEADLINE, self.0.close()).await??;
        assert!(
            exit.group_termination_error.is_none() && exit.stderr_read_error.is_none(),
            "{exit:?}"
        );
        Ok(())
    }
}

#[tokio::test]
async fn module_state_only_changes_in_its_own_instance() -> Result<()> {
    let mut app = Client::start().await?;
    let code = "let history = ''; export default async () => history += '雪';";
    for id in [0, 7, 19] {
        app.load(id, code).await?;
    }
    for (id, expected) in [(7, "雪"), (7, "雪雪"), (0, "雪"), (19, "雪"), (7, "雪雪雪")] {
        app.call(id, 0, "default", ReturnMode::MaybeAsync).await?;
        app.reply(id, 0, expected).await?;
    }
    app.finish().await
}

#[tokio::test]
async fn checkpoints_distinguish_caught_rejections_from_failed_calls() -> Result<()> {
    let code = r#"
        export function handled() {
            const task = Promise.reject(Error("expected"));
            Promise.resolve().then(() => task.catch(() => {}));
            return "accepted";
        }
        export function rejected() {
            const task = Promise.reject(new Error("no value"));
            task.catch(() => {});
            return task;
        }
        export function detached() {
            void Promise.resolve().then(() => { throw Error("no value"); });
            return "ignored";
        }
        export const nonString = () => ({ toString: () => "coerced" });
    "#;
    let mut app = Client::start().await?;
    for (id, (method, mode, code_expected)) in [
        (
            "rejected",
            ReturnMode::MaybeAsync,
            ErrorCode::ExecutionFailed,
        ),
        ("rejected", ReturnMode::Sync, ErrorCode::InvalidResult),
        ("detached", ReturnMode::Sync, ErrorCode::ExecutionFailed),
        (
            "nonString",
            ReturnMode::MaybeAsync,
            ErrorCode::InvalidResult,
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let id = id as u64;
        app.load(id, code).await?;
        app.call(id, 44, "handled", ReturnMode::Sync).await?;
        app.reply(id, 44, "accepted").await?;
        app.call(id, 45, method, mode).await?;
        let diagnostic = app.failed(id, code_expected).await?;
        if code_expected == ErrorCode::ExecutionFailed {
            assert!(diagnostic.unwrap().message.contains("no value"));
        }
    }
    app.finish().await
}

#[tokio::test]
async fn a_sync_dispatch_can_release_a_full_set_of_deferred_replies() -> Result<()> {
    let mut app = Client::start().await?;
    app.load(
        31,
        r#"
        let publish;
        const data = new Promise(accept => publish = accept);
        export const subscribe = async () => (await data).toUpperCase();
        export const send = () => { publish("red"); return "sent"; };
    "#,
    )
    .await?;
    let mut outstanding = (0..MAX_PENDING_PROMISES as u64).collect::<BTreeSet<_>>();
    for &id in &outstanding {
        app.call(31, id, "subscribe", ReturnMode::MaybeAsync)
            .await?;
        assert_eq!(app.next(31).await?, RuntimeMessage::Pending { id });
    }
    app.call(31, u64::MAX, "send", ReturnMode::Sync).await?;
    app.reply(31, u64::MAX, "sent").await?;
    while !outstanding.is_empty() {
        let RuntimeMessage::Reply { id, value } = app.next(31).await? else {
            anyhow::bail!("lost a deferred reply");
        };
        assert_eq!(value, "RED");
        assert!(
            outstanding.remove(&id),
            "duplicate or unexpected reply {id}"
        );
    }
    app.finish().await
}

#[tokio::test]
async fn releasing_a_slot_discards_unsettled_work_and_permits_a_new_id() -> Result<()> {
    let mut app = Client::start().await?;
    let module = "export const sleep = () => new Promise(() => {})";
    let cap = MAX_INSTANCES as u64;
    for id in 1..=cap {
        app.load(id, module).await?;
    }
    app.call(3, 17, "sleep", ReturnMode::MaybeAsync).await?;
    assert_eq!(app.next(3).await?, RuntimeMessage::Pending { id: 17 });
    app.send(
        cap + 1,
        HostMessage::Initialize {
            source: module.into(),
        },
    )
    .await?;
    assert_eq!(app.next(cap + 1).await?, RuntimeMessage::Closed {});
    app.send(3, HostMessage::Close {}).await?;
    assert_eq!(app.next(3).await?, RuntimeMessage::Closed {});
    app.load(cap + 2, "export const wake = () => 'new'").await?;
    app.call(cap + 2, 17, "wake", ReturnMode::Sync).await?;
    app.reply(cap + 2, 17, "new").await?;
    app.finish().await
}

#[tokio::test]
async fn termination_interrupts_both_javascript_and_microtasks_before_the_next_turn() -> Result<()>
{
    let mut app = Client::start().await?;
    app.load(
        1,
        "let count = 0; export const tick = () => String(++count)",
    )
    .await?;
    for (id, body) in [
        (2, "for (;;) {}"),
        (
            3,
            "Promise.resolve().then(function spin() { Promise.resolve().then(spin) }); return 'early'",
        ),
    ] {
        app.load(id, &format!("export function block() {{ {body} }}"))
            .await?;
        app.call(id, 0, "block", ReturnMode::Sync).await?;
        app.call(1, id, "tick", ReturnMode::Sync).await?;
        assert!(
            app.failed(id, ErrorCode::ExecutionTimedOut)
                .await?
                .is_none()
        );
        app.reply(1, id, &(id - 1).to_string()).await?;
    }
    app.finish().await
}

#[tokio::test]
async fn rejects_host_access_during_module_evaluation() -> Result<()> {
    let mut app = Client::start().await?;
    let mut cases = vec![
        (
            "export * from 'missing'".to_string(),
            ErrorCode::InvalidProgram,
            "module imports are unavailable",
        ),
        (
            "await import('missing')".to_string(),
            ErrorCode::ExecutionFailed,
            "Not supported",
        ),
        (
            "eval('false')".to_string(),
            ErrorCode::ExecutionFailed,
            "EvalError",
        ),
        (
            "(function(){}).constructor('return 5')()".to_string(),
            ErrorCode::ExecutionFailed,
            "EvalError",
        ),
    ];
    for global in [
        "tools",
        "store",
        "exit",
        "process",
        "require",
        "WebAssembly",
        "Uint8Array",
        "ArrayBuffer",
        "SharedArrayBuffer",
        "DataView",
    ] {
        cases.push((
            format!("void {global}"),
            ErrorCode::ExecutionFailed,
            "is not defined",
        ));
    }
    for (index, (source, code, expected)) in cases.into_iter().enumerate() {
        let instance = index as u64;
        app.send(
            instance,
            HostMessage::Initialize {
                source: source.clone(),
            },
        )
        .await?;
        let error = app
            .failed(instance, code)
            .await?
            .context("missing evaluation error")?;
        assert!(
            error.message.contains(expected),
            "{source} did not report {expected}"
        );
    }
    app.finish().await
}

#[tokio::test]
async fn diagnostics_include_source_positions_and_clip_at_utf8_boundaries() -> Result<()> {
    let mut app = Client::start().await?;
    app.send(
        4,
        HostMessage::Initialize {
            source: "\nexport const = 7;".into(),
        },
    )
    .await?;
    let syntax = app.failed(4, ErrorCode::InvalidProgram).await?.unwrap();
    assert_eq!(syntax.line, Some(2));
    assert!(syntax.column.is_some_and(|pos| pos > 0));
    assert!(!syntax.truncated);
    app.load(
        5,
        r#"export function report() { throw Error("\u001b[2K" + "星".repeat(22000)); }"#,
    )
    .await?;
    app.call(5, 34, "report", ReturnMode::Sync).await?;
    let error = app.failed(5, ErrorCode::ExecutionFailed).await?.unwrap();
    assert!(error.truncated);
    assert!(error.message.contains("Error: \u{1b}[2K"));
    assert!(error.message.ends_with('星'));
    assert!((MAX_SCRIPT_ERROR_BYTES - 2..=MAX_SCRIPT_ERROR_BYTES).contains(&error.message.len()));
    app.finish().await
}

#[tokio::test]
async fn source_method_and_result_limits_count_encoded_bytes() -> Result<()> {
    let mut app = Client::start().await?;
    let valid = format!("export default () => '🪨'.repeat({});", MAX_RESULT / 4);
    let padded = format!("{}{}", " ".repeat(MAX_SOURCE - valid.len()), valid);
    app.load(6, &padded).await?;
    app.call(6, 12, "default", ReturnMode::Sync).await?;
    app.reply(6, 12, &"🪨".repeat(MAX_RESULT / 4)).await?;
    app.send(
        7,
        HostMessage::Initialize {
            source: padded + " ",
        },
    )
    .await?;
    assert!(app.failed(7, ErrorCode::InvalidProgram).await?.is_none());
    app.load(
        8,
        &format!("export default () => '界'.repeat({})", MAX_RESULT / 3 + 1),
    )
    .await?;
    app.call(8, 2, "default", ReturnMode::MaybeAsync).await?;
    assert!(app.failed(8, ErrorCode::QuotaExceeded).await?.is_none());
    app.call(6, 13, &"界".repeat(MAX_METHOD / 3 + 1), ReturnMode::Sync)
        .await?;
    assert!(app.failed(6, ErrorCode::QuotaExceeded).await?.is_none());
    app.finish().await
}

#[tokio::test]
async fn closing_an_active_module_discards_queued_work_and_leaves_the_peer_available() -> Result<()>
{
    let mut app = Client::start().await?;
    app.load(5, "export const busy = () => { for (;;) {} }")
        .await?;
    app.load(9, "export const read = () => 'still here'")
        .await?;
    app.call(5, 10, "busy", ReturnMode::Sync).await?;
    app.call(5, 11, "busy", ReturnMode::Sync).await?;
    app.send(5, HostMessage::Close {}).await?;
    app.call(9, 10, "read", ReturnMode::Sync).await?;
    assert_eq!(app.next(5).await?, RuntimeMessage::Closed {});
    app.reply(9, 10, "still here").await?;
    app.finish().await
}

#[tokio::test]
async fn a_pending_call_id_cannot_be_reused_until_the_promise_settles() -> Result<()> {
    let mut app = Client::start().await?;
    app.load(0, "export default async () => await new Promise(() => {})")
        .await?;
    app.call(0, 8, "default", ReturnMode::MaybeAsync).await?;
    assert_eq!(app.next(0).await?, RuntimeMessage::Pending { id: 8 });
    app.call(0, 8, "default", ReturnMode::MaybeAsync).await?;
    assert!(app.failed(0, ErrorCode::InvalidResult).await?.is_none());
    app.finish().await
}

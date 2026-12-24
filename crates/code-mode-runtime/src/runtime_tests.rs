use super::*;
use ash_code_mode_protocol::ToolCallId;
use ash_code_mode_protocol::{
    CellId, CodeModeLimits, CodeModeSessionId, CodeModeToolKind, EnabledTool, ExecuteRequest,
    NestedToolCall, OutputItem, RuntimeNotification, RuntimeResponse, WaitOutcome, WaitRequest,
};
use std::sync::Condvar;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

#[derive(Default)]
pub(super) struct RecordingInvoker {
    calls: Mutex<Vec<NestedToolCall>>,
}

impl ToolInvoker for RecordingInvoker {
    fn invoke(
        self: std::sync::Arc<Self>,
        call: NestedToolCall,
        reply: ash_code_mode_protocol::ToolCompletion,
    ) {
        std::thread::spawn(move || {
            let result = (|| -> Result<serde_json::Value, String> {
                self.calls.lock().unwrap().push(call);
                Ok(serde_json::json!({"value": "from-tool"}))
            })();
            reply.complete(result);
        });
    }

    fn notify(&self, _: RuntimeNotification) -> Result<(), String> {
        Ok(())
    }
}

fn request(session_id: &CodeModeSessionId, source: &str) -> ExecuteRequest {
    ExecuteRequest {
        session_id: session_id.clone(),
        tool_call_id: ToolCallId::new("outer-call").unwrap(),
        source: source.into(),
        enabled_tools: vec![EnabledTool {
            global_name: "echo".into(),
            tool_name: "echo_tool".into(),
            description: "Echoes an object".into(),
            kind: CodeModeToolKind::Function,
            input_schema: serde_json::json!({"type": "object"}),
        }],
        yield_time_ms: 1_000,
        max_output_tokens: None,
    }
}

fn runtime(invoker: &std::sync::Arc<RecordingInvoker>) -> (CodeModeRuntime, CodeModeSessionId) {
    let session_id = CodeModeSessionId::new("session-1").unwrap();
    let runtime = CodeModeRuntime::new(
        session_id.clone(),
        CodeModeLimits {
            max_execution_time_ms: 5_000,
            ..CodeModeLimits::default()
        },
        invoker.clone(),
    )
    .unwrap();
    (runtime, session_id)
}

fn wait_for_result(runtime: &CodeModeRuntime, cell_id: CellId) -> RuntimeResponse {
    for _ in 0..10 {
        let outcome = runtime
            .wait(WaitRequest {
                cell_id: cell_id.clone(),
                yield_time_ms: 1_000,
                max_output_tokens: None,
                terminate: false,
            })
            .unwrap();
        let WaitOutcome::LiveCell { response } = outcome else {
            panic!("cell disappeared");
        };
        if matches!(
            response,
            RuntimeResponse::Result { .. }
                | RuntimeResponse::Terminated { .. }
                | RuntimeResponse::Unknown { .. }
        ) {
            return response;
        }
    }
    panic!("cell did not finish")
}

#[test]
fn executes_javascript_and_keeps_store_in_the_session() {
    let invoker = std::sync::Arc::new(RecordingInvoker::default());
    let (runtime, session_id) = runtime(&invoker);
    let started = runtime
        .execute(request(
            &session_id,
            r#"store("answer", {"value": 42}); text(load("answer"));"#,
        ))
        .unwrap();
    let RuntimeResponse::Result { content_items, .. } = wait_for_result(&runtime, started.cell_id)
    else {
        panic!("expected result");
    };
    assert_eq!(
        content_items,
        vec![OutputItem::Text {
            text: r#"{"value":42}"#.into(),
        }]
    );
}

#[test]
fn reopening_a_session_does_not_reuse_cell_ids_for_late_tool_replies() {
    let invoker = std::sync::Arc::new(RecordingInvoker::default());
    let start = || {
        let (runtime, session_id) = runtime(&invoker);
        let started = runtime
            .execute(request(&session_id, "await tools.echo({})"))
            .unwrap();
        runtime.close();
        started.cell_id
    };
    assert_ne!(start(), start());
}

#[test]
fn read_only_cells_share_the_committed_snapshot_and_writers_detach() {
    let (runtime, session_id) = runtime(&std::sync::Arc::new(RecordingInvoker::default()));
    let run = |source| {
        let started = runtime.execute(request(&session_id, source)).unwrap();
        let RuntimeResponse::Result {
            content_items,
            error_text: None,
            ..
        } = wait_for_result(&runtime, started.cell_id)
        else {
            panic!("expected successful execution");
        };
        content_items
    };
    run("store('data', {n: 1})");
    let before = runtime.store_snapshot().unwrap();
    assert_eq!(
        run("const a = load('data'); a.n = 99; text(load('data').n)"),
        vec![OutputItem::Text { text: "1".into() }]
    );
    assert!(std::sync::Arc::ptr_eq(
        &before,
        &runtime.store_snapshot().unwrap()
    ));
    run("store('data', {n: 2})");
    assert_eq!(before["data"]["n"], 1);
    assert_eq!(runtime.store_snapshot().unwrap()["data"]["n"], 2);
}

#[test]
fn store_is_shared_by_runtimes_in_one_thread_session() {
    let invoker = std::sync::Arc::new(RecordingInvoker::default());
    let session_id = CodeModeSessionId::new("shared-session").unwrap();
    let store = CodeModeStore::new();
    let first_runtime = CodeModeRuntime::new_with_store(
        session_id.clone(),
        CodeModeLimits::default(),
        invoker.clone(),
        store.clone(),
    )
    .unwrap();
    let first = first_runtime
        .execute(request(&session_id, r#"store("answer", 42);"#))
        .unwrap();
    assert!(matches!(
        wait_for_result(&first_runtime, first.cell_id),
        RuntimeResponse::Result {
            error_text: None,
            ..
        }
    ));
    drop(first_runtime);

    let second_runtime = CodeModeRuntime::new_with_store(
        session_id.clone(),
        CodeModeLimits::default(),
        invoker,
        store,
    )
    .unwrap();
    let second = second_runtime
        .execute(request(&session_id, r#"text(load("answer"));"#))
        .unwrap();
    let RuntimeResponse::Result { content_items, .. } =
        wait_for_result(&second_runtime, second.cell_id)
    else {
        panic!("expected result");
    };
    assert_eq!(content_items, vec![OutputItem::Text { text: "42".into() }]);
}

#[test]
fn invokes_only_projected_tools() {
    let invoker = std::sync::Arc::new(RecordingInvoker::default());
    let (runtime, session_id) = runtime(&invoker);
    let started = runtime
        .execute(request(
            &session_id,
            r#"const value = await tools.echo({"input": true}); text(value.value);"#,
        ))
        .unwrap();
    let response = wait_for_result(&runtime, started.cell_id);
    assert!(matches!(
        response,
        RuntimeResponse::Result {
            error_text: None,
            ..
        }
    ));
    let calls = invoker.calls.lock().unwrap();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].global_name, "echo");
    assert_eq!(calls[0].input, serde_json::json!({"input": true}));
}

#[test]
fn all_tools_preserves_metadata_and_object_properties() {
    let invoker = std::sync::Arc::new(RecordingInvoker::default());
    let (runtime, session_id) = runtime(&invoker);
    let mut exec = request(
        &session_id,
        r#"
        if (!Array.isArray(ALL_TOOLS)) throw Error('metadata must be an array');
        for (const tool of ALL_TOOLS) {
            if (Object.getPrototypeOf(tool) !== Object.prototype) {
                throw Error('metadata must be an ordinary object');
            }
            if (Object.keys(tool).join(',') !== 'name,toolName,description,inputSchema') {
                throw Error('metadata fields or order changed');
            }
            for (const key of Object.keys(tool)) {
                const descriptor = Object.getOwnPropertyDescriptor(tool, key);
                if (!descriptor.writable || !descriptor.enumerable || !descriptor.configurable) {
                    throw Error('metadata field attributes changed');
                }
            }
        }
        const schema = ALL_TOOLS[0].inputSchema;
        if (!Object.hasOwn(schema, '__proto__') || Object.getPrototypeOf(schema) !== Object.prototype) {
            throw Error('schema keys must remain data');
        }
        text(ALL_TOOLS);
        "#,
    );
    exec.enabled_tools[0].description = "工具\"\n\0🦀".into();
    exec.enabled_tools[0].input_schema = serde_json::json!({
        "type": "object",
        "__proto__": {"unexpected": true},
        "properties": {"value": {"enum": [null, true, 42, "文本\"\n\0"]}},
    });
    exec.enabled_tools.push(EnabledTool {
        global_name: "other".into(),
        tool_name: "other_tool".into(),
        description: "Second tool".into(),
        kind: CodeModeToolKind::Function,
        input_schema: serde_json::json!({"type": "string"}),
    });
    let expected = serde_json::json!([
        {
            "name": "echo",
            "toolName": "echo_tool",
            "description": exec.enabled_tools[0].description,
            "inputSchema": exec.enabled_tools[0].input_schema,
        },
        {
            "name": "other",
            "toolName": "other_tool",
            "description": "Second tool",
            "inputSchema": {"type": "string"},
        },
    ]);
    let started = runtime.execute(exec).unwrap();
    let RuntimeResponse::Result {
        content_items,
        error_text,
        ..
    } = wait_for_result(&runtime, started.cell_id)
    else {
        panic!("expected result");
    };
    assert_eq!(error_text, None);
    let [OutputItem::Text { text }] = content_items.as_slice() else {
        panic!("expected metadata output");
    };
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(text).unwrap(),
        expected
    );
}

#[test]
fn all_tools_is_an_empty_array_when_no_tools_are_enabled() {
    let invoker = std::sync::Arc::new(RecordingInvoker::default());
    let (runtime, session_id) = runtime(&invoker);
    let mut exec = request(&session_id, "text(ALL_TOOLS);");
    exec.enabled_tools.clear();
    let started = runtime.execute(exec).unwrap();
    let RuntimeResponse::Result {
        content_items,
        error_text,
        ..
    } = wait_for_result(&runtime, started.cell_id)
    else {
        panic!("expected result");
    };
    assert_eq!(error_text, None);
    assert_eq!(content_items, vec![OutputItem::Text { text: "[]".into() }]);
}

#[test]
fn tools_keep_their_binding_when_called_with_another_receiver() {
    let invoker = std::sync::Arc::new(RecordingInvoker::default());
    let (runtime, session_id) = runtime(&invoker);
    let mut exec = request(
        &session_id,
        r#"
        if (Object.getPrototypeOf(tools) !== null || 'hasOwnProperty' in tools) {
            throw Error('tool namespace must not inherit Object properties');
        }
        const echo = tools.echo;
        const other = tools.toString;
        await other.call(tools.echo, {input: 2});
        await echo.call(tools.toString, {input: 1});
        "#,
    );
    exec.enabled_tools.push(EnabledTool {
        global_name: "toString".into(),
        tool_name: "other_tool".into(),
        description: "Another tool".into(),
        kind: CodeModeToolKind::Function,
        input_schema: serde_json::json!({"type": "object"}),
    });
    let started = runtime.execute(exec).unwrap();
    assert!(matches!(
        wait_for_result(&runtime, started.cell_id),
        RuntimeResponse::Result {
            error_text: None,
            ..
        }
    ));
    let calls = invoker.calls.lock().unwrap();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].global_name, "toString");
    assert_eq!(calls[0].tool_name.as_str(), "other_tool");
    assert_eq!(calls[0].input, serde_json::json!({"input": 2}));
    assert_eq!(calls[1].global_name, "echo");
    assert_eq!(calls[1].tool_name.as_str(), "echo_tool");
    assert_eq!(calls[1].input, serde_json::json!({"input": 1}));
}

struct ConcurrentInvoker {
    active: AtomicUsize,
    maximum_active: AtomicUsize,
    gate: (Mutex<()>, Condvar),
}

impl ConcurrentInvoker {
    fn new() -> Self {
        Self {
            active: AtomicUsize::new(0),
            maximum_active: AtomicUsize::new(0),
            gate: (Mutex::new(()), Condvar::new()),
        }
    }
}

impl ToolInvoker for ConcurrentInvoker {
    fn invoke(
        self: std::sync::Arc<Self>,
        _: NestedToolCall,
        reply: ash_code_mode_protocol::ToolCompletion,
    ) {
        std::thread::spawn(move || {
            let result = (|| -> Result<serde_json::Value, String> {
                let active = self.active.fetch_add(1, Ordering::AcqRel) + 1;
                self.maximum_active.fetch_max(active, Ordering::AcqRel);
                self.gate.1.notify_all();
                let guard = self.gate.0.lock().unwrap();
                let _ = self
                    .gate
                    .1
                    .wait_timeout_while(guard, Duration::from_millis(500), |_| {
                        self.active.load(Ordering::Acquire) < 2
                    })
                    .unwrap();
                self.active.fetch_sub(1, Ordering::AcqRel);
                Ok(serde_json::json!({"value": "from-tool"}))
            })();
            reply.complete(result);
        });
    }
}

#[test]
fn projected_tools_can_execute_concurrently() {
    let invoker = std::sync::Arc::new(ConcurrentInvoker::new());
    let session_id = CodeModeSessionId::new("concurrent-session").unwrap();
    let runtime = CodeModeRuntime::new(
        session_id.clone(),
        CodeModeLimits {
            max_execution_time_ms: 5_000,
            ..CodeModeLimits::default()
        },
        invoker.clone(),
    )
    .unwrap();
    let started = runtime
        .execute(request(
            &session_id,
            r#"await Promise.all([tools.echo({"id": 1}), tools.echo({"id": 2})]);"#,
        ))
        .unwrap();
    assert!(matches!(
        wait_for_result(&runtime, started.cell_id),
        RuntimeResponse::Result {
            error_text: None,
            ..
        }
    ));
    assert_eq!(invoker.maximum_active.load(Ordering::Acquire), 2);
}

#[test]
fn yield_is_pause_and_wait_resumes_the_same_cell() {
    let invoker = std::sync::Arc::new(RecordingInvoker::default());
    let (runtime, session_id) = runtime(&invoker);
    let started = runtime
        .execute(request(
            &session_id,
            r#"text("before"); await yield_control(); text("after");"#,
        ))
        .unwrap();
    let first = runtime.wait(WaitRequest {
        cell_id: started.cell_id.clone(),
        yield_time_ms: 1_000,
        max_output_tokens: None,
        terminate: false,
    });
    assert!(matches!(
        first.unwrap(),
        WaitOutcome::LiveCell {
            response: RuntimeResponse::Yielded { .. }
        }
    ));
    let RuntimeResponse::Result { content_items, .. } = wait_for_result(&runtime, started.cell_id)
    else {
        panic!("expected resumed result");
    };
    assert_eq!(
        content_items,
        vec![OutputItem::Text {
            text: "after".into(),
        }]
    );
}

#[test]
fn syntax_errors_are_cell_failures_and_not_process_failures() {
    let invoker = std::sync::Arc::new(RecordingInvoker::default());
    let (runtime, session_id) = runtime(&invoker);
    let started = runtime
        .execute(request(&session_id, "not valid javascript ("))
        .unwrap();
    let RuntimeResponse::Result { error_text, .. } = wait_for_result(&runtime, started.cell_id)
    else {
        panic!("expected failed result");
    };
    assert!(error_text.is_some());
}

#[test]
fn exit_cannot_be_caught_or_run_finally_in_any_execution_phase() {
    for prefix in ["", "await tools.echo({});", "await yield_control();"] {
        let invoker = std::sync::Arc::new(RecordingInvoker::default());
        let (runtime, session_id) = runtime(&invoker);
        let cell = runtime
            .execute(request(
                &session_id,
                &format!(
                    r#"
            {prefix}
            text('before');
            store('saved', 42);
            try {{ exit(); }}
            catch (_) {{ await tools.echo({{unexpected: 'catch'}}); }}
            finally {{ text('finally'); store('saved', 0); }}
            await tools.echo({{unexpected: 'after'}});
            throw Error('must not execute');
        "#
                ),
            ))
            .unwrap()
            .cell_id;
        let response = wait_for_result(&runtime, cell);
        assert!(
            matches!(&response, RuntimeResponse::Result {
            content_items, error_text: None, ..
        } if content_items == &vec![OutputItem::Text { text: "before".into() }]),
            "{prefix}: {response:?}"
        );
        assert_eq!(
            runtime.store_snapshot().unwrap().get("saved"),
            Some(&serde_json::json!(42))
        );
        assert_eq!(
            invoker.calls.lock().unwrap().len(),
            usize::from(prefix.contains("tools.echo"))
        );
        let next = runtime
            .execute(request(&session_id, "throw Error('real failure');"))
            .unwrap();
        assert!(
            matches!(wait_for_result(&runtime, next.cell_id), RuntimeResponse::Result {
            error_text: Some(error), ..
        } if error.contains("real failure"))
        );
    }
}

#[test]
fn output_limit_is_enforced_inside_the_runtime() {
    let invoker = std::sync::Arc::new(RecordingInvoker::default());
    let session_id = CodeModeSessionId::new("limited-session").unwrap();
    let runtime = CodeModeRuntime::new(
        session_id.clone(),
        CodeModeLimits {
            max_output_bytes: 8,
            max_execution_time_ms: 5_000,
            ..CodeModeLimits::default()
        },
        invoker,
    )
    .unwrap();
    let started = runtime
        .execute(request(&session_id, "text('this output is too large');"))
        .unwrap();
    let RuntimeResponse::Result { error_text, .. } = wait_for_result(&runtime, started.cell_id)
    else {
        panic!("expected output-limit failure");
    };
    assert!(error_text.unwrap().contains("output"));
}

#[test]
fn exit_in_conversions_and_parallel_promises_preserves_only_prior_effects() {
    for source in [
        "await Promise.resolve(); exit();",
        "await Promise.all([Promise.resolve().then(() => exit()), Promise.resolve().then(() => { store('saved', 0); text('late'); })]);",
        "await new Promise(() => { exit(); });",
        "text({toJSON() { exit(); }});",
        "notify({toJSON() { exit(); }});",
        "store('saved', {toJSON() { exit(); }});",
        "store({toString() { exit(); }}, 0);",
        "await tools.echo({toJSON() { exit(); }});",
        "image({get image_url() { exit(); }});",
        "throw {get stack() { exit(); }, toString() { for (;;) {} }};",
    ] {
        let invoker = std::sync::Arc::new(RecordingInvoker::default());
        let (runtime, session_id) = runtime(&invoker);
        let started = runtime
            .execute(request(
                &session_id,
                &format!(
                    "store('saved', 42); text('before'); {source} store('saved', 0); text('after');"
                ),
            ))
            .unwrap();
        let response = wait_for_result(&runtime, started.cell_id);
        assert!(
            matches!(response, RuntimeResponse::Result { content_items, error_text: None, .. }
                if content_items == vec![OutputItem::Text { text: "before".into() }]),
            "{source}"
        );
        assert_eq!(
            runtime.store_snapshot().unwrap()["saved"],
            serde_json::json!(42),
            "{source}"
        );
        assert!(invoker.calls.lock().unwrap().is_empty(), "{source}");
        let next = runtime
            .execute(request(&session_id, "text(load('saved'));"))
            .unwrap();
        assert!(
            matches!(wait_for_result(&runtime, next.cell_id), RuntimeResponse::Result {
            content_items, error_text: None, ..
        } if content_items == vec![OutputItem::Text { text: "42".into() }])
        );
    }
}

#[test]
fn exit_during_exception_formatting_preserves_getter_output_and_stores() {
    let invoker = std::sync::Arc::new(RecordingInvoker::default());
    let (runtime, session_id) = runtime(&invoker);
    let started = runtime
        .execute(request(
            &session_id,
            r#"
            text('before'); store('saved', 0);
            throw {
                get stack() { text('formatting'); store('saved', 42); exit(); },
                toString() { text('late'); store('saved', -1); return 'failure'; }
            };
            "#,
        ))
        .unwrap();
    assert!(matches!(
        wait_for_result(&runtime, started.cell_id),
        RuntimeResponse::Result { content_items, error_text: None, .. }
            if content_items == vec![
                OutputItem::Text { text: "before".into() },
                OutputItem::Text { text: "formatting".into() },
            ]
    ));
    assert_eq!(
        runtime.store_snapshot().unwrap()["saved"],
        serde_json::json!(42)
    );
}

#[test]
fn execution_timeout_terminates_cpu_bound_javascript() {
    let invoker = std::sync::Arc::new(RecordingInvoker::default());
    let session_id = CodeModeSessionId::new("timeout-session").unwrap();
    let runtime = CodeModeRuntime::new(
        session_id.clone(),
        CodeModeLimits {
            max_execution_time_ms: 20,
            ..CodeModeLimits::default()
        },
        invoker,
    )
    .unwrap();
    let started = runtime
        .execute(request(&session_id, "text('before'); while (true) {}"))
        .unwrap();
    let response = wait_for_result(&runtime, started.cell_id);
    assert!(
        matches!(&response, RuntimeResponse::Terminated { content_items, .. }
            if content_items == &vec![OutputItem::Text { text: "before".into() }]),
        "response: {response:?}"
    );
}

#[test]
fn heap_limit_fails_the_cell_without_crashing_the_process() {
    let invoker = std::sync::Arc::new(RecordingInvoker::default());
    let session_id = CodeModeSessionId::new("heap-limited-session").unwrap();
    let runtime = CodeModeRuntime::new(
        session_id.clone(),
        CodeModeLimits {
            max_heap_bytes: 16 * 1024 * 1024,
            max_execution_time_ms: 5_000,
            ..CodeModeLimits::default()
        },
        invoker,
    )
    .unwrap();
    let started = runtime
        .execute(request(
            &session_id,
            "const values = []; while (true) { values.push('x'.repeat(1024)); }",
        ))
        .unwrap();
    let RuntimeResponse::Result { error_text, .. } = wait_for_result(&runtime, started.cell_id)
    else {
        panic!("expected memory-limit failure");
    };
    assert!(error_text.unwrap().contains("memory limit"));
}

#[test]
fn observations_have_independent_budgets_and_terminal_output_is_consumed() {
    let invoker = std::sync::Arc::new(RecordingInvoker::default());
    let (runtime, session_id) = runtime(&invoker);
    let mut exec = request(
        &session_id,
        "text('a'.repeat(200)); await yield_control(); text('later');",
    );
    exec.max_output_tokens = Some(16);
    let cell = runtime.execute(exec).unwrap().cell_id;
    let first = runtime
        .wait(WaitRequest {
            cell_id: cell.clone(),
            yield_time_ms: 1000,
            max_output_tokens: Some(32),
            terminate: false,
        })
        .unwrap();
    let WaitOutcome::LiveCell {
        response: RuntimeResponse::Yielded { content_items, .. },
    } = first
    else {
        panic!("expected yield");
    };
    assert!(
        matches!(&content_items[..], [OutputItem::Text { text }] if text.len() <= 32 && text.contains("truncated"))
    );
    let last = wait_for_result(&runtime, cell.clone());
    assert!(
        matches!(last, RuntimeResponse::Result { content_items, error_text: None, .. }
        if content_items == vec![OutputItem::Text { text: "later".into() }])
    );
    assert!(!runtime.has_cell(&cell));
    assert!(matches!(
        runtime
            .wait(WaitRequest {
                cell_id: cell,
                yield_time_ms: 0,
                max_output_tokens: None,
                terminate: false
            })
            .unwrap(),
        WaitOutcome::MissingCell { .. }
    ));
}

#[test]
fn stored_values_can_be_deleted_across_cells_and_imports_are_bounded() {
    let invoker = std::sync::Arc::new(RecordingInvoker::default());
    let (runtime, session_id) = runtime(&invoker);
    for source in ["store('key', 42);", "store('key', undefined);"] {
        let cell = runtime
            .execute(request(&session_id, source))
            .unwrap()
            .cell_id;
        assert!(matches!(
            wait_for_result(&runtime, cell),
            RuntimeResponse::Result {
                error_text: None,
                ..
            }
        ));
    }
    assert!(runtime.store_snapshot().unwrap().is_empty());
    let values = std::collections::BTreeMap::from([(
        "large".into(),
        serde_json::Value::String("x".repeat(16 * 1024 * 1024)),
    )]);
    assert!(CodeModeStore::from_values(values).is_err());
}

#[derive(Default)]
struct CancellableInvoker {
    state: Mutex<(bool, bool)>,
    changed: Condvar,
}

impl ToolInvoker for CancellableInvoker {
    fn invoke(
        self: std::sync::Arc<Self>,
        _: NestedToolCall,
        reply: ash_code_mode_protocol::ToolCompletion,
    ) {
        std::thread::spawn(move || {
            let result = (|| -> Result<serde_json::Value, String> {
                let mut state = self.state.lock().unwrap();
                state.0 = true;
                self.changed.notify_all();
                while !state.1 {
                    let waited = self
                        .changed
                        .wait_timeout(state, Duration::from_secs(5))
                        .unwrap();
                    state = waited.0;
                    if waited.1.timed_out() {
                        return Err("cancellation never arrived".into());
                    }
                }
                Err("cancelled".into())
            })();
            reply.complete(result);
        });
    }

    fn notify(&self, _: RuntimeNotification) -> Result<(), String> {
        let state = self.state.lock().unwrap();
        let waited = self
            .changed
            .wait_timeout_while(state, Duration::from_secs(5), |state| !state.0)
            .unwrap();
        if !waited.0.0 {
            return Err("tool never started".into());
        }
        Ok(())
    }

    fn cancel_cell(&self, _: &CellId) {
        self.state.lock().unwrap().1 = true;
        self.changed.notify_all();
    }
}

#[test]
fn completion_failure_exit_and_timeout_cancel_outstanding_tools() {
    for tail in [
        "text('done');",
        "throw Error('failure');",
        "exit();",
        "while (true) {}",
    ] {
        let invoker = std::sync::Arc::new(CancellableInvoker::default());
        let session_id = CodeModeSessionId::new("cancel-test").unwrap();
        let runtime = CodeModeRuntime::new(
            session_id.clone(),
            CodeModeLimits {
                max_execution_time_ms: 500,
                ..CodeModeLimits::default()
            },
            invoker.clone(),
        )
        .unwrap();
        let cell = runtime
            .execute(request(
                &session_id,
                &format!("tools.echo({{}}); notify('started'); {tail}"),
            ))
            .unwrap()
            .cell_id;
        let response = wait_for_result(&runtime, cell);
        assert!(invoker.state.lock().unwrap().1, "{tail}: {response:?}");
        if tail == "exit();" {
            assert!(matches!(
                response,
                RuntimeResponse::Result {
                    error_text: None,
                    ..
                }
            ));
        }
    }
}

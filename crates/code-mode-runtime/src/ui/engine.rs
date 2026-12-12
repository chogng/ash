//! Each worker keeps its isolate entered from construction to disposal. The
//! worker receives only a thread-safe interrupt handle and ordinary Rust values.

use super::Failure;
use super::Response;
use ash_plugin_host::protocol::ErrorCode;
use ash_plugin_host::protocol::HostMessage;
use ash_plugin_host::protocol::MAX_PENDING_PROMISES;
use ash_plugin_host::protocol::MAX_RESULT;
use ash_plugin_host::protocol::MAX_SCRIPT_ERROR_BYTES;
use ash_plugin_host::protocol::PluginScriptError;
use ash_plugin_host::protocol::ReturnMode;
use ash_plugin_host::protocol::RuntimeMessage;
use std::collections::BTreeMap;
use std::sync::mpsc;
use v8::Global;
use v8::Local;
use v8::PinScope;
use v8::PromiseState;

const HEAP_BYTES: usize = 64 * 1024 * 1024;

pub(super) fn serve(
    ready: mpsc::SyncSender<v8::IsolateHandle>,
    requests: mpsc::Receiver<HostMessage>,
    mut complete: impl FnMut(Response) -> bool,
) {
    let params = v8::Isolate::create_params()
        .heap_limits(0, HEAP_BYTES)
        .array_buffer_allocator(v8_runtime::array_buffer_allocator());
    let mut isolate = v8::Isolate::new(params);
    isolate.set_allow_atomics_wait(false);
    isolate.set_microtasks_policy(v8::MicrotasksPolicy::Explicit);
    isolate.set_promise_reject_callback(rejection);
    isolate.set_slot(Rejections::default());

    v8::scope!(let scope, &mut isolate);
    let context = v8::Context::new(scope, Default::default());
    context.set_allow_generation_from_strings(false);
    let scope = &mut v8::ContextScope::new(scope, context);
    if ready.send(scope.thread_safe_handle()).is_err() {
        return;
    }
    let mut script = Script::default();
    for request in requests {
        v8::scope!(let local, scope);
        let trap = std::pin::pin!(v8::TryCatch::new(local));
        let mut trap = trap.init();
        let mut response = script.execute(&mut trap, request);
        if let Err(failure) = &mut response
            && !trap.has_terminated()
            && let Some(message) = trap.message()
        {
            failure.detail = Some(diagnostic(&trap, message));
        }
        let failed = response.is_err();
        if !complete(response) || failed {
            break;
        }
    }
    scope.remove_slot::<Rejections>();
}

#[derive(Default)]
struct Script {
    exports: Option<Global<v8::Object>>,
    waiting: BTreeMap<u64, Global<v8::Promise>>,
}

impl Script {
    fn execute(&mut self, scope: &mut PinScope<'_, '_>, request: HostMessage) -> Response {
        match request {
            HostMessage::Initialize { source } => {
                self.exports = Some(load(scope, &source)?);
                Ok(vec![RuntimeMessage::Initialized {}])
            }
            HostMessage::Dispatch {
                id,
                export,
                return_mode,
            } => {
                if self.waiting.contains_key(&id) {
                    return Err(ErrorCode::InvalidResult.into());
                }
                let namespace = Local::new(
                    scope,
                    self.exports.as_ref().ok_or(ErrorCode::ExecutionFailed)?,
                );
                let key = v8::String::new(scope, &export).ok_or(ErrorCode::QuotaExceeded)?;
                let function = namespace
                    .get(scope, key.into())
                    .and_then(|value| Local::<v8::Function>::try_from(value).ok())
                    .ok_or(ErrorCode::InvalidProgram)?;
                let result = function
                    .call(scope, v8::undefined(scope).into(), &[])
                    .ok_or(ErrorCode::ExecutionFailed)?;
                if return_mode == ReturnMode::Sync && result.is_promise() {
                    return Err(ErrorCode::InvalidResult.into());
                }
                checkpoint(scope)?;
                let mut replies = Vec::new();
                if let Ok(promise) = Local::<v8::Promise>::try_from(result) {
                    match settled(scope, promise)? {
                        Some(value) => replies.push(reply(scope, id, value)?),
                        None => {
                            if self.waiting.len() == MAX_PENDING_PROMISES {
                                return Err(ErrorCode::QuotaExceeded.into());
                            }
                            self.waiting.insert(id, Global::new(scope, promise));
                            replies.push(RuntimeMessage::Pending { id });
                        }
                    }
                } else {
                    replies.push(reply(scope, id, result)?);
                }
                // The dispatch response precedes any older calls it released.
                for (previous, promise) in self.waiting.extract_if(.., |_, promise| {
                    Local::new(scope, &*promise).state() != PromiseState::Pending
                }) {
                    let value =
                        settled(scope, Local::new(scope, promise))?.expect("settled promise");
                    replies.push(reply(scope, previous, value)?);
                }
                Ok(replies)
            }
            HostMessage::Close {} => unreachable!("dispatcher handles close"),
        }
    }
}

fn load(scope: &mut PinScope<'_, '_>, source: &str) -> Result<Global<v8::Object>, Failure> {
    // These constructors can allocate backing stores outside the JS heap quota.
    let global = scope.get_current_context().global(scope);
    for name in [
        "ArrayBuffer",
        "SharedArrayBuffer",
        "Atomics",
        "DataView",
        "WebAssembly",
        "Uint8Array",
        "Uint8ClampedArray",
        "Uint16Array",
        "Uint32Array",
        "BigUint64Array",
        "Int8Array",
        "Int16Array",
        "Int32Array",
        "BigInt64Array",
        "Float16Array",
        "Float32Array",
        "Float64Array",
    ] {
        let key = v8::String::new(scope, name).ok_or(ErrorCode::QuotaExceeded)?;
        if global.delete(scope, key.into()) != Some(true) {
            return Err(ErrorCode::ExecutionFailed.into());
        }
    }

    let text = v8::String::new(scope, source).ok_or(ErrorCode::InvalidProgram)?;
    let name = v8::String::new(scope, "ash-ui.mjs").ok_or(ErrorCode::QuotaExceeded)?;
    let origin = v8::ScriptOrigin::new(
        scope,
        name.into(),
        0,
        0,
        false,
        0,
        None,
        false,
        false,
        true,
        None,
    );
    let mut input = v8::script_compiler::Source::new(text, Some(&origin));
    let module =
        v8::script_compiler::compile_module(scope, &mut input).ok_or(ErrorCode::InvalidProgram)?;
    if module.get_module_requests().length() != 0 {
        return Err(Failure {
            code: ErrorCode::InvalidProgram,
            detail: Some(PluginScriptError {
                message: "UI plugin module imports are unavailable".into(),
                line: None,
                column: None,
                truncated: false,
            }),
        });
    }
    if module.instantiate_module(scope, |_, _, _, _| None) != Some(true) {
        return Err(ErrorCode::InvalidProgram.into());
    }
    let evaluation = module.evaluate(scope).ok_or(ErrorCode::ExecutionFailed)?;
    checkpoint(scope)?;
    if let Ok(promise) = Local::<v8::Promise>::try_from(evaluation) {
        // Top-level await must finish without another dispatch.
        settled(scope, promise)?.ok_or(ErrorCode::InvalidProgram)?;
    }
    let namespace = Local::<v8::Object>::try_from(module.get_module_namespace())
        .map_err(|_| ErrorCode::InvalidProgram)?;
    Ok(Global::new(scope, namespace))
}

fn reply(
    scope: &PinScope<'_, '_>,
    id: u64,
    result: Local<v8::Value>,
) -> Result<RuntimeMessage, Failure> {
    let value = Local::<v8::String>::try_from(result).map_err(|_| ErrorCode::InvalidResult)?;
    if value.length() > MAX_RESULT || value.utf8_length(scope) > MAX_RESULT {
        return Err(ErrorCode::QuotaExceeded.into());
    }
    Ok(RuntimeMessage::Reply {
        id,
        value: value.to_rust_string_lossy(scope),
    })
}

fn settled<'s>(
    scope: &PinScope<'s, '_>,
    promise: Local<v8::Promise>,
) -> Result<Option<Local<'s, v8::Value>>, Failure> {
    match promise.state() {
        PromiseState::Pending => Ok(None),
        PromiseState::Fulfilled => Ok(Some(promise.result(scope))),
        PromiseState::Rejected => {
            let message = v8::Exception::create_message(scope, promise.result(scope));
            Err(Failure {
                code: ErrorCode::ExecutionFailed,
                detail: Some(diagnostic(scope, message)),
            })
        }
    }
}

// A catch handler can be installed in a later microtask of the same turn.
#[derive(Default)]
struct Rejections {
    items: Vec<Global<v8::Promise>>,
    overflow: bool,
}

extern "C" fn rejection(event: v8::PromiseRejectMessage) {
    use v8::PromiseRejectEvent;
    // SAFETY: V8 owns the callback and the event's handles for the duration of this call.
    v8::callback_scope!(unsafe scope, &event);
    let promise = Global::new(scope, event.get_promise());
    let Some(list) = scope.get_slot_mut::<Rejections>() else {
        return;
    };
    match event.get_event() {
        PromiseRejectEvent::PromiseRejectWithNoHandler => {
            if list.items.len() < MAX_PENDING_PROMISES {
                list.items.push(promise);
            } else {
                list.overflow = true;
            }
        }
        PromiseRejectEvent::PromiseHandlerAddedAfterReject => list.items.retain(|p| p != &promise),
        PromiseRejectEvent::PromiseRejectAfterResolved
        | PromiseRejectEvent::PromiseResolveAfterResolved => {}
    }
}

fn checkpoint(scope: &mut PinScope<'_, '_>) -> Result<(), Failure> {
    scope.perform_microtask_checkpoint();
    if scope.is_execution_terminating() {
        return Err(ErrorCode::ExecutionTimedOut.into());
    }
    let list = scope
        .get_slot::<Rejections>()
        .expect("installed with isolate");
    if list.overflow {
        return Err(ErrorCode::QuotaExceeded.into());
    }
    if let Some(first) = list.items.first() {
        settled(scope, Local::new(scope, first))?;
    }
    Ok(())
}

fn diagnostic(scope: &PinScope<'_, '_>, message: Local<v8::Message>) -> PluginScriptError {
    // Limit the conversion itself even when the exception contains a very long string.
    let text = message.get(scope);
    let mut bytes = vec![0; MAX_SCRIPT_ERROR_BYTES];
    let mut consumed = 0;
    let count = text.write_utf8_v2(
        scope,
        &mut bytes,
        v8::WriteFlags::kReplaceInvalidUtf8,
        Some(&mut consumed),
    );
    bytes.truncate(count);
    let line = message.get_line_number(scope);
    PluginScriptError {
        message: String::from_utf8(bytes).expect("V8 replaced invalid UTF-8"),
        line,
        column: line.map(|_| message.get_start_column() + 1),
        truncated: consumed < text.length(),
    }
}

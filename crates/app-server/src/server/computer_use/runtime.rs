//! Windows-only tool broker. The provider owns window identities and observations; the broker
//! owns the originating connection and the scope of the user's selection.

use std::collections::BTreeMap;
use std::num::NonZeroU64;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicU32;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

use ash_action_policy::ActionReviewRequest;
use ash_async_utils::CancellationToken;
use ash_computer_use_protocol::Action;
use ash_computer_use_protocol::BINARY;
use ash_computer_use_protocol::CHANNEL;
use ash_computer_use_protocol::EXTENSION_ID;
use ash_computer_use_protocol::MAX_VALUE_BYTES;
use ash_computer_use_protocol::MAX_WINDOWS;
use ash_computer_use_protocol::Request;
use ash_computer_use_protocol::Response;
use ash_computer_use_protocol::Window;
use ash_core::ToolAuthorization;
use ash_core::ToolExecutionFacts;
use ash_core::ToolInteractionService;
use ash_core::ToolOutputSink;
use ash_core::ToolService;
use ash_core::ToolUserInputOutcome;
use ash_external_ext::ExtensionHostSupervisor;
use ash_external_ext::ExtensionInvocation;
use ash_http_client::OutboundNetworkPolicy;
use ash_protocol::ContentPart;
use ash_protocol::ImageDetail;
use ash_protocol::RequestUserInput;
use ash_protocol::ThreadId;
use ash_protocol::ToolCall;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolName;
use ash_protocol::ToolSourceProvenance;
use ash_protocol::TurnId;
use ash_protocol::UserInputOption;
use ash_protocol::UserInputQuestion;
use core_api::CoreError;
use serde::Deserialize;
use serde_json::Value;
use serde_json::json;

use super::PACKAGE;
use super::policy;
use super::spec::Tool;
use crate::client_host::ClientHost;
use crate::server::desktop_capabilities;
use crate::tool_composition::ToolSource;

const WINDOW_QUESTION: &str = "ash.computerUse.window";
const MAX_PAYLOAD: usize = 12 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

pub(super) enum Source {
    Bundled(PathBuf),
    Download {
        home: PathBuf,
        network_policy: OutboundNetworkPolicy,
    },
}

impl Source {
    pub(super) fn bind(self, clients: Arc<ClientHost>) -> ToolSource {
        ToolSource::host(
            Arc::new(ComputerUseTools {
                clients,
                source: self,
                next_observation: AtomicU32::new(1),
                sessions: Mutex::default(),
            }),
            Arc::new(policy::ComputerUsePolicy),
        )
        .expect("static Computer Use definitions are valid")
    }

    fn start(&self) -> Result<Provider, CoreError> {
        let installed;
        let executable = match self {
            Self::Bundled(executable) => executable,
            Self::Download {
                home,
                network_policy,
            } => {
                installed = desktop_capabilities::install(home, network_policy.clone(), PACKAGE)
                    .map_err(CoreError::Execution)?
                    .join("bin")
                    .join(BINARY);
                &installed
            }
        };
        let supervisor =
            ExtensionHostSupervisor::start_product_resource(executable, EXTENSION_ID, MAX_PAYLOAD)
                .map_err(|error| {
                    CoreError::Execution(format!("Cannot start Computer Use: {error}"))
                })?;
        Ok(Provider {
            supervisor,
            revoked: AtomicBool::new(false),
        })
    }
}

struct Provider {
    supervisor: ExtensionHostSupervisor,
    revoked: AtomicBool,
}

impl Drop for Provider {
    fn drop(&mut self) {
        let _ = self.supervisor.shutdown();
    }
}

impl Provider {
    fn revoke(&self) {
        self.revoked.store(true, Ordering::Release);
    }

    async fn request(
        &self,
        request: Request,
        allowed: impl Fn() -> bool + Sync,
    ) -> Result<Response, CoreError> {
        let active = || !self.revoked.load(Ordering::Acquire) && allowed();
        if !active() {
            return Err(CoreError::Cancelled(
                "Computer Use window grant ended".into(),
            ));
        }
        let deadline = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()
            .and_then(|now| u64::try_from((now + REQUEST_TIMEOUT).as_millis()).ok())
            .and_then(NonZeroU64::new)
            .ok_or_else(|| CoreError::Execution("Invalid Computer Use deadline".into()))?;
        let payload = serde_json::to_value(request)
            .map_err(|error| CoreError::Execution(error.to_string()))?;
        let handle = self
            .supervisor
            .begin_invoke(ExtensionInvocation {
                registration_id: CHANNEL.into(),
                operation: "receiveData".into(),
                payload,
                deadline_unix_millis: deadline,
            })
            .map_err(provider_error)?;
        let result = handle.wait_while(active).await.map_err(provider_error)?;
        if !active() {
            return Err(CoreError::Cancelled(
                "Computer Use window grant ended".into(),
            ));
        }
        let response = serde_json::from_value(result.payload).map_err(|_| invalid_response())?;
        match response {
            Response::Failed { message } => Err(CoreError::Execution(message)),
            response => Ok(response),
        }
    }
}

fn provider_error(_: ash_external_ext::ExtensionHostError) -> CoreError {
    // A timed-out UIA call may already have changed the target. Never replay it.
    CoreError::Execution(
        "Computer Use did not confirm the operation. Observe the window before retrying".into(),
    )
}

type TurnKey = (ThreadId, TurnId);

struct ComputerUseTools {
    clients: Arc<ClientHost>,
    source: Source,
    // IDs remain unique across new providers, including a reselection in the same Turn.
    next_observation: AtomicU32,
    sessions: Mutex<BTreeMap<TurnKey, Arc<Provider>>>,
}

impl ComputerUseTools {
    fn release(&self, key: &TurnKey) {
        let provider = self
            .sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(key);
        if let Some(provider) = provider {
            provider.revoke();
        }
    }

    async fn execute_scoped(
        &self,
        call: &ToolCall,
        key: TurnKey,
        owner: u64,
        cancellation: &CancellationToken,
        interactions: &dyn ToolInteractionService,
    ) -> Result<ToolExecutionOutput, CoreError> {
        if !self
            .clients
            .app_tools_capability(owner)
            .is_some_and(|capability| capability.agents && capability.desktop)
        {
            return Err(CoreError::Policy(
                "Computer Use is unavailable in the originating client".into(),
            ));
        }
        let allowed = || !cancellation.is_cancelled() && self.clients.is_connected(owner);
        if !allowed() {
            return Err(CoreError::Cancelled(
                "The originating Desktop connection is closed".into(),
            ));
        }
        let command = parse(call)?;
        if matches!(command, Command::Release) {
            self.release(&key);
            return Ok(text(json!({ "released": true })));
        }
        if let Command::Select { query } = command {
            self.release(&key);
            let provider = Arc::new(core_api::run_sync_callback(|| self.source.start())?);
            let Response::Windows { windows } = provider
                .request(Request::ListWindows { query }, allowed)
                .await?
            else {
                return Err(invalid_response());
            };
            let window = select_window(windows, interactions).await?;
            let app = window.app.clone();
            let title = window.title.clone();
            let Response::Bound = provider.request(Request::Bind { window }, allowed).await? else {
                return Err(invalid_response());
            };
            let mut sessions = self.sessions.lock().map_err(|_| invalid_response())?;
            if sessions.contains_key(&key)
                || !allowed()
                || self
                    .clients
                    .binding(&key.0, &key.1)
                    .ok()
                    .flatten()
                    .is_none_or(|binding| binding.connection_id != owner)
            {
                return Err(CoreError::Cancelled(
                    "Computer Use window selection ended".into(),
                ));
            }
            sessions.insert(key, provider);
            return Ok(text(json!({ "app": app, "title": title })));
        }
        let provider = self
            .sessions
            .lock()
            .map_err(|_| invalid_response())?
            .get(&key)
            .cloned()
            .ok_or_else(|| CoreError::Policy("Ask the user to select a window first".into()))?;
        match command {
            Command::Observe(screenshot) => {
                let requested_observation = self
                    .next_observation
                    .try_update(Ordering::Relaxed, Ordering::Relaxed, |id| id.checked_add(1))
                    .map_err(|_| {
                        CoreError::Execution("Computer Use observation limit reached".into())
                    })?;
                let Response::Observation {
                    observation,
                    elements,
                    truncated,
                    screenshot_png,
                } = provider
                    .request(
                        Request::Observe {
                            observation: requested_observation,
                            screenshot,
                        },
                        allowed,
                    )
                    .await?
                else {
                    return Err(invalid_response());
                };
                if observation != requested_observation {
                    return Err(invalid_response());
                }
                let mut content = vec![ContentPart::Text(json!({ "observation": observation, "elements": elements, "truncated": truncated }).to_string())];
                if let Some(png) = screenshot_png {
                    content.push(ContentPart::ImageUrl {
                        url: format!("data:image/png;base64,{png}"),
                        detail: ImageDetail::Auto,
                    });
                }
                Ok(ToolExecutionOutput::SuccessContent(content))
            }
            Command::Act {
                observation,
                element,
                action,
            } => {
                let Response::Applied = provider
                    .request(
                        Request::Act {
                            observation,
                            element,
                            action,
                        },
                        allowed,
                    )
                    .await?
                else {
                    return Err(invalid_response());
                };
                Ok(text(
                    json!({ "applied": true, "next": "Observe before the next action" }),
                ))
            }
            Command::Select { .. } | Command::Release => unreachable!(),
        }
    }
}

async fn select_window(
    windows: Vec<Window>,
    interactions: &dyn ToolInteractionService,
) -> Result<Window, CoreError> {
    if windows.is_empty() || windows.len() > MAX_WINDOWS {
        return Err(CoreError::Execution(
            "No eligible Windows desktop window is available".into(),
        ));
    }
    let options: Vec<_> = windows
        .iter()
        .enumerate()
        .map(|(index, window)| UserInputOption {
            label: format!("{}. {}", index + 1, window.title),
            description: window.app.clone(),
        })
        .collect();
    let response = interactions
        .request_user_input_async(RequestUserInput {
            questions: vec![UserInputQuestion {
                id: WINDOW_QUESTION.into(),
                header: "Computer Use".into(),
                question: "Select a window to let the agent read and operate it for this turn."
                    .into(),
                options: options.clone(),
                required: true,
                allow_free_form: false,
                validation: None,
            }],
            plan_review: None,
        })
        .await?;
    let ToolUserInputOutcome::Answered(answers) = response else {
        return Err(CoreError::Cancelled("Window selection cancelled".into()));
    };
    let value = answers
        .answers
        .get(WINDOW_QUESTION)
        .map(|answer| answer.value.as_str());
    windows
        .into_iter()
        .zip(options)
        .find_map(|(window, option)| (Some(option.label.as_str()) == value).then_some(window))
        .ok_or_else(|| CoreError::Policy("No window was authorized".into()))
}

fn invalid_response() -> CoreError {
    CoreError::Execution("Invalid Computer Use provider response".into())
}

fn text(value: Value) -> ToolExecutionOutput {
    ToolExecutionOutput::SuccessContent(vec![ContentPart::Text(value.to_string())])
}

enum Command {
    Select {
        query: Option<String>,
    },
    Observe(bool),
    Act {
        observation: u32,
        element: u32,
        action: Action,
    },
    Release,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SelectArguments {
    query: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ObserveArguments {
    screenshot: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ActionArguments {
    observation: u32,
    element: u32,
    action: String,
    value: Option<String>,
}

fn parse(call: &ToolCall) -> Result<Command, CoreError> {
    fn decode<T: serde::de::DeserializeOwned>(call: &ToolCall) -> Result<T, CoreError> {
        serde_json::from_value(call.arguments.clone())
            .map_err(|_| CoreError::Policy("Invalid Computer Use arguments".into()))
    }
    let tool = Tool::from_name(call.name.as_str())
        .ok_or_else(|| CoreError::Policy("Unknown Computer Use tool".into()))?;
    match tool {
        Tool::SelectWindow => {
            let args: SelectArguments = decode(call)?;
            if args
                .query
                .as_ref()
                .is_some_and(|text| text.len() > 128 || text.contains('\0'))
            {
                return Err(CoreError::Policy("Invalid window search".into()));
            }
            Ok(Command::Select { query: args.query })
        }
        Tool::Release => {
            let _: Empty = decode(call)?;
            Ok(Command::Release)
        }
        Tool::Observe => Ok(Command::Observe(
            decode::<ObserveArguments>(call)?.screenshot,
        )),
        Tool::Act => {
            let args: ActionArguments = decode(call)?;
            let action = match (args.action.as_str(), args.value) {
                ("invoke", None) => Action::Invoke,
                ("select", None) => Action::Select,
                ("scroll_into_view", None) => Action::ScrollIntoView,
                ("set_value", Some(value))
                    if value.len() <= MAX_VALUE_BYTES && !value.contains('\0') =>
                {
                    Action::SetValue { value }
                }
                _ => {
                    return Err(CoreError::Policy(
                        "Invalid Computer Use action or value".into(),
                    ));
                }
            };
            Ok(Command::Act {
                observation: args.observation,
                element: args.element,
                action,
            })
        }
    }
}

impl ToolService for ComputerUseTools {
    fn definitions(&self) -> Vec<ToolDefinition> {
        super::definitions()
    }

    fn tool_set(&self, _: &ToolName) -> Option<&'static str> {
        Some("core.computer-use")
    }

    fn source_provenance(&self, _: &ToolName) -> Vec<ToolSourceProvenance> {
        vec![ToolSourceProvenance::Product {
            component: "ash-app-server/computer-use".into(),
        }]
    }

    fn finish_turn(&self, thread: &ThreadId, turn: &TurnId) {
        self.release(&(thread.clone(), turn.clone()));
    }

    fn prepare(&self, call: &ToolCall) -> Result<ActionReviewRequest, CoreError> {
        parse(call)?;
        policy::review(call)
    }

    fn execute(
        &self,
        _: &ToolCall,
        _: &ToolAuthorization,
        _: &CancellationToken,
    ) -> Result<ToolExecutionOutput, CoreError> {
        Err(CoreError::Policy(
            "Computer Use requires a live Desktop turn".into(),
        ))
    }

    fn execute_streaming_with_facts_and_interactions(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
        interactions: Arc<dyn ToolInteractionService>,
        sink: &mut dyn ToolOutputSink,
    ) -> Result<ToolExecutionOutput, CoreError> {
        ash_async_utils::block_on(self.execute_async(
            call,
            authorization,
            cancellation,
            facts,
            interactions,
            sink,
        ))
    }

    fn execute_async<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a ToolAuthorization,
        cancellation: &'a CancellationToken,
        facts: &'a ToolExecutionFacts,
        interactions: Arc<dyn ToolInteractionService>,
        _: &'a mut dyn ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(async move {
            let identity = facts.execution_identity().ok_or_else(|| {
                CoreError::Policy("Computer Use requires a live Desktop turn".into())
            })?;
            let binding = self
                .clients
                .binding(identity.thread_id(), identity.turn_id())
                .ok()
                .flatten()
                .ok_or_else(|| {
                    CoreError::Policy(
                        "Computer Use requires the originating Desktop connection".into(),
                    )
                })?;
            self.execute_scoped(
                call,
                (identity.thread_id().clone(), identity.turn_id().clone()),
                binding.connection_id,
                cancellation,
                interactions.as_ref(),
            )
            .await
        })
    }
}

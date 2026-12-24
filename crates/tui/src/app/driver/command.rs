use super::AppDriver;
use super::CommandEffect;
use super::ScheduledCommand;
use crate::app::AppCommand;
use crate::app::completion::Completion;
use crate::app::completion::finish_product_command_request;
use crate::app::dispatch::execute_product_command;
use crate::app::requests::RequestKey;
use crate::app::requests::RequestOrigin;
use crate::app::requests::request_key;
use crate::config;
use crate::connectors;
use crate::dirs;
use crate::hooks;
use crate::host::Command as HostCommand;
use crate::host::Operation as HostOperation;
use crate::keymap_setup;
use crate::mcp;
use crate::sessions;
use crate::sessions::CommandRequest as SessionCommandRequest;
use crate::sessions::SessionCompletion;
use crate::sessions::finish_conversation_request;
use crate::skills;
use crate::status as status_line;
use crate::theme as theme_feature;
use crate::thread;
use crate::thread::Command as ThreadCommand;
use crate::thread::CommandPreparation as ThreadCommandPreparation;
use crate::thread::Event as ThreadEvent;
use ash_app_server_protocol::protocol::dictation::DictationBackend;
use std::time::Instant;

impl AppDriver {
    pub(in crate::app) async fn execute(&mut self, scheduled: ScheduledCommand) -> CommandEffect {
        let ScheduledCommand { command, origin } = scheduled;
        let request_key = request_key(&command);
        match command {
            AppCommand::SaveSessionGrouping(grouping) => {
                match self.local_settings.write_grouping(grouping) {
                    Ok(()) => self.persisted_session_grouping = grouping,
                    Err(error) => self.app.update(sessions::Event::GroupingSaveFailed(error)),
                }
            }

            AppCommand::SetPunctuationSettings(settings) => {
                let store = std::sync::Arc::clone(&self.local_settings);
                let mut client = self.client.clone();
                self.requests.spawn_presentation(
                    request_key,
                    "ash-tui-set-english-punctuation",
                    async move {
                        let saved = store.write_punctuation(settings)?;
                        let choices = config::request::read_config_choices(&mut client)
                            .await
                            .map_err(|error| error.to_string())?;
                        Ok::<_, String>(config::Event::PunctuationSaved(saved, choices))
                    },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::SetDictationShortcutSettings(settings) => {
                let store = std::sync::Arc::clone(&self.local_settings);
                let mut client = self.client.clone();
                self.requests.spawn_presentation(
                    request_key,
                    "ash-tui-set-dictation-shortcut",
                    async move {
                        let saved = store.write(settings)?;
                        let choices = config::request::read_config_choices(&mut client)
                            .await
                            .map_err(|error| error.to_string())?;
                        Ok::<_, String>(config::Event::DictationShortcutSaved(saved, choices))
                    },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::DictationStart { resource_id } => {
                let mut client = self.client.clone();
                self.requests.spawn_presentation(
                    request_key,
                    "ash-tui-dictation-start",
                    async move {
                        let error = client
                            .start_dictation(
                                resource_id.clone(),
                                DictationBackend::Local {
                                    model_id: "paraformer-large-online-ec6a3c64".into(),
                                },
                            )
                            .await
                            .err()
                            .map(|error| error.to_string());
                        Ok::<_, String>(crate::app::AppEvent::DictationStarted {
                            resource_id,
                            error,
                        })
                    },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::DictationStop { resource_id } => {
                let mut client = self.client.clone();
                self.requests.spawn_presentation(
                    request_key,
                    "ash-tui-dictation-stop",
                    async move {
                        let result = client
                            .stop_dictation(resource_id.clone())
                            .await
                            .map(|result| result.text)
                            .map_err(|error| error.to_string());
                        Ok::<_, String>(crate::app::AppEvent::DictationStopped {
                            resource_id,
                            result,
                        })
                    },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Issues(command) => {
                let mut client = self.client.clone();
                if let crate::issues::Command::Start { generation, .. } = &command {
                    let generation = *generation;
                    let conversation = self.conversation.clone();
                    let root = self.app.startup_context().workspace.clone();
                    self.requests.spawn(
                        request_key,
                        "ash-tui-issue-start",
                        async move {
                            Completion::IssueCreated {
                                generation,
                                result: crate::issues::start(client, conversation, command, &root)
                                    .await,
                            }
                        },
                        &mut self.app,
                        origin,
                    );
                } else {
                    self.requests.spawn_presentation(
                        request_key,
                        "ash-tui-issues",
                        async move { crate::issues::execute(&mut client, command).await },
                        &mut self.app,
                        origin,
                    );
                }
            }
            AppCommand::Config(command) => {
                let name = command.request_name();
                let mut client = self.client.clone();
                self.requests.spawn_presentation(
                    request_key,
                    name,
                    async move { config::execute(&mut client, command).await },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Ide(command) => {
                let mut client = self.client.clone();
                self.requests.spawn_presentation(
                    request_key,
                    "ash-tui-ide",
                    async move { crate::ide::execute(&mut client, command).await },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Connectors(command) => {
                let name = command.request_name();
                let mut client = self.client.clone();
                self.requests.spawn_presentation(
                    request_key,
                    name,
                    async move { connectors::execute(&mut client, command).await },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Dirs(command) => {
                let name = command.request_name();
                let mut client = self.client.clone();
                let Some(current) = self.conversation.as_ref() else {
                    self.app.update(ThreadEvent::FailureReported(
                        "Start or resume a session to manage directories".into(),
                    ));
                    return CommandEffect::None;
                };
                let session_id = current.conversation.session_id().clone();
                self.requests.spawn_presentation(
                    request_key,
                    name,
                    async move { dirs::execute(&mut client, &session_id, command).await },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Git(command) => {
                let name = command.request_name();
                let mut client = self.client.clone();
                self.requests.spawn_presentation(
                    request_key,
                    name,
                    async move { crate::git::execute(&mut client, command).await },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Diff(command) => {
                if self.app.panels().generation() == origin.panel_generation {
                    let mut client = self.client.clone();
                    self.requests.spawn_presentation(
                        request_key,
                        "ash-tui-diff",
                        async move { Ok(crate::diff::execute(&mut client, command).await) },
                        &mut self.app,
                        origin,
                    );
                }
            }
            AppCommand::Host(command) => self.execute_host_command(request_key, command, origin),
            AppCommand::Keymap(command) => {
                let name = command.request_name();
                let mut client = self.client.clone();
                self.requests.spawn_presentation(
                    request_key,
                    name,
                    async move { keymap_setup::execute(&mut client, command).await },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Extensions(command) => {
                let mut client = self.client.clone();
                self.requests.spawn_presentation(
                    request_key,
                    "ash-tui-extension_packages",
                    async move { crate::extension_packages::execute(&mut client, command).await },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Lsp(command) => {
                let mut client = self.client.clone();
                let session_id = self
                    .conversation
                    .as_ref()
                    .map(|current| current.conversation.session_id().clone());
                self.requests.spawn_presentation(
                    request_key,
                    "ash-tui-lsp",
                    async move {crate::lsp::execute(&mut client, session_id.as_ref(), command).await},
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Mcp(command) => {
                let name = command.request_name();
                let mut client = self.client.clone();
                self.requests.spawn_presentation(
                    request_key,
                    name,
                    async move { mcp::execute(&mut client, command).await },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Hooks(command) => {
                let mut client = self.client.clone();
                let session_id = self
                    .conversation
                    .as_ref()
                    .map(|current| current.conversation.session_id().clone());
                self.requests.spawn_presentation(
                    request_key,
                    "ash-tui-hooks",
                    async move { hooks::execute(&mut client, session_id.as_ref(), command).await },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Models(command) => {
                let command_line = command.command_line();
                match &command {
                    crate::models::Command::SetModel { .. }
                    | crate::models::Command::Pin { .. } => self
                        .app
                        .update(ThreadEvent::CommandStarted(command_line.clone())),
                    crate::models::Command::DecreaseEffort
                    | crate::models::Command::IncreaseEffort
                    | crate::models::Command::SetEffort { .. }
                    | crate::models::Command::Configure { .. } => {}
                    crate::models::Command::OpenEffortPicker => {
                        unreachable!("effort picker is opened before scheduling")
                    }
                }
                let name = command.request_name();
                let mut client = self.client.clone();
                let catalog = self.model_picker.catalog().clone();
                self.requests.spawn(
                    request_key,
                    name,
                    async move {
                        Completion::ModelUpdated {
                            result: crate::models::execute(&mut client, command.clone(), &catalog)
                                .await,
                            command,
                        }
                    },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Projects(command) => {
                let name = command.request_name();
                let mut client = self.client.clone();
                let workspace = self.app.startup_context().workspace.clone();
                let session_id = self
                    .conversation
                    .as_ref()
                    .map(|current| current.conversation.session_id().clone());
                self.requests.spawn_presentation(
                    request_key,
                    name,
                    async move {
                        crate::projects::execute(
                            &mut client,
                            &workspace,
                            session_id.as_ref(),
                            command,
                        )
                        .await
                    },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Sessions(command) => {
                self.execute_session_command(request_key, command, origin)
            }
            AppCommand::Memories(command) => {
                let mut client = self.client.clone();
                let thread_id = self
                    .conversation
                    .as_ref()
                    .map(|current| current.conversation.thread_id().clone());
                self.requests.spawn_presentation(
                    request_key,
                    "ash-tui-memories",
                    async move {
                        crate::memories::execute(&mut client, thread_id.as_ref(), command).await
                    },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Skills(command) => {
                let name = command.request_name();
                let mut client = self.client.clone();
                let session_id = self
                    .conversation
                    .as_ref()
                    .map(|current| current.conversation.session_id().clone());
                self.requests.spawn_presentation(
                    request_key,
                    name,
                    async move { skills::execute(&mut client, session_id.as_ref(), command).await },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Usage(crate::usage::Command::Open) => {
                let mut client = self.client.clone();
                let scope = self.conversation.as_ref().map(|current| {
                    (
                        current.conversation.session_id().clone(),
                        current.conversation.thread_id().clone(),
                    )
                });
                self.requests.spawn_presentation(
                    request_key,
                    "ash-tui-open-usage",
                    async move {
                        let scope = scope.as_ref().map(|(session_id, thread_id)| {
                            crate::context::RequestScope {
                                session_id,
                                thread_id,
                            }
                        });
                        Ok(crate::usage::open(&mut client, scope).await)
                    },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Usage(crate::usage::Command::ReadQuotas) => {
                if self.app.panels().generation() == origin.panel_generation {
                    let mut client = self.client.clone();
                    self.requests.spawn_presentation(
                        Some(RequestKey::UsageQuotas(origin.panel_generation)),
                        "ash-tui-read-account-quotas",
                        async move { Ok(crate::usage::read_quotas(&mut client).await) },
                        &mut self.app,
                        origin,
                    );
                }
            }
            AppCommand::Status(command) => {
                let name = command.request_name();
                let mut client = self.client.clone();
                self.requests.spawn_presentation(
                    request_key,
                    name,
                    async move { status_line::execute(&mut client, command).await },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Theme(command) => {
                if let Some(command_line) = command.command_line() {
                    self.app.update(ThreadEvent::CommandStarted(command_line));
                }
                let name = command.request_name();
                let mut client = self.client.clone();
                let theme_resource = self.theme_resource.clone();
                self.requests.spawn(
                    request_key,
                    name,
                    async move {
                        let command_line = command.command_line();
                        match (
                            command_line,
                            theme_feature::execute(&mut client, &theme_resource, command).await,
                        ) {
                            (Some(command), Err(error)) => {
                                Completion::Presentation(Ok(ThreadEvent::CommandFailed {
                                    command,
                                    error,
                                }
                                .into()))
                            }
                            (_, result) => Completion::Theme(result),
                        }
                    },
                    &mut self.app,
                    origin,
                );
            }
            AppCommand::Thread(command) => {
                self.execute_thread_command(request_key, command, origin)
            }
            AppCommand::OpenWorkspace { path } => return CommandEffect::OpenWorkspace(path),
            AppCommand::Quit => {
                self.queued_commands.clear();
                return CommandEffect::Quit;
            }
            AppCommand::Suspend => {
                let resource_id = self.app.prepare_suspend();
                let start_queued = self.queued_commands.iter().any(|scheduled| {
                    matches!(scheduled.command, AppCommand::DictationStart { .. })
                });
                if let Some(resource_id) = resource_id {
                    // The Dictation request key has drained any in-flight start/stop.
                    // Cancel joins the remaining worker before terminal ownership is
                    // released; queued starts have not acquired server resources yet.
                    if !start_queued
                        && let Err(error) = self.client.cancel_dictation(resource_id.clone()).await
                    {
                        self.app
                            .update(ThreadEvent::FailureReported(error.to_string()));
                        return CommandEffect::None;
                    }
                    self.app.update(crate::app::AppEvent::DictationStopped {
                        resource_id,
                        result: Ok(None),
                    });
                }
                // Keep a queued stop usable if cancellation failed. Once confirmed,
                // discard all queued capture work so resume cannot restart it.
                self.queued_commands.retain(|scheduled| {
                    !matches!(
                        scheduled.command,
                        AppCommand::DictationStart { .. } | AppCommand::DictationStop { .. }
                    )
                });
                return CommandEffect::Suspend;
            }
        }
        CommandEffect::None
    }

    fn execute_host_command(
        &mut self,
        request_key: Option<RequestKey>,
        command: HostCommand,
        origin: RequestOrigin,
    ) {
        let operation = match command {
            HostCommand::OpenTextFile { path } => HostOperation::OpenTextFile {
                path,
                language: self.app.language(),
            },
            HostCommand::CopyText(text) => HostOperation::CopyText {
                text,
                language: self.app.language(),
            },
            HostCommand::CopyLastResponse => HostOperation::CopyLastResponse(
                self.app
                    .latest_agent_response()
                    .map(str::to_owned)
                    .ok_or_else(|| "there is no Ash response to copy".to_owned()),
            ),
            HostCommand::ExportTranscript { requested_path } => HostOperation::ExportTranscript {
                root: self.host_dir_root.clone(),
                requested_path,
                markdown: self.app.transcript_markdown(),
            },
            HostCommand::ReadClipboardImage { target } => {
                HostOperation::ReadClipboardImage { target }
            }
            HostCommand::RefreshClipboardImageAvailability => {
                HostOperation::RefreshClipboardImageAvailability
            }
        };
        let name = operation.name();
        self.requests.spawn_presentation(
            request_key,
            name,
            async move { Ok(operation.execute()) },
            &mut self.app,
            origin,
        );
    }

    fn execute_session_command(
        &mut self,
        request_key: Option<RequestKey>,
        command: sessions::Command,
        origin: RequestOrigin,
    ) {
        if let sessions::Command::SideChat {
            source_thread_id, ..
        } = &command
            && self
                .conversation
                .as_ref()
                .is_none_or(|current| current.conversation.thread_id() != source_thread_id)
        {
            return;
        }
        if let Some(command_line) = command.command_line() {
            self.app.update(ThreadEvent::CommandStarted(command_line));
        }
        let request: SessionCommandRequest =
            sessions::prepare_command(self.app.approval_mode(), command);
        let name = request.name();
        let client = self.client.clone();
        let conversation = self.conversation.clone();
        let root = self.app.startup_context().workspace.clone();
        self.requests.spawn(
            request_key,
            name,
            async move { Completion::Sessions(request.execute(client, conversation, &root).await) },
            &mut self.app,
            origin,
        );
    }

    fn execute_thread_command(
        &mut self,
        request_key: Option<RequestKey>,
        command: ThreadCommand,
        origin: RequestOrigin,
    ) {
        let preparation = thread::prepare_command(
            self.conversation
                .as_ref()
                .and_then(|current| current.subscription.older_history()),
            self.app.thread_command_state(),
            command,
        );
        match preparation {
            ThreadCommandPreparation::RestoreMessage {
                item_id,
                boundary,
                checkpoint_label,
            } => self.execute_message_restore(
                request_key,
                item_id,
                boundary,
                checkpoint_label,
                origin,
            ),
            ThreadCommandPreparation::ExecuteProductCommand(invocation) => {
                self.execute_product_command(request_key, invocation, origin);
            }
            ThreadCommandPreparation::RewindToCheckpoint {
                before_turn_id,
                checkpoint_label,
            } => self.execute_rewind(request_key, before_turn_id, checkpoint_label, origin),
            ThreadCommandPreparation::CycleNextApprovalMode => {
                self.app.cycle_next_approval_mode(Instant::now());
            }
            ThreadCommandPreparation::Request(request) => {
                let name = request.name();
                let client = self.client.clone();
                let Some(scope) = self.thread_request_scope() else {
                    self.app.update(ThreadEvent::FailureReported(
                        "Start or resume a session before using this command".into(),
                    ));
                    return;
                };
                let history = self.conversation.as_ref().unwrap().subscription.history();
                self.requests.spawn(
                    request_key,
                    name,
                    async move {Completion::Thread(request.execute(client, scope, history).await)},
                    &mut self.app,
                    origin,
                );
            }
            ThreadCommandPreparation::Present(event) => self.app.update(event),
            ThreadCommandPreparation::Requeue(command) => {
                self.queued_commands.push_front(ScheduledCommand {
                    command: command.into(),
                    origin,
                });
            }
            ThreadCommandPreparation::None => {}
        }
    }

    fn execute_product_command(
        &mut self,
        request_key: Option<RequestKey>,
        invocation: crate::thread::composer::SlashCommandInvocation,
        origin: RequestOrigin,
    ) {
        let mut client = self.client.clone();
        let conversation = self
            .conversation
            .as_ref()
            .map(|current| current.conversation.clone());
        let subscription = self
            .conversation
            .as_ref()
            .map(|current| current.subscription.clone());
        let workspace = self.app.startup_context().workspace.clone();
        self.requests.spawn(
            request_key,
            "ash-tui-product-command",
            async move {
                Completion::ProductCommand {
                    command: invocation.display_text(),
                    result: match execute_product_command(
                        conversation,
                        &mut client,
                        &workspace,
                        invocation,
                    )
                    .await
                    {
                        Ok(output) => {
                            finish_product_command_request(&mut client, subscription, output).await
                        }
                        Err(error) => Err(error),
                    },
                }
            },
            &mut self.app,
            origin,
        );
    }

    fn execute_rewind(
        &mut self,
        request_key: Option<RequestKey>,
        before_turn_id: ash_protocol::TurnId,
        checkpoint_label: String,
        origin: RequestOrigin,
    ) {
        let command = format!("/rewind {before_turn_id}");
        self.app
            .update(ThreadEvent::CommandStarted(command.clone()));
        let mut client = self.client.clone();
        let Some(current) = self.conversation.as_ref() else {
            return;
        };
        let mut conversation = current.conversation.clone();
        let subscription = current.subscription.clone();
        self.requests.spawn(
            request_key,
            "ash-tui-rewind-thread",
            async move {
                Completion::Sessions(SessionCompletion::Changed {
                    command,
                    result: match conversation
                        .rewind_active_thread(&mut client, before_turn_id, &checkpoint_label)
                        .await
                        .map_err(|error| error.to_string())
                    {
                        Ok(change) => {
                            finish_conversation_request(
                                &mut client,
                                conversation,
                                Some(subscription),
                                change,
                            )
                            .await
                        }
                        Err(error) => Err(error),
                    },
                })
            },
            &mut self.app,
            origin,
        );
    }
    fn execute_message_restore(
        &mut self,
        request_key: Option<RequestKey>,
        item_id: ash_protocol::ItemId,
        boundary: ash_protocol::MessageBoundary,
        checkpoint_label: String,
        origin: RequestOrigin,
    ) {
        let command = format!("/rewind {boundary:?} {checkpoint_label}");
        self.app
            .update(ThreadEvent::CommandStarted(command.clone()));
        let mut client = self.client.clone();
        let Some(current) = self.conversation.as_ref() else {
            return;
        };
        let mut conversation = current.conversation.clone();
        let subscription = current.subscription.clone();
        self.requests.spawn(
            request_key,
            "ash-tui-rewind-thread",
            async move {
                Completion::Sessions(SessionCompletion::Changed {
                    command,
                    result: match conversation
                        .restore_message(&mut client, item_id, boundary, &checkpoint_label)
                        .await
                        .map_err(|error| error.to_string())
                    {
                        Ok(change) => {
                            finish_conversation_request(
                                &mut client,
                                conversation,
                                Some(subscription),
                                change,
                            )
                            .await
                        }
                        Err(error) => Err(error),
                    },
                })
            },
            &mut self.app,
            origin,
        );
    }
}

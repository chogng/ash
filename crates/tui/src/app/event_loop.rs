use super::App;
use super::driver::CommandEffect;
use super::event_pump::EventPump;
use super::event_pump::RuntimeEvent;
use super::frame;
use super::fullscreen::pointer::MouseAction;
use super::fullscreen::pointer::finish_pointer_gesture;
use super::fullscreen::pointer::handle_mouse;
use super::inline;
use super::redraw::RedrawPriority;
use super::redraw::RedrawScheduler;
use super::start::StartedSession;
use crate::TuiError;
use crate::TuiExit;
use crate::TuiOptions;
use crate::client;
use crate::host::Command as HostCommand;
use crate::host::Event as HostEvent;
use crate::terminal;
use crate::thread::transcript::batch::TranscriptBatch;
use ash_app_server_client::AppServerSession;
use ash_memory_diagnostics::ProcessResourceDemand;
use crossterm::event::Event;
use crossterm::event::KeyEventKind;
use crossterm::event::MouseEventKind;
use std::time::Duration;
use std::time::Instant;

pub(crate) async fn run(
    mut session: AppServerSession,
    options: TuiOptions,
) -> Result<TuiExit, TuiError> {
    let result = run_session(&mut session, options).await;
    let shutdown = session.shutdown().await;
    match (result, shutdown) {
        (Err(error), _) => Err(error),
        (Ok(exit @ TuiExit::ConnectionLost { .. }), _) => Ok(exit),
        (Ok(_), Err(error)) => Err(error.into()),
        (Ok(exit), Ok(())) => Ok(exit),
    }
}

async fn run_session(
    session: &mut AppServerSession,
    options: TuiOptions,
) -> Result<TuiExit, TuiError> {
    let StartedSession {
        mut driver,
        mut pump,
        mut terminal,
    } = super::start::start(session, options).await?;
    let mut redraw = RedrawScheduler::default();
    let mut output = inline::Output::default();
    let mut process_resource_demand = ProcessResourceDemand::Disabled;
    let mut pending_runtime_event = None;
    let mut terminal_focused = true;
    driver.report_recap_presence(terminal_focused);
    if let Err(error) = draw_terminal(&mut terminal, driver.app_mut(), &mut output) {
        let _ = pump.shutdown().await;
        return Err(error.into());
    }
    let result = async {
        loop {
            advance_stream(driver.app_mut(), &mut redraw, Instant::now());
            if redraw.take_due(Instant::now()) {
                draw_terminal(&mut terminal, driver.app_mut(), &mut output)?;
            }
            sync_process_resource_demand(
                &mut pump,
                driver.app_mut(),
                terminal.area()?,
                &mut process_resource_demand,
            );
            let had_active_turn = driver.app().active_turn().is_some();
            let mut runtime_event = match pending_runtime_event.take() {
                Some(event) => event,
                None => match next_wait(driver.app(), &redraw, Instant::now()) {
                    Some(timeout) => match pump.recv_timeout(timeout).await? {
                        Some(event) => event,
                        None => continue,
                    },
                    None => pump.recv().await?,
                },
            };
            match &runtime_event {
                RuntimeEvent::Client(_) => {
                    redraw.request(Instant::now(), RedrawPriority::Batched);
                }
                RuntimeEvent::Terminal(terminal::TerminalEvent::Input(Event::Mouse(mouse)))
                    if matches!(
                        mouse.kind,
                        MouseEventKind::ScrollUp | MouseEventKind::ScrollDown
                    ) =>
                {
                    redraw.request(Instant::now(), RedrawPriority::Batched);
                }
                RuntimeEvent::Terminal(terminal::TerminalEvent::Input(_)) => {
                    redraw.request(Instant::now(), RedrawPriority::Immediate);
                }
                RuntimeEvent::Terminal(terminal::TerminalEvent::Tick)
                | RuntimeEvent::Terminal(terminal::TerminalEvent::Failed(_))
                | RuntimeEvent::ProcessResources(_)
                | RuntimeEvent::HostNotice(_)
                | RuntimeEvent::Announcement(_)
                | RuntimeEvent::TerminationRequested => {}
            }
            runtime_event = match runtime_event {
                RuntimeEvent::Client(client::ClientEvent::ThreadTranscriptUpdated(update)) => {
                    match TranscriptBatch::start(*update) {
                        Ok(mut batch) => {
                            while let Some(timeout) =
                                next_wait(driver.app(), &redraw, Instant::now())
                            {
                                if timeout.is_zero() {
                                    break;
                                }
                                let Some(next) = pump.recv_timeout(timeout).await? else {
                                    break;
                                };
                                match next {
                                    RuntimeEvent::Client(
                                        client::ClientEvent::ThreadTranscriptUpdated(update),
                                    ) => match batch.push(*update) {
                                        Ok(()) => {}
                                        Err(update) => {
                                            pending_runtime_event = Some(RuntimeEvent::Client(
                                                client::ClientEvent::ThreadTranscriptUpdated(
                                                    Box::new(update),
                                                ),
                                            ));
                                            break;
                                        }
                                    },
                                    event => {
                                        pending_runtime_event = Some(event);
                                        break;
                                    }
                                }
                            }
                            RuntimeEvent::Client(client::ClientEvent::ThreadTranscriptUpdated(
                                Box::new(batch.finish()),
                            ))
                        }
                        Err(update) => RuntimeEvent::Client(
                            client::ClientEvent::ThreadTranscriptUpdated(Box::new(update)),
                        ),
                    }
                }
                event => event,
            };
            let action = match runtime_event {
                RuntimeEvent::Client(event) => {
                    let event = match super::recovery::continue_or_exit(event, || {
                        (driver.recovery_state(), driver.recovery_drafts())
                    }) {
                        Ok(event) => event,
                        Err(exit) => return Ok(exit),
                    };
                    driver.handle_client_event(event);
                    None
                }
                RuntimeEvent::TerminationRequested => {
                    return Ok(TuiExit::TerminationRequested);
                }
                RuntimeEvent::ProcessResources(reading) => {
                    driver
                        .app_mut()
                        .update(HostEvent::ProcessResourcesSampled(reading));
                    if !matches!(process_resource_demand, ProcessResourceDemand::Disabled) {
                        redraw.request(Instant::now(), RedrawPriority::Batched);
                    }
                    None
                }
                RuntimeEvent::HostNotice(notice) => {
                    driver
                        .app_mut()
                        .update(HostEvent::TopTipNoticeShown(notice));
                    redraw.request(Instant::now(), RedrawPriority::Immediate);
                    None
                }
                RuntimeEvent::Announcement(announcement) => {
                    driver
                        .app_mut()
                        .update(HostEvent::AnnouncementReceived(announcement));
                    redraw.request(Instant::now(), RedrawPriority::Immediate);
                    None
                }
                RuntimeEvent::Terminal(terminal::TerminalEvent::Failed(error)) => {
                    return Err(error.into());
                }
                RuntimeEvent::Terminal(terminal::TerminalEvent::Tick) => {
                    let now = Instant::now();
                    if driver.app_mut().handle_tick(now) {
                        redraw.request(now, RedrawPriority::Batched);
                    }
                    driver.app_mut().poll_issue_refresh(now)
                }
                RuntimeEvent::Terminal(terminal::TerminalEvent::Input(event)) => match event {
                    Event::FocusLost => {
                        terminal_focused = false;
                        None
                    }
                    Event::FocusGained => {
                        terminal_focused = true;
                        // Reattached terminals have no live capability snapshot until the CLI reports again.
                        terminal.refresh_program_status();
                        Some(HostCommand::RefreshClipboardImageAvailability.into())
                    }
                    Event::Key(key) if key.kind != KeyEventKind::Release => driver
                        .app_mut()
                        .handle_key_in_area(key.into(), terminal.area()?),
                    Event::Mouse(mouse)
                        if driver.app().screen_mode() == terminal::ScreenMode::Fullscreen =>
                    {
                        let action = handle_mouse(driver.app_mut(), terminal.area()?, mouse);
                        match action {
                            MouseAction::Selection(outcome) => {
                                finish_pointer_gesture(driver.app_mut(), &terminal, outcome)?
                            }
                            MouseAction::InputSelection(text) => {
                                super::fullscreen::selection::apply_copied_text(
                                    driver.app_mut(),
                                    &text,
                                    crate::host::clipboard::write_text,
                                );
                                None
                            }
                            MouseAction::Command(command) => command,
                        }
                    }
                    Event::Mouse(_) => None,
                    Event::Paste(text) => {
                        driver.app_mut().handle_paste(text);
                        None
                    }
                    Event::Resize(_, _) => {
                        driver.app_mut().fullscreen.clear();
                        driver.app_mut().input_state_mut().reset_pointer_view();
                        None
                    }
                    _ => None,
                },
            };

            // Exit wins over a simultaneously completed navigation. Session shutdown closes
            // the connection and cancels its outstanding requests before joining the worker.
            if !matches!(action, Some(super::AppCommand::Quit)) && driver.poll_request_completions()
            {
                redraw.request(Instant::now(), RedrawPriority::Batched);
            }

            let command = driver.next_command(action, had_active_turn);
            if driver.poll_file_search() {
                redraw.request(Instant::now(), RedrawPriority::Batched);
            }
            if let Some(command) = command {
                match driver.execute(command).await {
                    CommandEffect::None => {}
                    CommandEffect::Quit => return Ok(TuiExit::UserRequested),
                    CommandEffect::Suspend => terminal.suspend()?,
                    CommandEffect::OpenWorkspace(path) => {
                        return Ok(TuiExit::OpenWorkspace { path });
                    }
                }
            }
            driver.report_recap_presence(terminal_focused);
            driver.schedule_refreshes();
            sync_process_resource_demand(
                &mut pump,
                driver.app_mut(),
                terminal.area()?,
                &mut process_resource_demand,
            );
            advance_stream(driver.app_mut(), &mut redraw, Instant::now());
            if redraw.take_due(Instant::now()) {
                draw_terminal(&mut terminal, driver.app_mut(), &mut output)?;
            }
        }
    }
    .await;
    let result = result.and_then(|exit| {
        terminal.set_screen_mode(driver.app().screen_mode())?;
        if driver.app().screen_mode() == terminal::ScreenMode::Inline {
            output.finish(&mut terminal, driver.app())?;
        }
        Ok(exit)
    });
    let pump_result = pump.shutdown().await;
    match (result, pump_result) {
        (Err(error), _) => Err(error),
        (Ok(_), Err(error)) => Err(error.into()),
        (Ok(exit), Ok(())) => Ok(exit),
    }
}

/// Commit deadlines are checked on every loop pass, even when input never becomes idle.
fn advance_stream(app: &mut App, redraw: &mut RedrawScheduler, now: Instant) {
    if app.advance_stream(now) {
        redraw.request(now, RedrawPriority::Immediate);
    }
}

fn next_wait(app: &App, redraw: &RedrawScheduler, now: Instant) -> Option<Duration> {
    let stream = app
        .stream_deadline()
        .map(|at| at.saturating_duration_since(now));
    match (redraw.wait_timeout(now), stream) {
        (Some(frame), Some(commit)) => Some(frame.min(commit)),
        (frame, commit) => frame.or(commit),
    }
}

fn sync_process_resource_demand(
    pump: &mut EventPump,
    app: &mut App,
    terminal_area: ratatui::layout::Rect,
    current: &mut ProcessResourceDemand,
) {
    let next = frame::process_resource_demand(app, terminal_area);
    if next == *current {
        return;
    }
    let request = pump.set_process_resource_demand(next);
    app.apply_process_resource_request(request);
    *current = next;
}

fn draw_terminal(
    terminal: &mut terminal::TerminalSession,
    app: &mut App,
    output: &mut inline::Output,
) -> Result<(), std::io::Error> {
    if app.screen_mode() == terminal::ScreenMode::Inline {
        app.fullscreen.clear();
    }
    terminal.set_screen_mode(app.screen_mode())?;
    terminal.set_program_status(program_status(app), app.terminal_dictation_status())?;
    terminal.set_mouse_mode(app.mouse_mode())?;
    terminal.set_cursor_color(app.render_context().cursor_color())?;
    match app.screen_mode() {
        terminal::ScreenMode::Fullscreen => terminal
            .draw(|terminal_frame, links| frame::draw_with_links(terminal_frame, app, links)),
        terminal::ScreenMode::Inline => output.draw(terminal, app),
    }
}

fn program_status(app: &App) -> terminal::ProgramStatus {
    use super::state::Status;
    let request_submitting = app
        .chat_panel
        .approval_view()
        .map(|view| view.submitting)
        .or_else(|| app.chat_panel.query_view().map(|view| view.submitting));
    if let Some(submitting) = request_submitting {
        return if submitting {
            terminal::ProgramStatus::Working
        } else {
            terminal::ProgramStatus::Blocked
        };
    }
    match app.status() {
        Status::WaitingForApproval | Status::WaitingForUserInput | Status::WaitingForCapability => {
            terminal::ProgramStatus::Blocked
        }
        Status::Working | Status::Cancelling => terminal::ProgramStatus::Working,
        Status::Ready | Status::Error => terminal::ProgramStatus::Idle,
    }
}

#[cfg(test)]
#[path = "event_loop_tests.rs"]
mod tests;

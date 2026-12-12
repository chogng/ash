//! Each instance owns one thread. Startup waits for its interrupt handle,
//! and shutdown closes the request channel before joining the thread.

use super::Event;
use super::engine;
use ash_plugin_host::protocol::HostMessage;
use std::io;
use std::sync::mpsc;
use std::thread;

pub(super) struct Worker {
    isolate: v8::IsolateHandle,
    requests: mpsc::Sender<HostMessage>,
    thread: thread::JoinHandle<()>,
}

impl Worker {
    pub(super) fn start(events: mpsc::SyncSender<Event>) -> io::Result<Self> {
        let (requests, inbox) = mpsc::channel();
        let (ready, handle) = mpsc::sync_channel(0);
        let thread = thread::Builder::new()
            .name("ash-ui-module".into())
            .spawn(move || {
                let result = std::panic::catch_unwind(|| {
                    engine::serve(ready, inbox, |reply| {
                        events.send(Event::Complete(reply)).is_ok()
                    });
                });
                if result.is_err() {
                    let _ = events.send(Event::Stopped(Err(io::Error::other(
                        "UI module thread failed",
                    ))));
                }
            })?;
        let isolate = handle
            .recv()
            .map_err(|_| io::Error::other("UI isolate startup failed"))?;
        Ok(Self {
            isolate,
            requests,
            thread,
        })
    }

    pub(super) fn submit(&self, message: HostMessage) -> io::Result<()> {
        self.requests
            .send(message)
            .map_err(|_| io::ErrorKind::BrokenPipe.into())
    }

    pub(super) fn interrupt(&self) {
        self.isolate.terminate_execution();
    }

    pub(super) fn finish(self) -> io::Result<()> {
        drop(self.requests);
        self.thread
            .join()
            .map_err(|_| io::Error::other("UI module thread failed"))
    }
}

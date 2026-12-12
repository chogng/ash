use super::Event;
use super::Failure;
use super::Response;
use super::stdio;
use super::worker::Worker;
use ash_plugin_host::MAX_INSTANCES;
use ash_plugin_host::protocol::ErrorCode;
use ash_plugin_host::protocol::HostMessage;
use ash_plugin_host::protocol::MAX_IN_FLIGHT_TURNS;
use ash_plugin_host::protocol::MAX_METHOD;
use ash_plugin_host::protocol::MAX_SOURCE;
use ash_plugin_host::protocol::Packet;
use ash_plugin_host::protocol::TURN_TIMEOUT;
use std::collections::BTreeMap;
use std::collections::VecDeque;
use std::io;
use std::sync::mpsc;
use std::time::Instant;

#[cfg(test)]
#[path = "dispatcher_tests.rs"]
mod tests;

#[derive(Default)]
struct Instance {
    worker: Option<Worker>,
    turns: usize,
    output: stdio::Allowance,
}

enum Status {
    Running { until: Instant },
    Cancelling { failure: Option<Failure> },
}

struct Active {
    instance: u64,
    status: Status,
}

pub(super) struct Dispatcher {
    sender: mpsc::SyncSender<Event>,
    output: stdio::Output,
    last_id: Option<u64>,
    instances: BTreeMap<u64, Instance>,
    waiting: VecDeque<Packet<HostMessage>>,
    active: Option<Active>,
}

impl Dispatcher {
    pub(super) fn new(sender: mpsc::SyncSender<Event>, output: stdio::Output) -> Self {
        Self {
            sender,
            output,
            last_id: None,
            instances: BTreeMap::new(),
            waiting: VecDeque::new(),
            active: None,
        }
    }

    pub(super) fn serve(mut self, events: mpsc::Receiver<Event>) -> io::Result<()> {
        let outcome = self.dispatch(&events);
        // An input error or EOF can race a running script. Unblock a worker
        // publishing its result before joining any of the isolate threads.
        drop(events);
        for (id, instance) in self.instances {
            if let Some(worker) = instance.worker {
                if self
                    .active
                    .as_ref()
                    .is_some_and(|active| active.instance == id)
                {
                    worker.interrupt();
                }
                worker.finish()?;
            }
        }
        outcome
    }

    fn dispatch(&mut self, events: &mpsc::Receiver<Event>) -> io::Result<()> {
        loop {
            let event = match self.active.as_ref() {
                Some(Active {
                    instance,
                    status: Status::Running { until },
                }) => {
                    // Check the clock even with a continuously readable input pipe.
                    let budget = until.saturating_duration_since(Instant::now());
                    if budget.is_zero() {
                        self.stop(*instance, Some(ErrorCode::ExecutionTimedOut.into()))?;
                        continue;
                    }
                    match events.recv_timeout(budget) {
                        Ok(event) => event,
                        Err(mpsc::RecvTimeoutError::Timeout) => continue,
                        Err(mpsc::RecvTimeoutError::Disconnected) => {
                            return Err(io::ErrorKind::BrokenPipe.into());
                        }
                    }
                }
                _ => events.recv().map_err(|_| io::ErrorKind::BrokenPipe)?,
            };
            match event {
                Event::Request(packet) => self.accept(packet)?,
                Event::Complete(reply) => self.complete(reply)?,
                Event::Stopped(result) => return result,
            }
            self.schedule()?;
        }
    }

    fn accept(&mut self, packet: Packet<HostMessage>) -> io::Result<()> {
        let id = packet.instance;
        match &packet.message {
            HostMessage::Close {} => return self.stop(id, None),
            HostMessage::Initialize { source } => {
                if self.last_id.is_some_and(|previous| id <= previous) {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "UI instance IDs must increase",
                    ));
                }
                self.last_id = Some(id);
                if self.instances.len() == MAX_INSTANCES {
                    return self.output.closed(id, None);
                }
                if source.len() > MAX_SOURCE {
                    return self
                        .output
                        .closed(id, Some(ErrorCode::InvalidProgram.into()));
                }
                self.instances.insert(id, Instance::default());
            }
            HostMessage::Dispatch { export, .. } => {
                if export.len() > MAX_METHOD {
                    return self.stop(id, Some(ErrorCode::QuotaExceeded.into()));
                }
            }
        }
        let Some(instance) = self.instances.get_mut(&id) else {
            return self
                .output
                .closed(id, Some(ErrorCode::InstanceClosed.into()));
        };
        if instance.turns == MAX_IN_FLIGHT_TURNS {
            return self.stop(id, Some(ErrorCode::QuotaExceeded.into()));
        }
        instance.turns += 1;
        self.waiting.push_back(packet);
        Ok(())
    }

    fn schedule(&mut self) -> io::Result<()> {
        if self.active.is_some() {
            return Ok(());
        }
        let Some(Packet { instance, message }) = self.waiting.pop_front() else {
            return Ok(());
        };
        let slot = self.instances.get_mut(&instance).expect("queued instance");
        let worker = match &mut slot.worker {
            Some(worker) => worker,
            vacant => vacant.insert(Worker::start(self.sender.clone())?),
        };
        let until = Instant::now() + TURN_TIMEOUT;
        worker.submit(message)?;
        self.active = Some(Active {
            instance,
            status: Status::Running { until },
        });
        Ok(())
    }

    fn complete(&mut self, reply: Response) -> io::Result<()> {
        let Active { instance, status } = self.active.take().expect("one response per active turn");
        if let Status::Cancelling { failure } = status {
            return self.stop(instance, failure);
        }
        let slot = self.instances.get_mut(&instance).expect("active instance");
        slot.turns -= 1;
        match reply {
            Ok(messages) => {
                if self.output.send(instance, &slot.output, messages)? {
                    return Ok(());
                }
                self.stop(instance, Some(ErrorCode::QuotaExceeded.into()))
            }
            Err(failure) => self.stop(instance, Some(failure)),
        }
    }

    fn stop(&mut self, id: u64, failure: Option<Failure>) -> io::Result<()> {
        self.waiting.retain(|entry| entry.instance != id);
        if let Some(active) = self.active.as_mut().filter(|active| active.instance == id) {
            if matches!(active.status, Status::Running { .. }) {
                active.status = Status::Cancelling { failure };
                let worker = self.instances[&id].worker.as_ref().expect("active worker");
                worker.interrupt();
            }
            // The completion event retires this turn even if V8 raced the interrupt.
            return Ok(());
        }
        if let Some(worker) = self.instances.remove(&id).and_then(|slot| slot.worker) {
            worker.finish()?;
        }
        self.output.closed(id, failure)
    }
}

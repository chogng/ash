//! The writer uses the parent's framing codec. A turn's replies are enqueued
//! together so a terminal error cannot split a group of promise settlements.

use super::Event;
use super::Failure;
use ash_plugin_host::MAX_INSTANCES;
use ash_plugin_host::READY;
use ash_plugin_host::framing::MAX_FRAME;
use ash_plugin_host::framing::codec;
use ash_plugin_host::protocol::MAX_IN_FLIGHT_TURNS;
use ash_plugin_host::protocol::Packet;
use ash_plugin_host::protocol::RuntimeMessage;
use futures::SinkExt;
use futures::executor::block_on;
use futures::io::AllowStdIo;
use std::io;
use std::sync::Arc;
use std::sync::mpsc;
use std::thread;
use tokio::sync::OwnedSemaphorePermit;
use tokio::sync::Semaphore;
use tokio_util::codec::FramedWrite;
use tokio_util::compat::FuturesAsyncWriteCompatExt;

#[cfg(test)]
pub(super) mod tests;

pub(super) struct Allowance(Arc<Semaphore>);

impl Default for Allowance {
    fn default() -> Self {
        Self(Arc::new(Semaphore::new(MAX_IN_FLIGHT_TURNS)))
    }
}

struct Batch {
    instance: u64,
    messages: Vec<RuntimeMessage>,
    _permit: Option<OwnedSemaphorePermit>,
}

pub(super) struct Output(mpsc::SyncSender<Batch>);

impl Output {
    fn enqueue(&self, batch: Batch) -> io::Result<()> {
        self.0
            .try_send(batch)
            .map_err(|_| io::Error::other("UI output queue unavailable"))
    }

    pub(super) fn send(
        &self,
        instance: u64,
        allowance: &Allowance,
        messages: Vec<RuntimeMessage>,
    ) -> io::Result<bool> {
        let Ok(permit) = allowance.0.clone().try_acquire_owned() else {
            return Ok(false);
        };
        self.enqueue(Batch {
            instance,
            messages,
            _permit: Some(permit),
        })?;
        Ok(true)
    }

    pub(super) fn closed(&self, instance: u64, failure: Option<Failure>) -> io::Result<()> {
        let mut messages = Vec::with_capacity(2);
        if let Some(Failure { code, detail }) = failure {
            messages.push(RuntimeMessage::Error {
                code,
                script_error: detail,
            });
        }
        messages.push(RuntimeMessage::Closed {});
        self.enqueue(Batch {
            instance,
            messages,
            _permit: None,
        })
    }
}

pub(super) fn connect(
    events: mpsc::SyncSender<Event>,
) -> io::Result<(Output, thread::JoinHandle<io::Result<()>>)> {
    let (sender, receiver) = mpsc::sync_channel(MAX_INSTANCES * (MAX_IN_FLIGHT_TURNS + 1));
    let errors = events.clone();
    let writer = thread::Builder::new()
        .name("ash-ui-stdout".into())
        .spawn(move || {
            let result = write(io::stdout().lock(), receiver);
            if let Err(error) = &result {
                let _ = errors.send(Event::Stopped(Err(error.kind().into())));
            }
            result
        })?;
    thread::Builder::new()
        .name("ash-ui-stdin".into())
        .spawn(move || {
            let result = read(io::stdin().lock(), &events);
            let _ = events.send(Event::Stopped(result));
        })?;
    Ok((Output(sender), writer))
}

fn read(mut input: impl io::BufRead, events: &mpsc::SyncSender<Event>) -> io::Result<()> {
    // EOF is only a clean disconnect at a frame boundary.
    let mut data = Vec::new();
    while !input.fill_buf()?.is_empty() {
        let mut length = [0; 4];
        input.read_exact(&mut length)?;
        let size = u32::from_le_bytes(length) as usize;
        if size > MAX_FRAME {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "oversized UI frame",
            ));
        }
        data.resize(size, 0);
        input.read_exact(&mut data)?;
        let packet = serde_json::from_slice(&data)?;
        events
            .send(Event::Request(packet))
            .map_err(|_| io::ErrorKind::BrokenPipe)?;
    }
    Ok(())
}

fn write(output: impl io::Write, batches: mpsc::Receiver<Batch>) -> io::Result<()> {
    let mut output = FramedWrite::new(AllowStdIo::new(output).compat_write(), codec());
    block_on(output.send(READY.into()))?;
    for batch in batches {
        for message in batch.messages {
            let bytes = serde_json::to_vec(&Packet {
                instance: batch.instance,
                message,
            })?;
            block_on(output.send(bytes.into()))?;
        }
    }
    Ok(())
}

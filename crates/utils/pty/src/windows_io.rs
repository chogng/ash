//! ConPTY supplies synchronous pipe handles. Keep channel waits on Tokio so
//! output backpressure never parks a worker in a blocking channel operation.

use crate::WindowsTtyInputNormalizer;
use portable_pty::MasterPty;
use std::io;
use std::io::Read;
use std::io::Write;
use tokio::sync::mpsc;
use tokio::task::AbortHandle;
use tokio::task::spawn_blocking;

pub(super) struct TerminalIo {
    reader: Box<dyn Read + Send>,
    writer: Box<dyn Write + Send>,
}

impl TerminalIo {
    pub(super) fn prepare(master: &dyn MasterPty) -> anyhow::Result<Self> {
        Ok(Self {
            reader: master.try_clone_reader()?,
            writer: master.take_writer()?,
        })
    }

    pub(super) fn run(
        self,
        mut input: mpsc::Receiver<Vec<u8>>,
        output: mpsc::Sender<Vec<u8>>,
    ) -> [AbortHandle; 2] {
        let Self {
            mut reader,
            mut writer,
        } = self;
        let read = tokio::spawn(async move {
            loop {
                let next = spawn_blocking(move || {
                    let mut bytes = vec![0; 8192];
                    match reader.read(&mut bytes) {
                        Ok(0) => return None,
                        Ok(count) => bytes.truncate(count),
                        Err(error) if error.kind() == io::ErrorKind::Interrupted => bytes.clear(),
                        Err(_) => return None,
                    }
                    Some((reader, bytes))
                })
                .await;
                let Ok(Some((handle, bytes))) = next else {
                    break;
                };
                reader = handle;
                if !bytes.is_empty() {
                    let _ = output.send(bytes).await;
                }
            }
        });
        let write = tokio::spawn(async move {
            let mut normalizer = WindowsTtyInputNormalizer::default();
            while let Some(bytes) = input.recv().await {
                let normalized = normalizer.normalize(&bytes);
                let Ok(Ok(handle)) = spawn_blocking(move || {
                    writer.write_all(&normalized)?;
                    writer.flush()?;
                    io::Result::Ok(writer)
                })
                .await
                else {
                    break;
                };
                writer = handle;
            }
        });
        [read.abort_handle(), write.abort_handle()]
    }
}

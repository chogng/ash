//! FFmpeg is a packaged, private executable. Keep it off PATH, never evaluate a
//! shell command and restrict demuxers to the two video containers Ash imports.
use std::collections::HashMap;
use std::path::Path;
use std::path::PathBuf;
use std::process::Stdio;

use anyhow::Context;
use anyhow::Result;
use anyhow::ensure;
use ash_canvas_render::Pixmap;
use tokio::io::AsyncReadExt;
use tokio::io::AsyncWriteExt;
use tokio::process::Child;
use tokio::process::Command;

use crate::motion::Format;
use crate::motion::Plan;
use crate::render::Clip;
use crate::render::Video;

fn command() -> Result<Command> {
    let binary = if let Some(path) = std::env::var_os("ASH_MEDIA_FFMPEG") {
        PathBuf::from(path)
    } else {
        std::env::current_exe()?.with_file_name(format!("ffmpeg{}", std::env::consts::EXE_SUFFIX))
    };
    ensure!(
        binary.is_absolute() && binary.is_file(),
        "The packaged FFmpeg executable is missing"
    );
    let mut command = Command::new(binary);
    command
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .args([
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-filter_threads",
            "2",
        ]);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    Ok(command)
}

fn input(command: &mut Command, root: &Path, video: &Video) -> Result<()> {
    let demuxer = match video.media_type.as_str() {
        "video/mp4" => "mov",
        "video/webm" => "matroska",
        _ => anyhow::bail!("Unsupported video format"),
    };
    command
        .args([
            "-protocol_whitelist",
            "file",
            "-threads",
            "2",
            "-f",
            demuxer,
            "-i",
        ])
        .arg(video.file(root)?);
    Ok(())
}

/// One sequential decoder per visible video layer of the current shot.
/// A cut starts a new decoder at its source offset. A short clip holds its last frame.
pub(super) struct Decoder(Child);

impl Decoder {
    pub(super) async fn start(
        root: &Path,
        video: &Video,
        first: f64,
        rate: f64,
        pixels: &mut Pixmap,
    ) -> Result<Self> {
        let mut cmd = command()?;
        // Preserve the preceding frame between sample times. Shift the source
        // clock before sampling so a still holds the last frame at or before it.
        let pre_roll = first.min(1000.);
        cmd.arg("-ss")
            .arg(format!("{:.9}", (first - pre_roll) / 1000.));
        input(&mut cmd, root, video)?;
        let scale = format!(
            "scale={}:{}:flags=bilinear,format=rgba",
            pixels.width(),
            pixels.height()
        );
        let filter = format!(
            "tpad=stop_mode=clone:stop_duration=1,setpts=PTS-{:.9}/TB,fps={rate:.10}:start_time=0:round=up,{scale}",
            pre_roll / 1000.
        );
        let mut decoder = Self::spawn(cmd, &filter)?;
        if decoder.next(pixels).await? {
            return Ok(decoder);
        }

        // A split or still may start after this particular clip ends. Seek
        // relative to EOF and drain its tail into the same single surface.
        let mut tail = command()?;
        tail.args(["-sseof", "-1"]);
        input(&mut tail, root, video)?;
        let mut decoder = Self::spawn(tail, &scale)?;
        ensure!(decoder.next(pixels).await?, "Video has no readable frames");
        while decoder.next(pixels).await? {}
        Ok(decoder)
    }

    fn spawn(mut cmd: Command, filter: &str) -> Result<Self> {
        let child = cmd
            .args([
                "-map",
                "0:v:0",
                "-an",
                "-vf",
                filter,
                "-threads",
                "1",
                "-fps_mode",
                "passthrough",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .stdout(Stdio::piped())
            .spawn()
            .context("Could not start video decoding")?;
        Ok(Self(child))
    }

    pub(super) async fn next(&mut self, pixels: &mut Pixmap) -> Result<bool> {
        let Some(stdout) = &mut self.0.stdout else {
            return Ok(false);
        };
        let data = pixels.data_mut();
        if stdout.read(&mut data[..1]).await? == 0 {
            self.0.stdout.take();
            ensure!(self.0.wait().await?.success(), "Video decoding failed");
            return Ok(false);
        }
        stdout
            .read_exact(&mut data[1..])
            .await
            .context("Incomplete video frame")?;
        ash_canvas_render::premultiply(data);
        Ok(true)
    }
}

/// Source rate follows playbackRate with pitch preservation disabled. Delay in
/// samples keeps split boundaries and an empty lead-in on the same film clock.
async fn mix(command: &mut Command, root: &Path, clips: &[Clip<'_>], duration: f64) -> Result<()> {
    // A film may mix silent footage with clips that contain audio. FFmpeg's
    // filter graph requires every named input to exist, even for a muted cut.
    let mut tracks = HashMap::new();
    for clip in clips {
        let video = clip.video;
        if tracks.contains_key(&video.sha256) {
            continue;
        }
        let mut probe = self::command()?;
        input(&mut probe, root, video)?;
        let status = probe
            .args([
                "-map",
                "0:a:0",
                "-frames:a",
                "1",
                "-c:a",
                "copy",
                "-f",
                "null",
                "-",
            ])
            .status()
            .await?;
        tracks.insert(&video.sha256, status.success());
    }
    let clips: Vec<_> = clips
        .iter()
        .filter(|clip| tracks[&clip.video.sha256])
        .collect();
    ensure!(
        !clips.is_empty(),
        "No readable audio was found in these videos. Export the MP4 without audio."
    );
    // Rebuild timestamps from the output sample count. In particular a
    // single delayed input can otherwise propagate missing PTS to the muxer.
    let mut graph = String::new();
    let mut labels = String::new();
    for (i, clip) in clips.iter().enumerate() {
        let index = i + 1;
        command
            .arg("-ss")
            .arg(format!("{:.9}", clip.source / 1000.));
        input(command, root, clip.video)?;
        let delay = (clip.start * 48.).round() as u64;
        let rate = (48000. * clip.speed).round() as u64;
        let seconds = clip.length / 1000.;
        graph.push_str(&format!("[{index}:a:0]asetpts=PTS-STARTPTS,aresample=48000,asetrate={rate},aresample=48000,atrim=duration={seconds:.9},adelay={delay}S:all=1,asetpts=N/SR/TB[a{i}];"));
        labels.push_str(&format!("[a{i}]"));
    }
    graph.push_str(&format!(
        "{labels}amix=inputs={}:normalize=0,asetpts=N/SR/TB,apad,atrim=duration={duration:.9}[audio]",
        clips.len()
    ));
    let script = root.join("mix");
    std::fs::write(&script, graph)?;
    command.arg("-/filter_complex").arg(script).args([
        "-map", "[audio]", "-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "128k",
    ]);
    Ok(())
}

pub(super) struct Encoder(Child);

impl Encoder {
    pub(super) async fn start(root: &Path, plan: Plan, clips: &[Clip<'_>]) -> Result<Self> {
        let mut cmd = command()?;
        cmd.args([
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "-video_size",
            &format!("{}x{}", plan.width, plan.height),
            "-framerate",
            &plan.frame_rate.to_string(),
            "-i",
            "pipe:0",
        ]);
        if plan.sound {
            mix(
                &mut cmd,
                root,
                clips,
                f64::from(plan.frames) / f64::from(plan.frame_rate),
            )
            .await?;
        }
        cmd.args(["-map", "0:v:0"]);
        match plan.format {
            Format::Mp4 => cmd.args([
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "18",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
                "-f",
                "mp4",
            ]),
            // A per-frame palette keeps the graph streaming even for a long film.
            Format::Gif => cmd.args([
                "-vf",
                "split[a][b];[a]palettegen=stats_mode=single[p];[b][p]paletteuse=new=1",
                "-loop",
                "0",
                "-f",
                "gif",
            ]),
            Format::Png => anyhow::bail!("PNG uses the canvas rasterizer"),
        };
        Ok(Self(
            cmd.arg(root.join("output"))
                .stdin(Stdio::piped())
                .spawn()
                .context("Could not start FFmpeg")?,
        ))
    }

    pub(super) async fn write(&mut self, frame: &Pixmap) -> Result<()> {
        self.0
            .stdin
            .as_mut()
            .context("Missing encoder input")?
            .write_all(frame.data())
            .await
            .context(
                "FFmpeg stopped while encoding the film. Check the source video and audio tracks.",
            )
    }

    pub(super) async fn finish(mut self) -> Result<()> {
        drop(self.0.stdin.take());
        ensure!(
            self.0.wait().await?.success(),
            "FFmpeg could not finish encoding the film. Check the source video and audio tracks."
        );
        Ok(())
    }
}

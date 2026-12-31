# ash-livekit-client

`ash-livekit-client` 提供管道客户端和协议，`ash-livekit-host` 构建 `ash-livekit-client` 媒体程序。

- 使用官方 LiveKit 信令协议与 `webrtc-rs`，自行管理房间、轨道和媒体收发。
- 发布、接收 48 kHz 单声道 PCM，保留参与者和轨道身份。
- 输出有界控制事件、音频和共享视频队列，丢弃超过 200 ms 的积压帧。
- 按轨道分别缓冲和混音；保留音源身份，支持轨道音量与移除后清理。
- 清空播放缓存保留现有轨道音量；轨道真正移除或房间更换时释放对应设置。
- 封装 24/48 kHz 的 10 ms 重采样。
- 关闭或丢弃房间时终止收流任务；控制事件过载结束连接。
- 设备采集、播放及 AEC/NS/AGC 由 `voice-host` 负责。

## Screen sharing

The desktop offers 30, 60 (default) and experimental 120 fps limits. The
sender preserves the aspect ratio, rounds to even dimensions and caps video
at 1920 × 1080. The selected rate is an upper bound. Window updates,
capture cadence, encoder throughput, network capacity, decoding and the
viewer's display can each reduce the observed rate. The publisher samples
the latest frame and refreshes static content with a keyframe once a second
for late subscribers. It does not interpolate frames.

- On macOS, ScreenCaptureKit delivers video-range NV12 surfaces to
  VideoToolbox. At high refresh rates the capture stream requests every
  available update and leaves pacing to the publisher.
- On Windows, a D3D11 video processor scales Windows Graphics Capture
  textures and converts BGRA to NV12 in one pass. The Media Foundation
  encoder uses the capture device through a DXGI device manager. Each
  encoded input owns a separate surface so capture can release its frame.
  Drivers that reject texture input can use the same NV12 data in system
  memory. If video processing itself is unavailable, capture falls back
  to the CPU pixel path.
- If hardware initialization or encoding fails, the sender falls back to
  OpenH264 at up to 30 fps. A device that cannot encode the selected rate
  may therefore perform better with a lower limit.

The renderer probes WebCodecs for hardware H.264 decoding at call start
and opts in via `screenH264`. The media process reassembles RTP into Annex B
access units. The decoder reads the actual AVC profile and level from the
SPS. After a sequence gap it waits for a fresh IDR. Each track owns a
WebCodecs decoder and closes each VideoFrame after drawing it to a canvas.

Local desktop calls request `screenBinary`. The media process binds one
loopback WebSocket per room. An authorized `call/screenFrames` request returns
the track list and a room capability, even before the first remote track
arrives. The renderer sends the ticket in the WebSocket subprotocol. Both
directions transport compressed frames without JSON or Base64. The viewer
acknowledges one frame at a time. An upload can proceed while a viewer
credit is outstanding. Each direction queues at most eight frames.
Rejoining retires the socket and issues a new capability.
Remote app servers, older clients and unavailable loopback listeners retain
the bounded RPC path.

Viewers without WebCodecs H.264 support and legacy VP8 tracks use the JPEG path.
The media process decodes, rotates and compresses once with libjpeg-turbo
(CMake required at build time). The server accepts older RGBA sources too.
Deploy the media process, app server and renderer together for direct video.

For a local call, the desktop and the managed LiveKit Server both enable
loopback ICE candidates. The server limits media addresses to `127.0.0.1/32`.
A separately managed server accessed over plain `ws://localhost` must provide
reachable loopback media candidates too. Remote `wss://` rooms use the standard
network interfaces and ICE servers.

The following integration tests use an explicitly supplied LiveKit Server
(verified with 1.13.7) bound to loopback.

```sh
ASH_TEST_LIVEKIT_SERVER=/absolute/path/livekit-server just test ash-livekit-host --features host --test room -- --ignored
```

The screen test sends synthetic audio while sharing 720p and 1080p in sequence.
It checks both direct H.264 and JPEG delivery, decoded dimensions, changing images,
frame rate, track removal and republication. It does not access the microphone.
By default it uses generated frames at 30 fps. To exercise native capture, set
`ASH_TEST_SCREEN_WINDOWS` to two comma-separated window IDs for animated test
windows sized 1280 × 720 and 1920 × 1080 respectively. On macOS use windows
that change continuously at 60 fps or faster. The test requires at least 90%
of the target rate at the receiving media client. Only use windows whose
contents can be shared with the local test room. On macOS the hardware-only
encoder test needs no screen recording permission.

```sh
cargo test --locked --profile dev-small -p ash-screen-capture --features h264 --lib hardware_encodes -- --ignored --nocapture
```

### Desktop playback

For a GPU-enabled two-profile test, set `ASH_TEST_CALL_SCREEN_WINDOW` to
the unique title of a synthetic, animated 1920 × 1080 window and set
`ASH_TEST_LIVEKIT_SERVER` as above. Run
`pnpm test:smoke:desktop test/smoke/areas/call/channel-call.spec.ts`.
Both microphones stay muted. Set `ASH_TEST_SCREEN_FPS=120` to opt into the
high-refresh test. Use a source that produces at least the selected rate.
The test counts binary H.264 messages, checks Chromium's platform decoder on
macOS and Windows, and measures canvas draws, distinct animation ticks with
new content and canvas capture-stream presentations over eight seconds. It
requires at least 90% of the target draw rate and 90% of the lesser of the
target and observed display rate for distinct updates. These are local
playback measurements. They cannot establish physical panel scanout.

To measure the capture stage alone, use the same dedicated animated test
window and environment variables, then run

```sh
cargo test --locked --profile dev-small -p ash-screen-capture --features h264 --test capture_tests native_video_surface_rate -- --ignored --nocapture
```

#### Sharing the current workbench on macOS and Windows

Select **This Ash window** to share the current workbench's web content.
Other native windows, system menus and separate child views are outside
this surface. The Electron main process selects the requesting window
itself. The call service checks the speaker's permissions before starting
capture. Native display and window entries still use the platform capture
backends.

The visible workbench uses [HTML-in-Canvas](https://developer.chrome.com/docs/web-platform/html-in-canvas)
on Electron 45.8.2. The workbench enables the experimental `CanvasDrawElement`
feature and checks for the required APIs before offering this source.
During a share it moves the live `#app` subtree into a drawable canvas and
updates hit testing after painting. It samples changed frames at up to the
requested rate and refreshes idle content for late subscribers. A resize
keeps the local surface at device resolution and fits the outgoing image
into the original frame without stretching it. Stop and context loss
restore the original document and background throttling setting.

A `VideoFrame` from that canvas goes to the real-time WebCodecs H.264
encoder with hardware acceleration requested. This skips the WebContents
tab capture path, which [requests I420 in Chromium 156](https://github.com/chromium/chromium/blob/156.0.8078.159/third_party/blink/renderer/modules/mediastream/media_stream_constraints_util_video_content.cc#L208-L210).
The visible path keeps the surface in Chromium. It does not export a
native texture handle or guarantee that the driver performs no copies or
color conversion. Overlays outside `#app` and embedded third-party content
may be absent. Use a native capture source when those surfaces are needed.

Only compressed Annex B data reaches the Rust media process. Each upload
carries tag 2, a 36-byte ASCII share UUID and the low 32 bits of the source
timestamp in microseconds, in network byte order. After queue loss, the
publisher waits for a complete random access unit. A new share uses a fresh UUID.

Electron exposes [shared textures](https://www.electronjs.org/docs/latest/api/shared-texture)
for [offscreen windows](https://www.electronjs.org/docs/latest/tutorial/offscreen-rendering).
The development-only `--ash-offscreen-workbench` option creates the sender
in this mode at startup. The offscreen sender cannot serve as a normal
interactive window. It imports BGRA/RGBA textures (IOSurface on macOS,
NT handles on Windows). The preload transfers VideoFrames without passing
native handles into page script. At most three source textures remain in
flight. Electron releases each after the GPU and all references finish.
The pinned macOS encoder rejected opaque NV12 shared images in this mode.

With the local LiveKit prerequisites above, use dedicated test profiles
for both participants. Run the following tests from the repository root.

```sh
ASH_TEST_CALL_RENDERER=interaction ASH_TEST_SCREEN_FPS=120 pnpm test:smoke:desktop test/smoke/areas/call/channel-call.spec.ts
ASH_TEST_CALL_RENDERER=1 ASH_TEST_SCREEN_FPS=120 pnpm test:smoke:desktop test/smoke/areas/call/channel-call.spec.ts
ASH_TEST_CALL_RENDERER=texture ASH_TEST_SCREEN_FPS=120 pnpm test:smoke:desktop test/smoke/areas/call/channel-call.spec.ts
```

The interaction test uses an ordinary desktop window with no frame counter.
It opens an untitled file, inserts 400 lines, scrolls, resizes the window,
opens and closes the command palette and types after 5.5 seconds of idle
time. It compares downsampled sender screenshots to decoded video, including
a separate check of the pixels that changed. It writes the full decoded
frame to `received-editor.png` in the test output. It traces GPU and CPU frame
preparation throughout the interaction, checks editing after stop, starts
another share and dispatches a synthetic canvas context loss event.

The other two tests animate frame IDs and count distinct IDs decoded by
a second desktop over eight seconds. They check the window mode, RGB
input format, GPU preparation and absence of CPU preparation during warmup.
Only the tests read pixels back for verification.

On an M2 Max with a 160 Hz external display, a local 1080p120 call used
VideoToolbox on the receiver. The last two visible-window runs followed
a fix for overlapping shutdown requests. All four used the same capture path.

| Sender                         | Distinct decoded IDs/s | Canvas updates/s | Sequence gaps |
| ------------------------------ | ---------------------: | ---------------: | ------------: |
| Visible workbench, BGRX, run 1 |                 115.25 |           111.62 |             2 |
| Visible workbench, BGRX, run 2 |                 119.99 |           119.11 |             0 |
| Visible workbench, BGRX, run 3 |                 120.00 |           118.87 |             0 |
| Visible workbench, BGRX, run 4 |                 119.86 |           119.23 |             0 |
| Offscreen shared texture, BGRA |                 119.99 |           116.62 |             0 |

In a separate interaction run, Chromium reported 247 GPU preparations and
zero CPU preparations with BGRX inputs. All seven image checks passed.
The peer received 92 frames during 90 wheel events over 1.22 seconds.
That count follows editor changes and input timing.

The frame ID rates cover a synthetic animation on local loopback. They do not
establish physical scanout, text legibility or performance on a WAN.
The Windows path still needs a hardware run. Recheck the sender trace
and interactions on both platforms when updating Electron.

#### Diagnosing macOS frame pacing

On macOS 14 or later, run this probe from the repository root with the
Swift toolchain and screen recording permission. It creates a 1920 × 1080
Metal window and restricts ScreenCaptureKit to that window by ID and PID.
It leaves the system display mode unchanged.

```sh
probe=crates/screen-capture/tests/macos_frame_pacing.swift
swift -O "$probe"
swift -O "$probe" --no-vsync
swift -O "$probe" --timer
swift -O "$probe" --timer --no-vsync
```

The default uses CAMetalDisplayLink. `--timer` requests drawables on a
timer at the display's maximum rate. `--no-vsync` disables synchronization
on the test layer only. To use the window in the desktop or native test
above, add `--source-only` and run the printed export in the test shell.
This skips the probe's own capture. Stop the source with Ctrl+C.

The probe measures Metal presentations before and during capture. It
matches the frame IDs encoded in the pixels of each NV12 sample to Metal's
[presentation callbacks](https://developer.apple.com/documentation/metal/mtldrawable/presentedtime)
for the same range of submissions. A step of two means one intermediate
submission was skipped. Check the counts of IDs seen only on one side
to distinguish presentation drops from capture losses. The probe requests
the [maximum available capture rate](https://developer.apple.com/documentation/screencapturekit/scstreamconfiguration/minimumframeinterval).
Its CPU read of the marker runs only in this diagnostic.

On one M2 Max with a 160 Hz external display, the default probe submitted
160 frames/s. The median presentation interval was 12.5 ms before and
during capture. All 426 presented IDs in the measured capture interval
arrived exactly once. The other 426 submissions finished on the GPU at
least 1 ms before their presentation targets but were never presented.
With synchronization off, the same display link yielded 105 unique
frames/s in one run. Results depend on the source and system load.

In separate two-profile desktop runs with `--source-only` at 160 Hz,
the receiving canvas updated at 80.0 fps by default, 85.5 fps with
`--no-vsync`, and 100.7 fps with `--timer --no-vsync`. All three missed
the 108 fps threshold for the 120 fps test. An earlier 120 Hz test at
the same resolution reached approximately 120 fps in both native capture
and desktop playback.

On Windows, `gpu_surface_encodes_without_memory_input` in `ash-screen-capture`
tests the D3D11 scaler, Rec.709 chroma and hardware H.264 texture input.
It bypasses memory fallback so a driver without DXGI support fails the test.
Run it with `--features h264 --lib` and `-- --ignored` on a compatible GPU.

### 频道通话联调

`host/tests/channels.rs` 启动真实协作服务和 LiveKit，用两个独立媒体进程通过频道权限入房。
验证双向可辨识音频、静音与恢复、编辑者降为只读后的收听与发布限制，以及撤权后旧连接退出、缓存票据无法收听或向新房间注入音频。服务进程和临时配置随测试退出清理。

```sh
scripts/.venv/bin/python -B build/lib/livekit.py aarch64-apple-darwin
scripts/.venv/bin/python -B scripts/cargo.py build --profile ci-test \
  -p ash-collab-server -p ash-livekit-host --features ash-livekit-host/host
ASH_TEST_LIVEKIT_SERVER="$PWD/third_party/.cache/livekit/1.13.7/aarch64-apple-darwin/livekit-server" \
ASH_TEST_COLLABORATION_SERVER="$PWD/.build/cargo/ci-test/ash-collab-server" \
ASH_LIVEKIT_CLIENT_PATH="$PWD/.build/cargo/ci-test/ash-livekit-client" \
just test ash-livekit-host --features host --test channels -- --ignored --nocapture
```

以上为 macOS ARM64 示例；其他平台使用对应目标与可执行文件后缀。
显式增加 `ASH_TEST_VOICE_HOST=/absolute/path/ash-voice-host` 可打开真实默认输入和输出：
戴耳机说话，测试检查麦克风帧在另一客户端解码，并将对方返回的测试音通过设备播放。
只记录帧数，不保存麦克风录音。没有该变量时完全不打开物理设备。

桌面双配置验收使用 `test/smoke/areas/call/channel-call.spec.ts`：

```sh
ASH_TEST_LIVEKIT_SERVER=/absolute/path/livekit-server \
pnpm test:smoke:desktop test/smoke/areas/call/channel-call.spec.ts
```

它通过频道树加入，验证双方默认静音、开麦状态同步、停止／恢复收听、角色降级后的自动重连和成员移除。
需要真实输入、输出设备。仅在明确验收无麦克风场景时设置 `ASH_TEST_CALL_ALLOW_NO_MICROPHONE=1`；
该模式只接受具体的设备缺失错误，并标注物理采集未验证，不能作为真人开麦通过的证据。

- 进程内所有房间共享 Ash 的 HTTP／WebSocket 传输；首次连接前注册一次，再次入房、连接诊断和区域发现继续使用同一网络策略。
- `stats` 返回 Ash 自己的发布端与订阅端报告计数，不向调用方暴露 SDK 类型。
- `livekit-signaling` 与 `livekit-protocol` 负责服务端信令，`webrtc-rs` 负责 ICE、DTLS、SRTP 与 RTP；PCM 和共享画面的编解码分别使用 `opus-rs` 与 `oxideav-vp8`。

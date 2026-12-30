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

On macOS the call service requests up to 60 fps for both 720p and 1080p.
The sender preserves the aspect ratio, rounds to even dimensions and caps
the image at 1920 × 1080. ScreenCaptureKit can supply up to two updates per
output interval to tolerate jitter. Only the latest BGRA surface is retained
and handed to VideoToolbox. The compression session requires hardware
acceleration. If it cannot start or fails during a call, the sender switches
to OpenH264. Software encoding is capped at 30 fps on all platforms.

Capture updates drive publication independently of the monitor refresh rate.
The publisher skips stale frames and sends a keyframe every second so late
subscribers can see a static desktop.

At call start the renderer probes WebCodecs for hardware H.264 decoding and
opts in via `screenH264`. The same choice applies when rejoining a room. For
these viewers the media process reassembles RTP into H.264 Annex B access
units. The app server forwards the original compressed bytes through the
existing base64 RPC. It keeps up to 12 ordered units and 2 MiB per track.
After a sequence gap the renderer waits for an IDR with both parameter sets.
Each track owns a WebCodecs decoder and draws VideoFrames onto a canvas,
closing each frame immediately after drawing it.

Viewers without this capability and legacy VP8 tracks use the JPEG path.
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
Both microphones stay muted. The test checks the decoder reported by
Chromium on macOS and measures decoded frames drawn to the receiving
canvas and frames presented by its capture stream over eight seconds.
This measures local desktop playback, not physical display scanout.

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

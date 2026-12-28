# Memory diagnostics

The [sampler](src/process_resources.rs) measures process resources. The
[recording service](src/session.rs) combines those readings with evidence
reported by each client. A rise in resident memory warrants investigation.
Confirm retention with a repeatable scenario and allocation or object lifetime evidence.

## Record a scenario

1. Start from an idle workbench with the diagnostics service. Run **Start Memory Diagnostics**.
2. Repeat a bounded action, such as opening and closing the same document.
   Return to the idle state between runs. Check **Show Memory Diagnostics**
   for the target, sample count and gaps.
3. Run **Stop Memory Diagnostics** and **Export Memory Diagnostic Report**
   on the original connection. Compare the same metric for the same process
   across cycles. A restarted process begins a new observation.

The [Electron collector](../../src/ash/platform/memory/electron-main/electronMemoryCollector.ts)
distinguishes main and renderer metrics. A renderer with an attached debugger
can lack heap and DOM readings. Treat missing readings as gaps. Process memory,
JS heap and object counts have different units and cannot be summed.

In the [TUI](../tui/README.md), enable `memoryDiagnostics` under `[tui]` and
check the diagnostics tab in the status view. The [TUI collector](../tui/src/memory.rs)
supplies runtime counters independently of the conversation.

## Trace a recording

The [RPC processor](../app-server/src/server/request_processors/memory_diagnostics.rs)
binds each recording to its connection. The [wire types](../memory-diagnostics-contract/src/lib.rs)
describe the evidence and report.

- `memoryDiagnostics/start` accepts 10 to 1,800 seconds. A matching request ID
  and payload return the existing report while retained. Reusing the ID with
  different parameters or starting another active recording on the same
  connection returns a conflict.
- `memoryDiagnostics/submit` carries client observations. Use
  `memoryDiagnostics/read` for the report. The service samples every five
  seconds and bounds storage to eight sessions, 32 targets per session
  and 360 samples per target.
- `memoryDiagnostics/stop` ends sampling. Reports expire after ten minutes.
  Closing the owning connection releases its sessions. Read the resource
  returned by `memoryDiagnostics/export` with `resource/read` and release it
  with `resource/release`.

The [session tests](src/session_tests.rs) cover ownership, limits and gaps.
The [original verification record](../docs/archive/memory-diagnostics.md)
documents the platforms and scenarios tested at that revision.

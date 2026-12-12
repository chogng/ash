---
name: test-tui-pty
description: Test Ash Code behavior that depends on the real CLI process, PTY, or host terminal. Covers raw mode, terminal encoding and resize, signals, process composition, resume across startup, and transport wiring.
---

# Test Ash Code across a real terminal boundary

## Own the real-process scenario

- Group scenario bodies by the behavior they verify under `cli/tests/tui/` and keep `cli/tests/tui_real_scenarios.rs` as the single integration-test entry point. Reuse `cli/tests/support`; do not add a separate Cargo test target for each scenario.
- Drive the CLI through `TuiProcess` and use its `assert_snapshot` method for terminal frames. Snapshots are stored under `cli/tests/snapshots/`.
- Assert observable state, output, timing, lifecycle, protocol payloads, and side effects separately where the scenario makes a behavioral claim. A terminal snapshot alone does not prove a command or side effect occurred.
- Keep detailed interaction and rendering combinations in App simulation tests. Choose representative PTY cases that demonstrate behavior specific to a real process, terminal, or transport.

## Make capture deterministic

Wait for terminal output revision to advance and reach a quiet frame before capturing. Keep that revision independent of any bounded raw-output diagnostic buffer so truncating diagnostics cannot make a changing screen appear stable.

A screen marker must distinguish the target state from the state before the action. Text already visible in a background list, transcript, or covered screen does not prove that navigation completed. If a wait returns too early, check whether the marker was present before the action and strengthen the state predicate.

Replace timing guesses with a gate, stable-screen wait, or explicit expected marker. A timeout may bound the wait, but a sleep must not be the condition that makes a snapshot ready. Use fixed fixture values and normalize host paths, generated IDs, wall-clock values, or platform separators only when they are outside the tested contract.

## Run and review

Run real PTY scenarios through the repository entry point:

```bash
just test-tui <test-filter>
```

This entry point builds the matching App Server daemon before running the CLI integration test. Do not invoke the `ash-cli` PTY target directly: a stale daemon binary can disagree with the newly built client.

Review every affected pending snapshot, including snapshots outside `crates/tui/`:

```bash
find cli -name '*.snap.new' -print
cargo insta show path/to/snapshot.snap.new
```

Read every changed row and confirm the frame reached the intended state. Treat diffs as evidence rather than approval; trace unexpected text or layout to its owner. Accept a reviewed snapshot by its exact expected path:

```bash
cargo insta accept --snapshot path/to/snapshot.snap
```

After acceptance, rerun the same `just test-tui` filter without an update environment variable and confirm `find cli -name '*.snap.new' -print` returns no pending snapshots. Do not use `INSTA_UPDATE=always` as the ordinary update workflow.

Use `just ash-code` for an interactive terminal run when it materially improves verification. When driving it programmatically, send text and Enter in separate writes, wait for a state-specific marker before the next action, and use an isolated profile or fixture for scenarios that write configuration or repository state. Interactive verification supplements automated tests; it does not replace them.

Playwright's `validate-ui-scenario` covers Ash's graphical Web/Electron window. It does not replace this PTY flow for `ash code` terminal behavior.

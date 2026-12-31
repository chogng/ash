# Running a project on another computer

Install Ash Desktop with the Cloud device component on each computer. Use one trusted Ash Cloud installation with device execution protocol v2. Both computers need outbound access to its private HTTPS address. The host terminates TLS on both sides and can read transferred code, commands and results.

## Set up access once

1. On the Cloud host, open the local console and add an execution device. Create a separate code for each computer in the same account. Redeem each code before generating the next one.
2. On each computer open **Settings → Ash Cloud → Remote execution**. Enter the server address and device code, then choose **Add device**. Existing content credentials grant no command execution privileges.
3. On the computer that will run jobs, select the device that may send them, choose **Allow device** and verify the account, origin and complete device ID in the native confirmation. This grants arbitrary command execution with the OS user’s permissions. Use a dedicated unprivileged account.
4. On the sender, select the new **Execution environment**. To enable commands in the other direction, repeat the authorization there. Each target currently accepts one controller and one running job at a time.

Ash remembers the selected target and authorization using machine-local encrypted storage. When hosting is enabled on Windows, closing the last window leaves Ash running in the tray. Use the existing run-on-startup preference to start Ash at login. Keep the target awake.

## Ask the agent to test the current project

Open the Git repository root in a local Desktop Agent Window with read and command permissions. For example, ask **Test this project on Windows and show the failing tests** or **Run cargo test --locked on build-pc**. The agent inspects the project to choose a command. It can use a specific device name or an OS. For an OS request, Ash uses the selected matching device or a single eligible match. If the selection is offline, or the choice is ambiguous, check the device settings or specify a name. The agent does not change the manual selection.

The built-in `cloud_test` tool follows the sender's existing execution approval policy. Approval covers sending the project snapshot and running the specified command. The receiving device keeps its existing one-time grant. Ash uses the exact local checkout bound to the current turn, including an isolated worktree when present. It checks live directory permissions and any explicit grant on the original project. There is no model-supplied path or folder dialog. Open the repository root itself, since the snapshot must not include a parent repository. Save edits before testing. The snapshot includes tracked working changes and all untracked files that Git does not ignore, including newly created source and test files. No staging or commit is needed. Git applies nested `.gitignore` rules, local exclusions and global ignores. Ash builds the snapshot with a temporary index and leaves the real staging area untouched. Check for secrets before sending. Tracked files are included even if they match an ignore rule, and unignored local files travel too. Repository history stays on the sender.

The result includes the device, command, Git tree ID, number of included untracked files, job ID, combined log tail and exit status. A short test can finish in the first call. For longer tests the agent follows the job with `cloud_test_result`. After reconnecting, ask **How did the last remote test finish?** in the same conversation. The tool resolves the job from that conversation's receipts without launching it again. It returns up to 16,384 UTF-16 code units of recent logs and marks truncated output. Use **Recent jobs** on the original device for the full retained log or when the initial submission was interrupted before the conversation recorded a job ID. Stopping an observation leaves an accepted job running. To terminate it, use **Stop** in Recent jobs.

## Repeat a test

With updated helpers and relay, the first Cloud test transfers a full Git tree. Later tests send only changed objects. A rename can reuse an existing blob, a deletion removes the old path and an unchanged tree sends no pack. The agent receipt reports `sync_mode` (`full`, `incremental` or `unchanged`), `uploaded_bytes` for the compressed pack and `cache_reused` for whether the target preserved cache directories. This flag does not guarantee a compiler cache hit.

The runner keeps the two most recent private checkouts for the authorized device. A different repository path or file inclusion policy gets its own checkout. The runner restores source files, removes stray outputs and preserves common directories such as `node_modules/`, `target/`, `.venv/` and `.gradle/`. Recognized dependency changes such as a changed `package-lock.json` or `Cargo.lock` clear these directories. Use the project's setup command on a cold checkout. Ash leaves dependency installation to the command. Repeating an unconditional install can discard the benefit.

The checkout survives a sender or relay disconnect. Eviction, cancellation, timeout, revocation or restarting the target runner clears it. Older components use full disposable checkouts.

## Send work and recover results

Enter a program with literal arguments. Quote arguments containing spaces. **Run command** starts it in the remote home folder. **Test Git project** opens a native folder picker and sends a snapshot of all tracked files in the repository, including working changes. Review tracked secrets before sending. Git must be available on both computers. The target must have the required build tools. The command palette exposes both operations and **Ash Cloud: Remote Devices and Jobs**.

Wait for the job to appear before disconnecting. On returning, choose **View log** in Recent jobs. Check this list before resubmitting an unconfirmed start. A lost connection never redirects execution to the local machine. The target keeps up to eight jobs in memory, for an hour after completion, with up to 8 MiB or 8192 chunks per job. The default execution limit is one hour. Stopping Ash on the target loses the jobs and logs. Its saved authorization is restored when it starts again.

**Revoke access** on the target stops the runner and deletes the grant locally. **Disconnect execution device** also removes the device identity from Cloud. The host can revoke either device. An offline runner enforces a host-side revocation on reconnect. A device registered again under a previous name has a new ID and requires new consent.

## Building and testing

When the adjacent `../ash-cloud` checkout includes the desktop transport, the package build compiles its locked Rust binary for the Ash target. To supply a prebuilt executable to the build, set `ASH_CLOUD_DEVICE_BIN` to its absolute path. The helper is packaged as `bin/ash-cloud-device` with the platform suffix, covered by the package manifest and signing pass. A standalone checkout without either input can build Ash without the helper. Packaged applications only load their own component. No runtime environment variable or separate Cloud installation is needed on either endpoint.

The main process owns the credential and launches the helper over private pipes. It only accepts device actions from the sessions window. The renderer can neither obtain the execution token nor supply a local checkout path. For agent-initiated tests, the local App Server authorizes the checkout and creates a private single-use request in the system temporary directory. The initiating window forwards only its random name to the main process, which consumes the request, checks the live device directory, and submits the job by ID and OS. The helper uses the same WSS device protocol and Ash execution engine as the Cloud CLI.

Run `python -m unittest build.lib.test_cloud_device` to verify the two desktop layouts. With Ash dependencies installed, run `node scripts/check-desktop.mjs target/debug/ash-cloud` from the Cloud checkout to simulate both endpoints. An optional second argument selects an assigned private IPv4 address. The simulation uses a temporary server and substitutes native dialogs and the OS key store. Both endpoints report the real host operating system. The simulation supplies a model request to the production app tool host. The App Server tests exercise the other side of the same contract with a scripted model and a test window. Run `python scripts/cargo.py test --profile ci-test -p ash-app-server-runtime --lib app_tools_tests` and `cargo test --profile ci-test -p ash-app-tools --lib` from the Ash checkout.

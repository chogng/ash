# Symphony board

This Sessions page monitors the built-in Rust scheduler in
[`crates/symphony`](../../../../../crates/symphony/README.md). The Activity Bar
entry opens the board and task details in the stable `ash-symphony:/monitor` editor.

For a first project, enter a project name and choose **Lead or team**. A single
Bot can work with selected **Members**. Choosing **Software development team** or
another active team hides the member picker. Switching back to a Bot before creation
restores those picks. **Pin to sidebar** starts checked. Press Enter in the name
field to create the project.

For an existing project, choose **Edit → Issue team**.
Selecting a team keeps the project's Bot roster intact. Returning to **Project Bots**
uses that roster, or **Default agent** when the project has no Bots. The choice
applies when an issue first runs. A retry keeps the original team and conversation.

**New issue** offers Project maintenance, Feature development and imported Markdown
workflows. Development starts in read-only Plan mode. Human review offers **Revise plan**
or **Approve plan and start**. The second action starts implementation in the same
conversation. **Complete** accepts the implementation separately.

**Settings → Development → Symphony** sets the initial selection for **New issue**.
The application preference `sessions.symphony.defaultWorkflow` defaults to `maintenance`
and also accepts `development`. The selection can be changed for each issue. Existing
tasks and direct GitHub pulls keep their own workflow.

**Workflows → Symphony settings** opens the same page from the board. Project rows
use the board's scheduler and dialogs to import Markdown files and configure dispatch
or GitHub sync. Local and SSH files can be opened in the editor from their rows.

**Workflows** lists repository settings and file-backed workflows. **Add workflow file**
imports a file into this project and uses the file's parent as its working directory.
A GitHub workflow also accepts local tasks. The project can use multiple files in the
same directory. Change instructions and file-backed schedules in the Markdown file.
After the first direct GitHub pull, choose that source in **Workflows** to adjust idle
sync, labels, concurrency and automatic dispatch independently.

For a built-in task, Ash fills the project folder when the
window has one local root and otherwise asks for an execution folder. The first
local issue saves the workflow to the profile without writing a `WORKFLOW.md` file.
Pull issues refreshes the selected GitHub repository. Pulled issues stay in
To do until dispatched, with an automatic mode available through `tracker.auto_dispatch`.
The sidebar lists issues by source and reveals the selected issue on the board.
Select a card to see the source, instructions,
execution history, and linked GitHub pull requests. Pull-request associations
and checks come from the same Sessions service used by Code conversations.
Selecting a pull request opens the shared GitHub review editor.

Successful local execution moves the card to review. Complete records acceptance.
For tracked work, Symphony follows the issue's state. A merged PR updates the
PR status on the card. If the tracker also closes the issue, the next tracker
poll moves the card to Done.

`platform/symphony` adapts the existing renderer protocol client. `SymphonyService`
keeps window-local selection and a disposable observable cache; it owns no
execution state. Subscription is installed before reads. Visible consumers share
one refresh loop. Late message reads cannot replace a newer selection. Switching
pages releases view watches; backend scheduling continues independently.

Keyboard navigation, accessibility help/view and verbosity use the Sessions
accessibility contracts. Chinese strings use the startup localization catalog.
Playwright scenarios exercise the actual shared App Server and Core on Electron
and Web with only provider HTTP responses controlled by a local test fixture.

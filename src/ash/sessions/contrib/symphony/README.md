# Symphony board

This Sessions page monitors the built-in Rust scheduler in
[`crates/symphony`](../../../../../crates/symphony/README.md). The Activity Bar
entry opens the board and task details in the stable `ash-symphony:/monitor` editor.

For a first project, enter a name. **Lead or team** follows Symphony settings until
a team, lead or members are selected for this project. A single
Bot can work with selected **Members**. Choosing **Software development team** or
another active team hides the member picker. Switching back to a Bot before creation
restores those picks. **Pin to sidebar** starts checked. Press Enter in the name
field to create the project.

For an existing project, choose **Edit → Issue team**.
Selecting a team keeps the project's Bot roster intact. Returning to **Project Bots**
uses that roster. Projects without Bots can choose **Use Symphony settings**. The choice
applies when an issue first runs. A retry keeps the original team and conversation.

**New issue** offers Project maintenance, Feature development and imported Markdown
workflows. Development starts in read-only Plan mode. Human review offers **Revise plan**
or **Approve plan and start**. The second action starts implementation in the same
conversation. **Complete** accepts the implementation separately.

**Settings → Development → Symphony** works before the first project is created.
**Issue sync** sets the polling interval and required labels for connected sources.
**Task dispatch** controls automatic scheduling of synced issues, the default team
and the shared task limit. **Review and merge** sets the independent review,
testing and confirmation instructions in the built-in workflows. Creating an
issue locally still offers both **Add to backlog** and **Create and dispatch**.

**Workflows → Symphony settings** opens the same page from the board. Project rows
use the board's scheduler and dialogs to import Markdown files and configure dispatch
or issue sync. Local and SSH files can be opened in the editor from their rows.

**Workflows** lists repository settings and file-backed workflows. **Add workflow file**
imports a file into this project and uses the file's parent as its working directory.
A GitHub workflow also accepts local tasks. The project can use multiple files in the
same directory. Change instructions and file-backed schedules in the Markdown file.
To override the schedule for one source, open it in **Workflows** and select
**Customize for this source**. Select **Use Symphony settings** to follow the
profile defaults again.

For a built-in task, Ash fills the project folder when the
window has one local root and otherwise asks for an execution folder. The first
local issue saves the workflow to the profile without writing a `WORKFLOW.md` file.
Pull issues refreshes the selected GitHub repository. When automatic dispatch is off,
synced issues stay in To do until dispatched.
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

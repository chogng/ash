# Symphony board

This Sessions page monitors the built-in Rust scheduler in
[`crates/symphony`](../../../../../crates/symphony/README.md). The Activity Bar
entry opens the project list in the stable `ash-symphony:/monitor` editor.
Restoring a window can reopen the last selected board. Select a project in
the list or sidebar to open its Issue board. The list shares the Projects layout, search and
sorting controls. Symphony keeps its own project catalog, pins and sort order.
Select **Projects** in the title bar to return to the list.

Choose **New project** and enter a name. **Lead or team** follows Symphony settings until
a team, lead or members are selected for this project. A single
Bot can work with selected **Members**. Choosing **Software development team** or
another active team hides the member picker. Switching back to a Bot before creation
restores those picks. **Pin to sidebar** starts checked for the first project.
Press Enter in the name field to open the new project. **New issue** and
**Pull issues** are available inside a project.

**New issue** defaults to the project's GitHub repository when there is one.
For multiple repositories, choose an **Issue destination**. Both **Add to backlog**
and **Create and dispatch** publish to GitHub immediately. **Local only** keeps
the issue in this project and is automatic when no GitHub repository is linked.
Linking a repository later leaves existing local issues private.

Choose **More issue actions → Publish to GitHub** or right-click a local issue.
For a batch, choose **Publish issues** on the board and select the local issues
to publish. Confirm the destination repository before posting. Only titles and
descriptions are sent. Each successful issue keeps its card and conversation.
A rejected issue stays selected for retry. Issues known only by a shared folder
have no recorded project owner and cannot be published from the board.

For a linked GitHub issue, right-click the card or choose **More issue actions**.
The current GitHub account determines whether the menu offers editing the title
and description, changing labels or assignees, closing or reopening. A read-only
account can still open the issue on GitHub and control the local task.
**Save to GitHub** sends only the changed fields, even with automatic sync off.
Closing an issue stops its task. Reopening follows the source's dispatch settings.
**Stop execution** only stops the task. It leaves the GitHub issue open.

Deleting a project removes local issues, stops its tasks and sync, and clears
the local board. GitHub issues remain in their repository and can be pulled
again. Archive the project to keep its board for later.

For an existing project, choose **Edit → Issue team**.
Selecting a team keeps the project's Bot roster intact. Returning to **Project Bots**
uses that roster. Projects without Bots can choose **Use Symphony settings**. The choice
applies when an issue first runs. A retry keeps the original team and conversation.

**New issue** offers two modes of the same [built-in workflow](../../../../../crates/symphony/WORKFLOW.md),
**Project maintenance** and **Feature development**. Development starts in read-only Plan mode. Human review offers **Revise plan**
or **Approve plan and start**. The second action starts implementation in the same
conversation. **Complete** accepts the implementation separately.

Use **Display options** at the top right to switch between board and list, group
and sort issues, or choose the properties to show. These choices apply to the
current project in the active profile. **Reset** restores the project's default.
**Set default for everyone** shares the current view with clients of the same
App Server project. Other clients keep their personal overrides until they reset.

Properties appear when the source supplies a value. GitHub issues use the
milestone's due date and priority labels such as `P0` through `P4`. The sub-issue
filter uses the parent relationship. Display settings do not affect scheduling.

**Settings → Symphony** works before the first project is created.
**Issue sync** sets the polling interval and controls automatic label discovery.
**Task dispatch** controls automatic scheduling of synced issues, the default team
and the shared task limit. **Create a worktree for each issue** is on by default.
Turn it off to run new built-in tasks directly in the project folder. Existing
tasks keep their working directories. **Review and merge** sets the independent review,
testing and confirmation instructions in the built-in workflow. Creating an
issue locally still offers both **Add to backlog** and **Create and dispatch**.

**Settings → Symphony** lists projects with connected GitHub repositories.
Choose **Configure → Customize for this source** to override the schedule for
a repository. **Use Symphony settings** restores the shared schedule without
changing the repository's label filter.

For a built-in task, Ash fills the project folder when the
window has one local root and otherwise asks for an execution folder. The first
local issue saves the workflow to the profile without writing a `WORKFLOW.md` file.
**Pull issues** lists all labels in the selected GitHub repository before the
first sync. If automatic fetching is off, choose **Fetch labels**. Select one or more
labels to pull issues carrying all of them, or choose **All open issues**.
Subsequent pulls start with the saved selection for that source. When automatic
dispatch is off, synced issues stay in To do until dispatched.
The sidebar lists pinned projects first. Selecting a project opens its board.
Select a card to see the source, instructions,
execution history, and linked GitHub pull requests. Pull-request associations
and checks come from the same Sessions service used by Code conversations.
Selecting a pull request opens the shared GitHub review editor.

The agent can continue an active plan step in the same session for up to three
turns. Unfinished work without an active step or at the limit moves to Needs attention.
Successful local execution moves the card to review. Complete records acceptance.

With automatic sync and assignment enabled, Symphony watches linked PRs during
review. A failed check, unresolved review thread or requested change can trigger
a revision in the original session. In **Review and merge**, **Maximum rework rounds**
limits automatic revisions per issue to 0–10 rounds (default 3). Set it to 0
to disable automatic rework.
Existing PR automations take precedence. Review polling does not merge a PR.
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

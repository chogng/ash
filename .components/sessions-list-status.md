# Sessions list status indicators

- **Location** [Sessions list renderers](../src/ash/workbench/contrib/sessions/browser/views/sessionsListRenderers.ts)
- **Type** Sidebar status mapping and presentation
- **Layer** Workbench, shared by Chat and Code in the Agent Window

## Purpose

The sidebar shows which conversations need a response, have failed, contain an unread reply or are still running. Collapsing a branch, project or section keeps the most urgent activity visible.

## Scope

The examples show the shared sidebar in Chromium with sample conversations. Providers supply session and thread data. The [Sessions list specification](../src/ash/sessions/SESSIONS_LIST.md) defines placement, grouping and read state. Notification preferences do not change the indicators.

### Conversation rows

A dot sits to the left of each conversation title. A child conversation indents its dot and title together. The parent keeps its dot in the same position when it collapses and starts summarizing its branch.

| Chat · Light                                                                                                                          | Code · Dark                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| <img src="assets/sessions-list-chat.png" width="280" alt="Chat groups sample conversations by status, with a dot before each title."> | <img src="assets/sessions-list-code.png" width="280" alt="Code shows the same leading dots in the dark theme."> |

| Status       | Meaning                                               | Indicator                                     |
| ------------ | ----------------------------------------------------- | --------------------------------------------- |
| `needsInput` | Waiting for input or approval                         | Warning dot                                   |
| `failed`     | Execution or pull request checks failed               | Error dot                                     |
| `working`    | Queued or running                                     | Gray dot that pulses unless motion is reduced |
| `ready`      | An unread completed reply or a pending review in Code | Accent dot                                    |
| `idle`       | Read, stopped or inactive                             | Hollow dot                                    |

An unread reply can have the management state `completed` or `readyForReview`. Reading the reply clears its unread marker. An open, non-draft pull request can keep a Code conversation in Ready after the reply is read. Draft rows have no status dot.

### Pinned projects

| Expanded                                                                                                                                                                   | Collapsed                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="assets/sessions-list-expanded.png" width="280" alt="The Release project shows an idle parent and two indented children. Approve dependencies has a yellow dot."> | <img src="assets/sessions-list-collapsed.png" width="280" alt="The collapsed Release project shows one yellow dot at the right edge."> |

The chevron next to **Prepare release notes** toggles its two children. Selecting the title opens the conversation and leaves the branch as it was. With focus on the title, press `Tab` to reach the chevron and `Enter` to toggle the branch. Only the title text scrolls on hover, so the chevron stays in reach.

The Release project shows a warning dot because **Approve dependencies** needs input. That request outranks **Fix the build**, the unread replies and the running task. A project with only idle conversations shows no dot. Sections and custom groups follow the same [collapsed status priority](../src/ash/sessions/SESSIONS_LIST.md#collapsed-status-priority).

### Hover and keyboard focus

| Conversation                                                                                                                                                          | Collapsed project                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="assets/sessions-list-conversation-hover.png" width="280" alt="More appears on the right of Approve dependencies while its yellow dot remains on the left."> | <img src="assets/sessions-list-project-hover.png" width="280" alt="The project icon changes to a chevron and the toolbar covers the yellow summary dot."> |

Conversation actions appear on the right, leaving the leading dot visible. On projects and sections the toolbar covers the trailing summary without shifting the title. The accessible status remains on the button. On touch devices the summary and actions appear side by side.

## Architecture

```text
Chat catalog and Code sessions
              │
              ▼
   SessionsList places rows
              │
        Tree expansion
        ├── expanded → own status for conversations, no heading summary
        └── collapsed → highest priority in the placed subtree
              │
              ▼
   SessionListRowLayout
        ├── leading  → conversation status, including branch summaries
        ├── content  → title
        └── trailing → heading summary, detail icons and actions
```

### Key classes and files

- [SessionsList](../src/ash/workbench/contrib/sessions/browser/views/sessionsList.ts) supplies observable status readers for placed conversations, nested branches and headings. [NativeChatCatalogSource](../src/ash/workbench/contrib/sessions/browser/chat/chatListModel.ts) supplies native Chat catalog entries and fork relationships.
- [Status helpers](../src/ash/workbench/contrib/sessions/browser/views/sessionsListHelpers.ts) map activity and read state to a row status and rank candidates for a collapsed subtree.
- [SessionsListTree](../src/ash/workbench/contrib/sessions/browser/views/sessionsListTree.ts) owns live expansion state. [Row templates](../src/ash/workbench/contrib/sessions/browser/views/sessionsListRenderers.ts) observe it and release aggregate subscriptions on expansion. A child that stays collapsed still summarizes its subtree.
- [SessionStatusIcon](../src/ash/workbench/contrib/sessions/browser/sessionStatusIcon.ts) sets the state consumed by the [dot styles](../src/ash/workbench/contrib/sessions/browser/media/sessionStatusIcon.css). The [list styles](../src/ash/workbench/contrib/sessions/browser/media/sessionsList.css) position the dot and toolbar.

## Development guidelines

Keep placement in the row template. A status change should update the existing icon and accessible label without rebuilding the tree. Clear stale status, detail icons and subscriptions when recycling a template.

- [List tests](../src/ash/sessions/test/browser/sessions-list.test.ts) cover priority, unread replies and hidden descendants.
- [Rendering tests](../src/ash/sessions/contrib/sessions/test/browser/sessionsListRendering.test.ts) cover nested indentation, project expansion and selection.
- [Toolbar tests](../src/ash/sessions/contrib/sessions/test/browser/sessionsListToolbar.test.ts) cover hover, keyboard focus, touch and high-contrast themes.

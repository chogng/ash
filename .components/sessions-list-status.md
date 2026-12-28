# Sessions List Status Indicators Overview

- **Location** `src/ash/workbench/contrib/sessions/browser/views/sessionsListHelpers.ts`
- **Type** Sidebar status mapping and rendering
- **Layer** Workbench, shared by Chat and Code in the Agent Window

## Purpose

The sidebar shows which conversations need a response, which failed and which are still running. **An ordinary reply ends in `readyForReview`.** Both modes announce that state and leave the status slot empty because the reply may contain no code changes.

## Scope

This overview covers native conversation rows, branches and pinned project headings. Providers own the underlying session and thread data. List placement and saved preferences follow [the Sessions list specification](../src/ash/sessions/SESSIONS_LIST.md). Notifications and review commands have separate lifecycles.

### Conversation rows

These Chromium captures use the real sidebar with sample conversations named after their states. The names on the left stand in for conversation titles. The indicators appear on the right.

| Chat · Light                                                                                                                  | Code · Dark                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| ![Chat shows a circled question mark, a circled cross, a four-square spinner and a checkmark.](assets/sessions-list-chat.png) | ![Code shows the same indicators and leaves Ready for review, Idle and Stopped unmarked.](assets/sessions-list-code.png) |

| Management state | When it applies                                                              | Indicator in both modes                                              |
| ---------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `needsInput`     | A turn awaits approval, user input or a capability.                          | Circled question mark                                                |
| `failed`         | The latest turn failed.                                                      | Circled cross                                                        |
| `working`        | A turn was created, is running or is being cancelled.                        | Animated four-square grid, or static sync arrows with reduced motion |
| `readyForReview` | A turn finished successfully in an active thread.                            | None                                                                 |
| `completed`      | The backend reports completion, typically on archive without a stop request. | Checkmark if the row is visible                                      |
| `idle`           | No turn has started or no other state applies.                               | None                                                                 |
| `stopped`        | A turn was interrupted or a thread was archived as stopped.                  | None                                                                 |

Only the question mark and cross have circular outlines. The solid unread dot on Code discussion rows comes from the Discussions contribution. Artifact, pull request and source icons occupy a separate detail slot and can remain visible when the status slot is empty.

### Pinned projects

| Expanded                                                                                                                    | Collapsed                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| ![The Release project shows four conversations. Draft release notes has no status icon.](assets/sessions-list-expanded.png) | ![The collapsed Release heading shows the question mark from Approve dependencies.](assets/sessions-list-collapsed.png) |

An expanded project leaves each indicator beside its conversation. A collapsed project shows one indicator, in descending priority order of **needs input → failed → working**. Completed conversations and states without icons contribute nothing. In this example, “Approve dependencies” takes priority over “Fix the build” and “Run browser tests”.

## Architecture

### High-Level Design

```text
App Server → provider models → ISessionsManagementService
                                     │
                   ┌─────────────────┴─────────────────┐
             Chat catalog                          Code tree
       NativeChatCatalogSource                    SessionsList
          Thread first                         Session first
                   └─────────────────┬─────────────────┘
                           getSessionListStatus
                                     │
                 ┌───────────────────┴───────────────────┐
           Localized label                         Optional icon
     Accessible name and live region           SessionStatusIcon
```

### Key Classes & Interfaces

- **`ISessionsManagementService`** exposes the window’s provider catalog. Each mode filters it by session ownership and keeps its own tree. **`ISessionsListModelService`** manages presentation preferences such as pins and ordering.
- **`NativeChatCatalogSource`** reads the root thread’s management state, falling back to the session. Each fork reads its own thread. **`ChatWorkspaceListModel`** passes the status and label through `SessionsCatalogRow`. A collapsed Chat branch can show a descendant’s higher-priority status.
- **`SessionsList`** normally supplies the session’s aggregate state for a Code parent and the thread state for each child. A Needs Attention row can target the thread awaiting input. Two parents with similar histories can therefore show different indicators across modes.
- **`SessionListStatus`** carries either an icon with a label or a text-only `statusLabel`. Only Code adds idle and stopped labels to ordinary rows. Grouping by status reads the underlying management state independently.
- **`SessionItemTemplate`** updates the button’s accessible name and polite live region. **`SessionStatusIcon`** draws the icon or spinner and handles reduced motion. **`SessionListSection`** controls the project heading indicator.

### Key Files

| Repository path                                                             | Responsibility                                                       |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `crates/core/src/thread_controller.rs`                                      | Derives thread management state from turns and archive reasons.      |
| `crates/thread-store/src/store.rs`                                          | Combines thread records into session state.                          |
| `src/ash/workbench/services/sessions/common/session.ts`                     | Defines session and thread observables and mode ownership.           |
| `src/ash/workbench/contrib/sessions/browser/sessionsManagementService.ts`   | Collects provider models and publishes window catalog changes.       |
| `src/ash/workbench/contrib/sessions/browser/chat/chatListModel.ts`          | Translates native Chat conversations and forks into catalog entries. |
| `src/ash/workbench/contrib/sessions/browser/views/sessionsList.ts`          | Builds rows and computes project and branch summaries.               |
| `src/ash/workbench/contrib/sessions/browser/views/sessionsListHelpers.ts`   | Maps management states to labels, icons and priorities.              |
| `src/ash/workbench/contrib/sessions/browser/views/sessionsListRenderers.ts` | Binds rows, headings, detail icons and announcements.                |
| `src/ash/workbench/contrib/sessions/browser/sessionStatusIcon.ts`           | Owns indicator transitions and motion preferences.                   |
| `src/ash/workbench/contrib/sessions/browser/media/sessionsList.css`         | Positions indicators and reveals More on hover or keyboard focus.    |
| `src/ash/sessions/contrib/bot/browser/discussionSessions.ts`                | Supplies the unread dot for Code discussions.                        |

## Development Guidelines

Change shared visual rules in `getSessionListStatus`. Preserve the underlying management value when hiding an icon. A recycled row must clear stale indicators without losing its new label, selection or independent detail icon.

- `src/ash/sessions/test/browser/sessions-list.test.ts` covers the transition from working to ready for review, collapsed project indicators, accessible labels and artifact icons.
- `src/ash/sessions/contrib/sessions/test/browser/sessionsListRendering.test.ts` exercises branch controls, project expansion and row reuse in Chromium.
- For visual checks, use `test/fixtures/browser/multiHostSessionsFixture.ts` with matching sample states in both modes. Check the row at rest, with More visible and with reduced motion enabled.

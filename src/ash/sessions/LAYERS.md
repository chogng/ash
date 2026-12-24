# Sessions Layer Rules

> **Specification change gate:** Do not update this document for a bug fix that restores the existing import hierarchy. Update it only when the enforced layering contract intentionally changes.

This document describes the import layering rules for `src/ash/sessions/`, with dependency checks in [layer-boundaries.test.ts](../../../test/architecture/layer-boundaries.test.ts).

The sessions layer sits above `ash/workbench` in the Ash source code hierarchy. For the broader Ash layer rules (base → platform → editor → workbench → sessions), see `.github/instructions/source-code-organization.instructions.md`.

## Shared Sessions code

The browser and desktop editor windows load Chat from
[`workbenchChat.contribution.ts`](../workbench/contrib/sessions/browser/editorWindow/workbenchChat.contribution.ts).
Both editor entry points and their profile stay independent of `ash/sessions`.

Workbench Sessions owns the conversation model, composer, list, session views and grid content.
Workbench Chat owns transcript rendering and hosts the editor sidebar through
[`IChatViewSessionsListControl`](../workbench/contrib/chat/browser/widgetHosts/viewPane/chatViewSessionsList.ts).
The Agent Window supplies its layout, project dialogs, draft navigation and view factories.

## Layer Hierarchy

```
┌─────────────────────────────────────────────────────┐
│  Entry Points                                       │
│  sessions.common.main.ts / .desktop.main.ts /       │
│  .web.main.ts / .web.main.internal.ts               │
│  (can import everything below)                      │
└──────────────────────┬──────────────────────────────┘
                       │
       ┌───────────────┼───────────────┐
       │               │               │
       ▼               ▼               ▼
┌────────────┐  ┌────────────┐  ┌────────────────┐
│ contrib/*  │  │ contrib/   │  │                │
│ (chat,     │  │ providers/ │  │  services/*    │
│  sessions, │  │ (agentHost,│  │                │
│  changes,  │  │  copilot,  │  │                │
│  ...)      │  │  remote)   │  │                │
└─────┬──────┘  └─────┬──────┘  └───────┬────────┘
      │               │                │
      │               │                │
      ▼               ▼                ▼
┌─────────────────────────────────────────────────────┐
│  sessions/~  (core: browser/, common/, electron-browser/) │
└─────────────────────────────────────────────────────┘
```

## Rules by Target

### `sessions/~` — Sessions Core

**Path:** `src/ash/sessions/{browser,common,electron-browser}/**`

The foundational layer. It may import from the sessions **services** layer, but not from any `contrib/` code above it.

**Can import from:**

- `ash/base/~`, `ash/base/parts/*/~`
- `ash/platform/*/~`
- `ash/editor/~`, `ash/editor/contrib/*/~`
- `ash/workbench/~`, `ash/workbench/browser/**`, `ash/workbench/services/*/~`
- `ash/sessions/~` (self), `ash/sessions/services/*/~`

> **Note:** The desktop bootstrap entry `src/ash/sessions/electron-browser/sessions.ts` initializes localization before loading `ash/sessions/sessions.desktop.main.js` and the renderer. It uses base/platform/core Sessions modules and the shared `ash/nls.js` catalog, and logs startup failures to the renderer console. It receives validated product metadata from the build; it must not import `ash/code/` or contributions directly.

**Cannot import from:**

- ❌ `ash/sessions/contrib/*` — no contrib dependencies
- ❌ `ash/sessions/contrib/providers/*` — no provider dependencies

---

### `sessions/services/*/~` — Sessions Services

**Path:** `src/ash/sessions/services/*/{browser,common}/**`

Service layer sits alongside core. Provides shared service interfaces and implementations.

**Can import from:**

- Everything `sessions/~` can import (**except** `ash/workbench/browser/**`, which is not granted to services), plus:
- `ash/sessions/services/*/~` (sibling services)
- Public Workbench Sessions contracts and draft persistence. Host registration may import their implementations.
- The window Sessions service uses the Workbench navigation and closed-item history helpers. It owns destination resolution and opening.

**Cannot import from:**

- ❌ `ash/sessions/contrib/*` — no contrib dependencies
- ❌ `ash/sessions/contrib/providers/*` — no provider dependencies

---

### `sessions/contrib/*/~` — Contributions (non-provider)

**Path:** `src/ash/sessions/contrib/*/{browser,common,electron-browser}/**` (excluding `contrib/providers/`)

Feature contributions like `chat`, `sessions`, `changes`, `terminal`, etc.

**Can import from:**

- Everything `sessions/services/*/~` can import, plus:
- `ash/sessions/contrib/*/~` (sibling contributions)

**Cannot import from:**

- ❌ `ash/sessions/contrib/providers/*/~` — **providers are isolated from non-provider contribs**

---

### `sessions/contrib/providers/*/~` — Session Providers

**Path:** `src/ash/sessions/contrib/providers/*/{browser,common}/**`

Provider implementations (`agentHost`, `copilotChatSessions`, `remoteAgentHost`). These are the compute backends that register with `ISessionsProvidersService`.

**Can import from:**

- Everything `sessions/contrib/*/~` can import, plus:
- `ash/sessions/contrib/providers/*/~` (sibling providers)

This is the **most permissive** contrib layer — providers can reach into non-provider contribs and sibling providers, but not vice versa.

---

### Entry Points

| File                            | Layer              | Notes                                                |
| ------------------------------- | ------------------ | ---------------------------------------------------- |
| `sessions.common.main.ts`       | `browser`          | Shared contributions for all platforms               |
| `sessions.desktop.main.ts`      | `electron-browser` | Desktop-specific, imports `sessions.common.main.js`  |
| `sessions.web.main.ts`          | `browser`          | Web-specific, imports `sessions.common.main.js`      |
| `sessions.web.main.internal.ts` | `browser`          | Internal web variant, imports `sessions.web.main.js` |

Entry points can import from all sessions layers: `sessions/~`, `services/*/~`, `contrib/*/~`, and `contrib/providers/*/~`.

---

## Key Constraint

The Chat contribution owns the native welcome layout and model preferences
for Chat and Collaboration. The Workbench Sessions contribution owns welcome
phrase resolution and draft persistence. Workbench Chat owns transcript rendering
and input operations. The Sessions Part hosts the separate
presentations through pane factories supplied by window composition.

```
contrib/*  ──✕──▶  contrib/providers/*
```

Only provider contributions and entry points may import implementations under `ash/workbench/contrib/sessions/providers/`. Shared provider scope contracts live in `ash/workbench/contrib/sessions/browser/sessionProviderScope.ts`.

Non-provider contributions **must not** import from provider code. If a provider exposes a symbol needed by non-provider code, that symbol should be extracted to a shared location (`ash/sessions/services/`, `ash/sessions/common/`, or a shared contrib module).

Providers **can** import from non-provider contributions and from sibling providers.

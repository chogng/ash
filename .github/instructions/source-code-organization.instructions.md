---
description: Ash TypeScript layers, runtime API boundaries, contributions, and entrypoints.
applyTo: src/ash/**
---

# Source Code Organization

## Layers

The `src/ash/` core is partitioned into ordered layers — each may only import from layers below it:

1. **`base`** — General utilities and UI building blocks (no service dependencies)
2. **`platform`** — Service injection support and base services shared across layers
3. **`editor`** — Stanza Editor core (no `node` or `electron-*` dependencies)
4. **`workbench`** — Full Ash workbench, panels, views, and framework
5. **`code`** — Desktop app entry point (Electron main, shared process, CLI)
6. **`server`** — Server app entry point for remote development
7. **`sessions`** — Agent Sessions window (may import from `workbench` and below; `workbench` must never import from `sessions`)

## Target Environments

Within each layer, code is organized by runtime environment:

| Folder | APIs Available | May Use |
|--------|---------------|---------|
| `common` | Basic JavaScript only | — |
| `browser` | Web/DOM APIs | `common` |
| `electron-browser` | Browser + limited Electron IPC | `common`, `browser` |
| `electron-utility` | Electron utility process | `common`|
| `electron-main` | Electron main process | `common`, `electron-utility` |

## Workbench Organization

- `ash/workbench/{common|browser|electron-browser}` — minimal workbench core
- `ash/workbench/api` — `ash.d.ts` API provider
- `ash/workbench/services` — core services (not contrib-specific)
- `ash/workbench/contrib` — feature contributions

### Contribution Rules

- No dependency from outside `contrib/` into `contrib/`
- Each contribution has a single `.contribution.ts` entry point
- Contributions expose internal API from a single common file
- Cross-contribution dependencies use that common API — never reach into internals

## Entry Points

Only code referenced from entry point files is loaded:

- `workbench.common.main.ts` — shared dependencies
- `workbench.desktop.main.ts` — desktop-only
- `workbench.web.main.ts` — web-only

## Dependency Injection

Services are consumed via constructor injection with decorator identifiers:

```typescript
class MyComponent {
  constructor(@IMyService private readonly myService: IMyService) { }
}
```

Decorated service parameters must use their canonical service interface. Do not invent local subset interfaces or `Pick<...>` aliases in production to simplify tests; keep partial stubs, adapters, and other test-only conveniences in test code.


Services are provided via `registerSingleton(IMyService, MyServiceImpl, InstantiationType.Delayed)`.
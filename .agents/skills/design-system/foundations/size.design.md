---
title: "Size"
kind: "foundation"
isDraft: true
order: 10
presentation: "foundations"
---

# Size

## Introduction

Keep actions recognizable by choosing icon dimensions for their context while preserving usable targets. This topic covers shared glyph sizes, not component, pane, or text sizing.

<a id="size-glyphs"></a>
## Choose a glyph size

Match the density of equivalent actions in the same host. Reuse the component's existing icon and target treatment first.

| Context | Choice |
| --- | --- |
| Standalone IDE action | Base glyph size |
| Agent Window action | [Size by visual role](../../agent-window-design/SKILL.md#icons-and-targets) |
| Dense text or compact context | Compact glyph size with a matching compact glyph when available |

Glyph size is not a hit target. A smaller icon must not shrink its component's interactive area.

Compact CSS dimensions alone do not select the optically tuned glyph. Use the registered `*Compact` variant when available, and update any selectors that depend on the original glyph class. If no compact variant exists, retain the regular glyph at the compact size. Follow [Lxicon size guidance](../../../../.github/instructions/design-tokens.instructions.md#lxicon-size--icon-font-size) for dependent selectors.

<a id="size-reference"></a>
## Size reference

The specimens resolve base and compact dimensions from [baseSizes.ts](../../../../src/ash/platform/theme/common/sizes/baseSizes.ts). Use [Lxicon definitions](../../../../src/ash/base/common/lxicons.ts) to check which compact variants exist.

<a id="size-guidance"></a>
## Build and review

- Equivalent actions use the same icon density.
- Compact contexts use a matching compact glyph when one exists.
- Labels remain readable beside the icon at zoom and narrow widths.
- Keyboard focus and the component's hit target remain intact.

Use [typography](typography.design.md) for text roles and [spacing](spacing.design.md) for intervals. Keep component dimensions with their owner rather than deriving them from glyph size. The [registered size values](../../../../src/ash/platform/theme/common/sizes/baseSizes.ts) remain authoritative.

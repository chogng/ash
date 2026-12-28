---
title: "Size"
kind: "foundation"
isDraft: true
order: 10
presentation: "foundations"
---

# Size

## Introduction

Choose a glyph size that makes the action recognizable in its window. Keep the control's hit target large enough to use even when the glyph is small.

<a id="size-glyphs"></a>
## Choose a glyph size

Match equivalent actions in the same host. Start with the component's existing presentation and choose the [size token for the control's role](../../../../.github/instructions/design-tokens.instructions.md#lxicon-size--icon-font-size).

A glyph ID and its rendered size are separate choices. Check the [font used by the window](../../ux-css-layout/SKILL.md#lxicon-size--icon-font-size) before switching to a compact variant.

<a id="size-reference"></a>
## Size reference

The [size registry](../../../../src/ash/platform/theme/common/sizes/baseSizes.ts) defines the shared defaults. The [Lxicon library](../../../../src/ash/base/common/lxiconsLibrary.ts) lists the registered glyphs.

<a id="size-guidance"></a>
## Build and review

- Equivalent actions use the same icon density.
- The glyph remains clear at its rendered size.
- Labels remain readable beside the icon at zoom and narrow widths.
- Keyboard focus and the component's hit target remain intact.

Use [typography](typography.design.md) for text roles and [spacing](spacing.design.md) for intervals. Keep component dimensions with their owner rather than deriving them from glyph size. The [registered size values](../../../../src/ash/platform/theme/common/sizes/baseSizes.ts) remain authoritative.

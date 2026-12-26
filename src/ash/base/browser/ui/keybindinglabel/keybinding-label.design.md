---
title: "Keybinding label"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/keybindinglabel/keybindinglabel.ts"
  api:
    - "KeybindingLabel.keybinding"
    - "KeybindingLabelOptions.presentation"
    - "KeybindingLabelOptions.useArrowSymbols"
---

# Keybinding label

## Overview

A [keybinding label](keybindinglabel.ts) shows the shortcut available for a command in the current keyboard context.

## Usage

Use plain text beside dense command lists and keycaps when learning the sequence is part of the task. Supply the resolved binding so the label follows the user's platform, layout and remaps. Remove stale hints when a command becomes unbound.

## Accessibility

Keep the command name understandable on its own. The label provides a spoken form for the complete sequence. Avoid reading each decorative keycap again or making it a separate focus target.

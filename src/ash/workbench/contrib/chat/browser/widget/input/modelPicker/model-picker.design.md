---
title: "Model picker"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/workbench/contrib/chat/browser/widget/input/modelPicker/modelPickerWidget.ts"
  relatedSources:
    - "src/ash/workbench/contrib/chat/browser/widget/input/modelPicker/modelPickerConfiguration.ts"
    - "src/ash/workbench/contrib/chat/browser/widget/input/modelPicker/modelPickerBadges.ts"
  api:
    - "ModelPickerWidget.setCompact"
    - "ModelPickerWidget.setEnabled"
    - "ModelPickerWidget.show"
    - "renderModelConfigurationButton"
    - "getModelBadge"
---

# Model picker

## Overview

The [model picker](modelPickerWidget.ts) makes the model for the next chat request visible and exposes the configuration that applies to it.

## Usage

Show effort or a preset only when meaningful for the current choice. Keep an inline summary with the model name. When [configuration](modelPickerConfiguration.ts) has its own button, treat it as a peer action with a separate target. Preserve the full meaning of the choice as the composer narrows.

Use the connected catalog's [retirement notice](modelPickerBadges.ts), including a date only when supplied. A notice explains availability and leaves the decision to switch with the user. Never infer retirement from the model name.

## Accessibility

Keep the current choice in the trigger's accessible name in compact mode. Give separate configuration controls distinct names and return focus to the control that opened the picker. Make retirement information available to search and assistive technology without obscuring the model name.

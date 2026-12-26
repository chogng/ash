---
title: "Dialog"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/dialog/dialog.ts"
  api:
    - "IDialogOptions.form"
    - "IDialogOptions.canClose"
    - "IDialogOptions.confirmClose"
    - "Dialog.formBusy"
    - "Dialog.requestClose"
---

# Dialog

## Overview

A [dialog](dialog.ts) gives a decision or a bounded task its own focus. Use the [management modal pattern](../../../../../../.agents/skills/design-system/patterns/modal.design.md) when the task involves browsing and managing a collection.

## Usage

Choose a clear primary action and an unambiguous way to leave. For a form, the primary action submits the form and leaves the dialog open. The feature owns validation, saving and the decision to finish. Preserve the draft on failure and prevent duplicate submissions while saving.

Route dismissal through the dialog so a close guard and any discard confirmation apply consistently. In a Workbench window, use the [dialog helpers](../../../../workbench/browser/parts/dialogs/dialog.ts) for window integration.

## Accessibility

Give the dialog a name that identifies the task. Choose initial focus according to the risk of the default action. Keep errors reachable inside the dialog and restore focus to a useful target when the task ends.

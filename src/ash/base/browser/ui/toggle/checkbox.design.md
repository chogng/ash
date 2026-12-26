---
title: "Checkbox"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/toggle/toggle.ts"
  api:
    - "ToggleOptions.label"
    - "ToggleOptions.content"
    - "Toggle.checked"
    - "Toggle.onDidChange"
---

# Checkbox

## Overview

A [checkbox](toggle.ts) records an independent choice. It works well for several choices that can coexist or a field submitted with the rest of a form.

## Usage

Phrase the label so the checked state reads as agreement with it. Use a [select box](../selectbox/select-box.design.md) for one choice among many. For a setting applied immediately, consider a [switch](switch.design.md).

## Accessibility

Keep the label and native input together so clicking the text, pressing Space and resetting a form all operate on the same field. Use the shared [toggle](toggle.design.md) for state changes and keep the checkmark decorative.

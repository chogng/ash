---
title: "Select box"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/selectbox/selectbox.ts"
  fixtures:
    - "forms/SelectBox/ash-light"
    - "shared/SelectAndList/ash-light"
  api:
    - "SelectBoxOptions.presentation"
    - "SelectBoxOptions.selectedValue"
    - "SelectBox.enabled"
    - "SelectBox.setOptions"
    - "SelectBox.value"
    - "SelectBox.onDidSelect"
---

# Select box

## Overview

A [select box](selectbox.ts) displays one value from a finite set. Use it when keeping all choices visible would crowd the surrounding form.

## Usage

Use `presentation: 'quiet'` in a toolbar where the selected value and chevron identify the control. Use `'field'` alongside form inputs.

Give each choice a stable value across localization and reordering. Replacing the options keeps a still-enabled choice or falls back to the first enabled option. If an empty choice matters, handle that explicitly. Only a changed user choice emits a selection event.

For independent choices that can accumulate, use a [multi-select dropdown](../../../../platform/actionWidget/browser/multi-select-dropdown.design.md).

## Accessibility

Name the field independently of its current value. Keep the active option distinct from the committed value so users can explore the list and dismiss it without making a change. Dividers are visual boundaries and add no keyboard stops.

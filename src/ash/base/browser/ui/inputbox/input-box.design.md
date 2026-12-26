---
title: "Input box"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/inputbox/inputbox.ts"
  fixtures:
    - "shared/TreeAndInput/ash-light"
  api:
    - "InputBoxOptions.presentation"
    - "searchBoxOptions"
    - "InputBox.showValidation"
    - "InputBox.onDidHeightChange"
---

# Input box

## Overview

An [input box](inputbox.ts) edits text. Its visual boundary tells users whether the field stands alone or filters content in the surrounding surface.

## Usage

Give persistent fields a visible boundary. Let an embedded filter share its host's surface. Use the search presets to distinguish a persistent search field from a filter or an expanded toolbar search.

The host owns the draft, validation policy and any actions it supplies. For a growing field, let the host react to measured height changes so the caret and adjacent controls stay visible.

## Accessibility

Provide a name that remains available after typing. Keep validation visible beside the field. In a fixed-height compound control, use accessible-only feedback when the same error is already shown elsewhere. Associate suggestions with the input while focus remains in the field.

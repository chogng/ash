---
title: "Input box"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/inputbox/inputbox.ts"
  fixtures:
    - "forms/InputBox/ash-light"
    - "forms/SearchBox/ash-light"
    - "forms/Textarea/ash-light"
    - "feedback/ControlStates/ash-light"
    - "shared/TreeAndInput/ash-light"
  api:
    - "InputBoxOptions.presentation"
    - "InputBox.enabled"
    - "InputBox.readOnly"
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

Pass the error text to `showValidation`. The field aligns the message with the text column, including when a leading icon or an action takes space. Long errors wrap within the field. An empty message clears the error and its accessible description.

## Accessibility

Provide a name that remains available after typing. Keep validation visible beside the field. In a fixed-height compound control, use accessible-only feedback when the same error is already shown elsewhere. Associate suggestions with the input while focus remains in the field.

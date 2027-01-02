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
    - "InputBoxOptions.tooltip"
    - "InputBoxOptions.actionViewItemProvider"
    - "InputBox.asActionViewItem"
    - "InputBox.setExpanded"
    - "InputBox.setActions"
    - "InputBox.setTabbable"
    - "InputBox.enabled"
    - "InputBox.readOnly"
    - "InputBox.showValidation"
    - "InputBox.onDidHeightChange"
---

# Input box

## Overview

An [input box](inputbox.ts) edits text. Its visual boundary tells users whether the field stands alone or filters content in the surrounding surface.

## Usage

Use `inline` for text that edits in place. It inherits the host's typography and keeps the surface transparent. The caret and selection indicate editing. High contrast and forced colors add a focus outline. Keep the label and input aligned by sharing the host's text inset.

For a compact field that must preserve line breaks, such as the Sheets formula bar, set `flexibleHeight: true` with `inline`. The textarea shows one row by default. Set `multiline.sizing` to `auto` when the host has space to grow.

Use `inline-action` when the field and its actions should highlight together on hover or while an action menu is open. Each action keeps its own target and tooltip. Set `tooltip` for the text area and `hoverAnchorPosition` to position all the tips in the group.

For a temporary rename, [InlineEditInputBox](../../../../workbench/browser/parts/views/inlineEditInputBox.ts) manages selection, submission, validation and cancellation. Use a persistent `InputBox` when the field must survive blur or toolbar updates.

Use `presentation: 'search'` for a field with a search icon. Use `presentation: 'filter'` when a menu or picker provides the surrounding surface.

Both presentations default to a native search input and use `ariaLabel` as the placeholder. Set `placeholder` for a different hint, `leadingIcon` for a custom icon or `type: 'text'` when a picker handles clearing the query.

For expandable toolbar search, return `input.asActionViewItem(action, options)` from the toolbar's view item provider. The action calls `input.focus()` to expand the field. The toolbar owns the trigger and the page retains the input across menu updates. Use `setExpanded` to restore visibility without moving focus.

Escape and Close search clear the query and return focus to the trigger. Leaving an empty field collapses it without changing the next focus target. A nonempty query stays visible.

The host owns the draft, validation policy and any actions it supplies. For a growing field, let the host react to measured height changes so the caret and adjacent controls stay visible.

Use `actionViewItemProvider` to render a custom action such as a dropdown on either side of a single-line input. Return `undefined` for actions that use the default button. The action bar owns and disposes each view.

For an arrow-only menu, leave the action icon unset and pass `compactIndicator: true` to `DropdownMenuActionViewItem`. The dropdown sizes its chevron independently of the input's action target.

Call `setActions` to update or clear the trailing actions while preserving the text selection and leading controls. A replacement provider applies to subsequent trailing actions. Disabling the field cancels open and pending menus.

When a toolbar controls tab navigation, call `setTabbable` to include or exclude the input and both action bars together. Each bar keeps its own active action.

Pass the error text to `showValidation`. The field aligns the message with the text column, including when a leading icon or an action takes space. Long errors wrap within the field. An empty message clears the error and its accessible description.

## Accessibility

Provide a name that remains available after typing. Keep validation visible beside the field. In a fixed-height compound control, use accessible-only feedback when the same error is already shown elsewhere. Associate suggestions with the input while focus remains in the field.

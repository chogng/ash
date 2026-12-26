---
title: "Action widget"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/platform/actionWidget/browser/actionWidget.ts"
  relatedSources:
    - "src/ash/platform/actionWidget/browser/actionList.ts"
  api:
    - "IActionWidgetService.show"
    - "IActionWidgetService.updateItems"
    - "IActionListOptions.focusFilterOnOpen"
    - "IActionListDelegate.onSelect"
---

# Action widget

## Overview

An [action widget](actionWidget.ts) presents a contextual list of actions with optional filtering, previews and supporting information.

## Usage

Use a [menu](../../../base/browser/ui/menu/menu.design.md) for a short command list. Choose the action widget when comparing or narrowing options is part of the task. The caller supplies the request, items and action behavior. The [action list](actionList.ts) owns their presentation.

Refresh results only while they belong to the current request. Keep preview work reversible and release it on cancellation so exploring an item never silently accepts it.

## Accessibility

Name the list for the choice being made. Start focus in the filter when typing is the natural first step. When an action opens another surface, respect the new focus destination as the widget closes.

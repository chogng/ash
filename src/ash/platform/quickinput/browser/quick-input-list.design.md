---
title: "Quick input list"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/platform/quickinput/browser/quickInputList.ts"
  api:
    - "QuickInputList.activeItem"
    - "QuickInputList.selectedItems"
    - "QuickInputList.onDidAccept"
    - "QuickInputList.onDidTriggerItemButton"
---

# Quick input list

## Overview

The [quick input list](quickInputList.ts) lets people find and act on results without leaving the keyboard.

## Usage

Providers supply meaningful labels, descriptions and actions. Let Quick Input choose the presentation for a picker or menu and handle group headers, details and row actions. Reuse [list view](../../../base/browser/ui/list/list-view.design.md) geometry across providers.

Keep the active result, the checked set and acceptance independent. Narrowing the results should preserve checked entries. Running an item button should affect that item without implicitly accepting the picker.

## Accessibility

Keep the active result associated with the search field. Announce the checked state once per option. Give item actions names that distinguish their target when several results offer the same command.

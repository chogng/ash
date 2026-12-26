---
title: "Inline actions, hovers and shortcuts"
kind: "pattern"
---

# Inline actions, hovers and shortcuts

Use inline actions when a row has a primary destination and a few commands that make sense in context. Keep the row easy to open and each command easy to target. Move less frequent commands into a [menu](../../../../src/ash/base/browser/ui/menu/menu.design.md) when they would crowd the label.

## Keep the target clear

A row and its trailing buttons provide two levels of feedback. Hovering the row reveals available actions. Moving onto a button keeps the row recognizable and emphasizes that button. Pressing deepens the feedback only on the target being pressed. When a button opens a menu, keep its origin visible until the menu closes.

Selection continues to identify the current destination. Keep keyboard focus visible on the actual target, including a button inside a selected row. Provide persistent actions or a reachable menu on touch screens. Disabled actions should look unavailable even when the surrounding row is active.

Keep the text origin, row height and hit areas stable across these states. Use solid fills and visible boundaries in high contrast. The [toolbar styling](../../../../src/ash/base/browser/ui/toolbar/toolbar.css) combines row and action backgrounds using [theme roles](../../../../src/ash/platform/theme/common/colors/componentColors.ts).

## Hints and shortcuts

- Omit a hover that only repeats a visible name. Keep useful extra context such as a path or preview.
- When text is truncated or covered, make the full text available by keyboard and pointer. Use an existing detail view or preview when it already serves that purpose. Otherwise offer a [hover](../../../../src/ash/base/browser/ui/hover/hover-widget.design.md) on overflow and retain the complete accessible name or description.
- For a text navigation item, show its [shortcut](../../../../src/ash/base/browser/ui/keybindinglabel/keybinding-label.design.md) on hover or keyboard focus. Give actions priority over keycaps when space is tight. Keep the shortcut available to assistive technology and update it when the binding changes or disappears.
- Give icon buttons accessible names and concise action hints. Include the current shortcut in the hint when useful. Keep essential instructions in [visible content](../foundations/content.design.md).

## Compose the row

Use the [toolbar](../../../../src/ash/base/browser/ui/toolbar/toolbar.design.md) inline action presentation. The [row owner](../../../../docs/ui-styling-ownership.md#rows-and-scrolling) places the toolbar and reserves space for it.

In a [catalog](../../../../src/ash/workbench/contrib/extensions/browser/customizationListWidget.ts), activating the row opens details while an install button acts directly on the item. If the action changes after installation, keep focus on an available control for that item. In [navigation](../../agent-window-design/SKILL.md#menus), opening a row's action menu leaves the current destination selected.

---
title: "Menu"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/menu/menu.ts"
  fixtures:
    - "shared/ButtonsAndMenu/ash-dark"
  api:
    - "IMenuOptions.ariaLabel"
    - "IMenuOptions.iconPlacement"
    - "IMenuOptions.submenuIconPlacement"
    - "IMenuOptions.getCheckedActionsRepresentation"
    - "IMenuOptions.getInlineActions"
    - "Menu.focus"
    - "Menu.updateActions"
---

# Menu

## Overview

A [menu](menu.ts) presents actions that apply to the current context. Use a [select box](../selectbox/select-box.design.md) when the user needs a field that continues to show its value after dismissal.

## Usage

Group related commands and put a submenu behind a label that predicts its contents. Keep the path back to the parent clear. Reserve inline actions for independent operations on a row, so invoking one cannot accidentally run the primary command.

Keep the checked choice, the highlighted item and the external trigger distinct. The [context view](../contextview/context-view.design.md) hosts the surface. The calling window decides how to signal the scope of the action at its origin.

## Agent Window menu rows

Chat and Code opt into `--ash-menu-trailing-layout: grouped` in the [window styles](../../../../sessions/browser/media/style.css). The [shared menu](menu.css) places each row's indicators against the same content edge. The standalone IDE keeps its default layout.

| Example                              | Trailing content, in reading order |
| ------------------------------------ | ---------------------------------- |
| Go to File                           | Shortcut                           |
| Show File List                       | Check, shortcut                    |
| Side by Side with a width constraint | Check, hint                        |
| Word Wrap                            | Check                              |
| File List Position                   | Current value, chevron             |
| More Settings                        | Chevron                            |

The label takes the remaining width. Leave 24px between the label and a check, hint or shortcut group, and 8px between members of that group. A checkable row keeps its 20px check slot when unchecked. Other commands reserve no space for it. A submenu ends with a 16px chevron. A final check or chevron extends 4px past the text edge to compensate for the space inside the glyph. A check followed by text keeps the full 8px gap.

Choose the field by what the user needs to read.

- Use `IAction.menuHint` for a short value or explanation in the trailing group. Examples include a folder's visibility and a number format sample. For a live value, expose a getter and emit `onDidChange` so the open menu can refresh in place.
- Use `IAction.menuDescription` for a second line under the label, such as a permission's consequences. The text wraps and the check stays level with the first line. Keep `labelDescription` for text that belongs to the command name.
- For a registered single-choice submenu, set `ISubmenuItem.isSelection` to show the checked child's localized label. Leave it unset for independent toggles such as More Settings.

Let the window provide icon placement. Popup submenus inherit `iconPlacement` by default. Set `submenuIconPlacement` to override it for all nested popups. The `none` option removes the action icon and its column while retaining checks, shortcuts and submenu arrows.

In Chat and Code, the **More** menu beside the conversation title shows a leading icon for each top-level command, including commands that open a submenu. The session list's row menu and all submenus of both entry points omit action icons. For example, **Copy** has an icon in the title bar menu, and the choices inside **Copy** start with their labels. Keep the icons on the shared actions so each entry point can choose its presentation.

A command with a tooltip, a shortcut or explanatory text can use the standard row. A search field, a switch, a color grid or a zoom toolbar can supply a custom view item for its own interaction. Keep adjacent commands on the standard renderer.

## Accessibility

Name the menu and any icon-only commands. Opening a menu can focus the menu itself before a row is highlighted. Preserve checked semantics even when the presentation omits a checkmark. Returning from a submenu should leave the parent command reachable.

The command keeps its accessible name when its hint changes. An explicit accessible description takes precedence, followed by the second line and then the hint.

# Sheet Tabs Overview

- **Location** `src/ash/sessions/contrib/sheets/browser/sheetTabs.ts`
- **Type** Worksheet navigation control
- **Layer** Sessions, using platform actions and base UI controls

## Purpose

The footer lets people add worksheets, switch between visible sheets and open commands for a specific sheet. The Add button and every visible worksheet tab use the same split button component.

## Scope

`SheetTabs` chooses which tabs and commands to show. It handles tab menus, inline rename and focus restoration. The editor coordinates workbook changes, undo and grid focus. The workbook owns worksheet data and validation.

## Architecture

### High-Level Design

```text
SheetEditorWidget
└── SheetTabs
    ├── WorkbenchToolBar
    │   └── DropdownWithPrimaryActionViewItem
    │       ├── Add sheet
    │       └── Add and import menu
    └── TabList
        └── TabActionViewItem per visible worksheet
            └── DropdownWithPrimaryActionViewItem
                ├── Tab button
                └── Worksheet menu trigger
```

Each mounted tab retains its split button and both triggers. Selecting another worksheet changes the checked state and enables the new tab's menu. Disabled menu triggers take no space and ignore vertical arrow keys. A read-only filter view disables all worksheet menus. Renaming updates the menu's accessible label and tooltip in place. Removing a tab disposes its control.

### Key Classes & Interfaces

- **`SheetTabs`** supplies the tab renderer and shares worksheet commands between the dropdown and right-click menu.
- **`TabListOptions.renderTab`** receives the tab button, the current action and a store tied to the tab view. Its callback updates the mounted control.
- **`DropdownWithPrimaryActionViewItem`** accepts an existing primary button or creates one. It manages the dropdown trigger, menu visibility and separate button surfaces.

### Key Files

- `src/ash/sessions/contrib/sheets/browser/sheetEditorWidget.ts` connects the footer to editor operations.
- `src/ash/sessions/contrib/sheets/browser/sheetTabs.ts` composes both controls and resolves the worksheet targeted by each menu.
- `src/ash/base/browser/ui/tablist/tabList.ts` reconciles tabs by ID and manages keyboard navigation.
- `src/ash/base/browser/ui/tablist/tabActionViewItem.ts` keeps the button and control mounted for the lifetime of the tab.
- `src/ash/platform/actions/browser/dropdownWithPrimaryActionViewItem.ts` implements the shared split button.
- `src/ash/sessions/contrib/sheets/browser/media/sheetEditorWidget.css` hides disabled menu triggers and preserves tab width during rename.
- `src/ash/base/browser/ui/dropdown/dropdown.css` paints the separate primary and dropdown surfaces.

## Development Guidelines

Keep left and right arrows available for tab navigation. Up and down open the menu only on the active tab when its trigger is enabled. Escape returns focus to the initiating control. Right-clicking an inactive tab targets that sheet without activating it.

Check button identity and disposal in `src/ash/base/test/browser/tablist.test.ts`. Verify menu targeting, rename, focus and selection backgrounds in `test/integration/browser/sessionsArtifacts.integration.spec.ts`.

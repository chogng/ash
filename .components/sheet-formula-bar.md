# Sheet Formula Bar Overview

- **Location** `src/ash/sessions/contrib/sheets/browser`
- **Type** Editor control
- **Layer** Sessions

## Purpose

The Sheets header lets people jump to a cell or named range and edit the active cell without losing the worksheet selection.

## Scope

The bar owns the address field, named ranges menu, function picker and formula field. The grid owns cell selection and rendering. The workbook owns calculation. Toolbar commands can focus either field without rebuilding it.

## Architecture

### High-Level Design

```text
SheetEditorWidget
└── SheetFormulaBar
    ├── SheetNamedRanges → InputBox with a dropdown action
    ├── SheetFunctionPicker → function suggestions
    └── InputBox → SheetFormulaEditor ↔ SheetGrid
```

### Key Classes & Interfaces

- `FormulaBarHost` extends `RangeHost` with cancellation of the current cell edit.
- `SheetNamedRanges` resolves addresses and restores the selection label on blur.
- `SheetFormulaEditor` uses the native input for caret movement, composition and reference highlighting.

### Key Files

- `src/ash/sessions/contrib/sheets/browser/sheetFormulaBar.ts` composes the fields and the function picker.
- `src/ash/sessions/contrib/sheets/browser/sheetNamedRanges.ts` attaches the dropdown to the address field.
- `src/ash/sessions/contrib/sheets/browser/sheetFormulaEditor.ts` synchronizes the formula with grid references.
- `src/ash/base/browser/ui/inputbox/inputbox.ts` provides the shared input, selection and action slots.
- `src/ash/base/browser/ui/inputbox/inputbox.css` defines the shared inline appearance and high-contrast focus state.

## Development Guidelines

Use the `inline` presentation of `InputBox` for both persistent fields. Keep sizing and formula highlighting in Sheets and leave field appearance to the shared control.

Use `InlineEditInputBox` from `src/ash/workbench/browser/parts/views/inlineEditInputBox.ts` for temporary edits such as renaming a worksheet. It selects the text on creation and disposes the field when the edit ends.

Check focus, dropdown navigation and formula references in `test/integration/browser/sessionsArtifacts.integration.spec.ts`.

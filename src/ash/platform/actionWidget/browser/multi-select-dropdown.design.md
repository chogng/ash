---
title: "Multi-select dropdown"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/platform/actionWidget/browser/multiSelectDropdown.ts"
  fixtures:
    - "editor/multiSelectDropdown/Weekdays/ash-light"
    - "editor/multiSelectDropdown/Searchable/ash-dark"
  api:
    - "IMultiSelectDropdownOptions.sections"
    - "IMultiSelectDropdownOptions.selectedIds"
    - "IMultiSelectDropdownOptions.searchable"
    - "MultiSelectDropdown.onDidChangeSelection"
---

# Multi-select dropdown

## Overview

A [multi-select dropdown](multiSelectDropdown.ts) lets users adjust several independent choices while staying in context.

## Usage

Open with the current selection. Give items unique identities across sections and persist each change as a complete selection. The snapshot follows section order and includes checked items hidden by a filter. Dismissal keeps changes.

If accepting or canceling the entire edit matters, keep a separate draft in the enclosing form. Use a [select box](../../../base/browser/ui/selectbox/select-box.design.md) for one value.

## Accessibility

Name the popup and its trigger for the collection being changed. Use section labels that clarify similar choices. Keep the checked state available independently of which result has keyboard focus.

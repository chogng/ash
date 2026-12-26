---
title: "Table"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/table/tableWidget.ts"
  api:
    - "ITableOptions.identityProvider"
    - "ITableOptions.accessibilityProvider"
    - "Table.resizeColumn"
    - "Table.setFocus"
    - "Table.setSelection"
---

# Table

## Overview

A [table](tableWidget.ts) aligns comparable information across rows. Choose a [list](../list/list-view.design.md) when a name and a short description carry the whole meaning.

## Usage

Give related columns a consistent order and share their widths across headers and cells. The table owns that alignment. Its body uses managed scrolling by default. Pass the available height to table layout so the header stays fixed while the body virtualizes rows. The feature supplies the data, item identities and cell content. Stable row identities let focus and selection follow an item through updates.

## Accessibility

Name the grid and give columns meaningful headers. Keep keyboard focus distinct from selection. Interactive cell content needs its own accessible name and a way to return to row navigation.

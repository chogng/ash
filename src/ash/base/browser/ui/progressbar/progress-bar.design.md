---
title: "Progress bar"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/progressbar/progressbar.ts"
  api:
    - "ProgressBar.element"
    - "ProgressBar.value"
---

# Progress bar

## Overview

A [progress bar](progressbar.ts) keeps a longer operation visible in the part of the interface it affects.

## Usage

Use a measured fraction when total work is known. Leave the value indeterminate while the total is unknown. A value of zero means a known task has just started. For a short wait in a compact slot, consider a [pixel spinner](../pixelSpinner/pixel-spinner.design.md).

## Accessibility

Give the native progress element a name that identifies the operation. Report completion or failure where the user will look for the result, even after the bar disappears.

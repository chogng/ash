---
title: "Pixel spinner"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/pixelSpinner/pixelSpinner.ts"
  api:
    - "createPixelSpinner"
    - "IPixelSpinnerOptions.ariaLabel"
    - "IPixelSpinnerOptions.variant"
---

# Pixel spinner

## Overview

A [pixel spinner](pixelSpinner.ts) indicates ongoing work when the amount remaining is unknown and space is limited.

## Usage

Keep the indicator beside the content that is waiting. Reserve its space when a shifting label would move a click target. Dispose of the spinner when the operation ends or its host goes away. Switch to a [progress bar](../progressbar/progress-bar.design.md) when a useful fraction is available.

## Accessibility

Give the spinner a status label when it is the only loading cue. Leave it decorative when nearby text already announces the operation. Make the outcome understandable without relying on motion.

---
title: "Segmented control"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/segmentedControl/segmentedControl.ts"
  fixtures:
    - "navigation/SegmentedControl/ash-light"
  api:
    - "SegmentedControlOptions.presentation"
    - "SegmentedControlOptions.sizing"
    - "SegmentedControlOptions.onActivate"
    - "SegmentedControlOptions.inToolbar"
    - "SegmentedControl.setSelection"
    - "SegmentedControl.enabled"
    - "SegmentedControl.busy"
---

# Segmented control

## Overview

A [segmented control](segmentedControl.ts) makes a small set of mutually exclusive modes visible at once.

## Usage

Treat activation as a request, including activation of the current segment. Reflect the selection that the owning model confirms. If switching takes time, keep the last confirmed choice visible and block repeat activation while busy.

Use equal widths for visually balanced peers and content sizing when labels differ substantially. A switch between distinct tab panels belongs to a [tab list](../tablist/tab-list.design.md).

## Accessibility

Give the group a name and each segment a localized label, including in icon mode. Arrow keys explore the choices. Enter or Space requests the focused choice. In a toolbar, let the outer toolbar handle entry and exit.

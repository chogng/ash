---
title: "Scrollable element"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/scrollbar/scrollableElement.ts"
  relatedSources:
    - "src/ash/base/browser/ui/scrollbar/scrollableElementOptions.ts"
  api:
    - "ScrollableElement.updateOptions"
    - "ScrollableElement.reveal"
    - "ScrollableElement.onDidScroll"
---

# Scrollable element

## Overview

A [scrollable element](scrollableElement.ts) keeps content reachable inside a bounded area. Use one scroll owner per axis so wheel input, touch, keyboard reveal and scrollbar dragging agree.

## Usage

The host assigns space and chooses the axes. Let the scrollable element determine track geometry and communicate the reserved width to [list rows](../list/list-view.design.md). Fading a track or temporarily fitting all results should leave text and actions in the same place.

Use [edge fades](../edgeFade.css) only on content that continues beyond the viewport. For a strip that needs explicit previous and next controls, use the [scroll pager](scrollPager.ts).

## Accessibility

Keep focused content visible. Only remove a scrollbar from the Tab sequence when the host already provides keyboard scrolling. Preserve visible navigation cues when fades are suppressed in high contrast.

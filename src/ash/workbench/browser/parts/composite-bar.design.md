---
title: "Composite bar"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/workbench/browser/parts/compositeBar.ts"
  relatedSources:
    - "src/ash/workbench/browser/parts/compositeBarActions.ts"
  api:
    - "ICompositeBarOptions.openComposite"
    - "ICompositeBarOptions.presentation"
    - "CompositeBar.setActiveComposite"
    - "CompositeBar.layout"
---

# Composite bar

## Overview

A [composite bar](compositeBar.ts) switches among registered Workbench destinations in one location. The containing Part decides which destination is open and how its content is restored.

## Usage

Give the bar the space available after neighboring controls are laid out. Let it reconcile visible destinations, overflow and activity badges. Keep the active destination identifiable when space contracts.

The bar uses [action bar](../../../base/browser/ui/actionbar/action-bar.design.md) navigation with [specialized items](compositeBarActions.ts). Use the general [tab list](../../../base/browser/ui/tablist/tab-list.design.md) for content tabs that do not need Workbench registration or activity.

## Accessibility

Name the group for its location. Connect a destination tab to its panel and keep selection independent of keyboard focus. Include meaningful activity in the accessible name so a badge can stay decorative.

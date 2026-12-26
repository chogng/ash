---
title: "Count badge"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/countBadge/countBadge.ts"
  api:
    - "ICountBadgeOptions.countFormat"
    - "ICountBadgeOptions.titleFormat"
    - "CountBadge.setCount"
---

# Count badge

## Overview

A [count badge](countBadge.ts) adds a quantity to an existing label or destination without competing with its name.

## Usage

The host decides what is counted, when a zero is meaningful and where the badge fits. Keep a host-owned slot when its visibility or relationship to another control must survive count updates. Update the badge in place so its text, description and hover agree.

## Accessibility

Express the unit in the accessible description when a bare number would be ambiguous. Associate important counts with the control they qualify. Omit redundant announcements when the same quantity is already in its name. The badge has no independent action.

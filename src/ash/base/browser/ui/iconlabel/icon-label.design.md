---
title: "Icon label"
kind: "component"
isDraft: true
component:
  implementation: "src/ash/base/browser/ui/iconlabel/iconlabel.ts"
  api:
    - "IconLabel.setLabel"
    - "IconLabelValueOptions.matches"
    - "IconLabelValueOptions.descriptionMatches"
    - "IconLabelOptions.hoverTargetOverride"
---

# Icon label

## Overview

An [icon label](iconlabel.ts) combines a recognizable name with optional context. Put the distinguishing information in the name and use the description to disambiguate similar items.

## Usage

Reserve icon space when alignment aids scanning across rows. Supply match ranges against the corresponding name or description so emphasis follows the displayed text. When a row is reused, update its label, highlights and hover together.

## Accessibility

Keep enough text to identify the item without the icon or match color. If the whole row is the interactive target, give that target the complete name and anchor any explanatory hover to it.

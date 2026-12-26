---
title: "Design principles"
kind: "foundation"
isDraft: true
order: 1
presentation: "guidance"
---

# Design principles

These principles describe what people can rely on when they encounter a shared control in different Ash windows. Each window decides how to present that control alongside its own content.

## Choose guidance by host

Use [Agent Window design](../../agent-window-design/SKILL.md) for Chat and Code and [IDE design philosophy](../../design-philosophy/SKILL.md) for the standalone IDE. The same control can appear in both. Its source directory does not determine its visual treatment.

Keep decisions about a feature's data and available operations with that feature. A reusable control owns the interaction it offers. Each window chooses the appropriate presentation and defaults for its users.

<a id="principles-practice"></a>

## Preserve the meaning of a control

When two controls perform the same action, people should be able to transfer what they learned about activation, feedback, and recovery. Keep the action recognizable even when a host changes density, placement, or input method. Reuse [semantic roles](tokens.design.md) so each host can supply its own values.

Give unfamiliar symbols a visible label. Keep a control's purpose and current state available while typing, waiting, or navigating by keyboard. If a secondary action appears on hover, provide a way to discover and use it with the keyboard and on touch screens. See [content](content.design.md), [accessibility](accessibility.design.md), and [inline actions](../patterns/inline-actions.design.md).

## Adapt layout to the task

Keep related labels, values, and actions easy to associate as space changes. Let the host set the reading order and emphasis. Preserve the information needed to make a choice when text wraps, controls move, or the layout becomes compact. Protect usable targets at the edges of the window. See [layout](layout.design.md), [spacing](spacing.design.md), and [typography](typography.design.md).

## Distinguish visual depth from modality

A raised surface can indicate a temporary relationship to its source. Whether it overlaps other content and whether it blocks interaction are separate decisions. Keep the boundary with the surface that owns it, and give blocking decisions the focus behavior of a dialog. See [elevation](elevation.design.md), [shape](shape.design.md), and [dialogs](../patterns/modal.design.md).

## Protect ongoing interaction

An explicit action takes precedence over a preview. Passing over a control on the way to a target should leave an open picker usable. Keep the next action available during a transition, and make the outcome clear when motion is reduced. See [motion](motion.design.md).

## Make unavailable features understandable

When a relevant action is blocked by policy, entitlement, setup, or platform support, explain the reason and a useful next step without relying on hover. Respect intentional hiding and access restrictions. The feature decides availability and the control communicates it.

See [managed settings](../../../../src/ash/workbench/contrib/preferences/browser/settingsEditorSettingIndicators.ts) and [model availability](../../../../src/ash/workbench/contrib/chat/browser/widget/input/modelPicker/modelPickerItemPrimitives.ts) for the sources of these decisions.

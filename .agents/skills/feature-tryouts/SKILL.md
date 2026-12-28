---
name: feature-tryouts
description: Use when adding, reviewing, or troubleshooting an interactive release-note Try This experience, including commands, views, editor samples, Chat drafts, guided spotlights, prerequisites, scoped targets, or target selection.
---

# Feature tryouts

Feature tryouts connect release-note links to trusted product interactions. Use this skill to choose the least invasive useful experience, keep behavior feature-owned, bind guidance to the correct UI instance, fail closed, and validate the real journey.

The authoritative contributor contract is [src/ash/workbench/contrib/onboarding/README.md](../../../src/ash/workbench/contrib/onboarding/README.md). Read it before implementation. This skill owns the execution workflow and must not duplicate a catalogue of current tryouts.

## Choose an example

Decide what the reader should see after clicking. A useful example may just open
a panel. When the interaction needs user data, a model, or an account, explain
the prerequisite and offer the owning feature's setup action. Keep the choice
with the reader. An explanation alone is appropriate when a preview would be
misleading.

Follow the [command center registration](../../../src/ash/workbench/browser/parts/titlebar/commandCenterOnboarding.contribution.ts)
and [release note](../../../release-notes/v0_1.md) for a working pair. The
[registry](../../../src/ash/workbench/contrib/onboarding/common/onboardingTryout.ts)
defines the accepted presentations and ID syntax. Use the same ID in each locale.

## Review the interaction

- List the effects of the command, including side effects when focus changes.
  Keep the command's preconditions, workspace trust, confirmations and undo path.
  Leave changes to settings, installations and user files to explicit actions.
- For a guided run, let the feature register its own [target provider](../../../src/ash/workbench/contrib/onboarding/browser/spotlight/onboardingTarget.ts).
  If multiple widgets can be open, have `prepare(token)` return the scope of the
  exact instance. Check that closing it during preparation leaves the others alone.
- Check [availability and cancellation](../../../src/ash/workbench/contrib/onboarding/browser/onboardingTryoutService.ts)
  before and after asynchronous work. Release acquired listeners and models.
  Keep drafts, selected providers, and running conversations intact. A Chat
  example must leave submission to the user.
- Verify which window actually loads the registration. Workbench cannot import
  Sessions. A link describes an example in the current host and carries no
  window routing, arguments, paths, or prompt text.

## Verify

Check the [link parser and rendering](../../../src/ash/workbench/contrib/update/test/browser/releaseNotesTryouts.test.ts),
[service](../../../src/ash/workbench/contrib/onboarding/test/browser/onboardingTryoutService.test.ts)
and [spotlight](../../../src/ash/workbench/contrib/onboarding/test/browser/spotlightPresentation.test.ts).
Cover an unregistered ID, malformed link, unavailable prerequisite, dismissal,
and a cancelled run. Exercise the actual release note with keyboard and pointer.
Report the ID, intended effect, target scope, checks run and any unverified behavior.

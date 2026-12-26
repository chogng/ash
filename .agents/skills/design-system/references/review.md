# Review guidance

Judge a topic or a guidance change and return findings. Don't edit. This reviews guidance itself; it is not an extra gate for ordinary UI work.

## Scope

- **Topic:** the owning spec, examples, and captions; optional chapter composition only when it is part of the review.
- **Change:** the diff to specs, bindings, or examples, plus the UI change that prompted it, if any.

Read the complete subject and its neighbors before judging. Compare terminology and hierarchy, not a fixed template.

## Check

1. **Fit.** The opening states the job, when it applies, and its boundary, within the [author](author.md) length limits.
2. **Decisions first.** Selection guidance comes before examples and reference detail.
3. **Owners.** Check the [scope of each decision](../foundations/principles.design.md#choose-guidance-by-host). Link shared behavior to its component, presentation choices to the host, and API details to code.
4. **Accuracy.** Rules match the current implementation, or the gap is named as an unresolved decision. A changed rule is justified by the change, not just restated to match it.
5. **Strength.** Rules keep their original scope; local or draft guidance isn't promoted to policy.
6. **Accessibility.** Obligations are visible before the affected action; examples have text equivalents.
7. **Discovery.** Generated discovery routes to the spec, and a task-phrased search finds it.

## Phrase the finding

Identify who would be affected if someone followed the guidance as written. Point to the specific claim and the source that supports or contradicts it. Explain which behavior should remain consistent and which decisions the host can make independently.

Use the affected window's design guidance when judging a visual choice. A screenshot can show how a specific host presents a component. Include the view, theme, density, and state when those details affect the conclusion.

## Validate in use

Apply behavior and rendering checks when the review covers those changes or claims. A prose-only review needs source, editorial, and link checks, not an external viewer.

- Follow the interaction beyond the resting screenshot: hover, keyboard use, focus, selection, open and close, resize, and relevant theme changes.
- Confirm that the observed state is real; synthetic events or a computed value alone may not establish the rendered behavior. Check empty and already-open states too, and use the [rendered-state guidance](../../ux-theming/SKILL.md#5-focus-indicators) and [fixture validation](../../component-fixtures/SKILL.md) to keep that evidence honest.
- Check the owning component and neighboring consumers before recommending a shared change.
- Check the relevant themes, density, window types, and user preferences; equivalent uses should receive the same fix unless the difference is intentional.
- For motion, compare enabled and reduced-motion behavior, repeated input, interruption, and cleanup. The task should remain understandable without movement.
- Understand feedback before chasing it. Several review comments may describe one problem, or include an incorrect proposed remedy. Verify the failure and the API contract, group duplicate findings by root cause, and fix the affected consumers together. A green check may miss the experience entirely, and a passing rerun isn't an explanation.
- Choose focused checks that could disprove the fix, including affected shared consumers. Use the failed step and logs to distinguish implementation, fixture, and infrastructure failures. Record the revision, commands, results, and gaps. See the [testing instructions](../../../../.github/instructions/testing.instructions.md) for Ash validation entry points.
- Check the guidance itself. A reusable CSS example is an implementation others will copy: verify that its combined-state selectors express the stated precedence, including intentionally focusable disabled controls. Parse Markdown after structural edits, because a missing blank line before `---` can turn prose into a heading.
- Review the final result after refinements. State what was tested and what remains unverified.

Respect existing preferences and rollout controls when proposing a new default. A screenshot of one state is not proof of keyboard behavior, theme coverage, or the complete interaction.

## Report

List findings by impact. For each, give the location, the evidence, the principle or owner it breaks, and a concrete remedy. Separate blocking issues from suggestions, and say what you didn't check.

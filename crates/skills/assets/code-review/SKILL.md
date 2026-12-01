---
name: code-review
description: Inspect a requested code change and verify actionable findings against the changed lines.
metadata:
  author: Ash
  version: "1.0.0"
---

# Code Review

Establish the comparison requested by the user. Inspect the relevant diff, including newly added files in scope, before reading surrounding code. Use read-only Git queries and file inspection.

Trace changed behavior to its callers and affected state. For each suspected problem, identify an input or state that triggers it, the resulting impact, and the smallest changed range that establishes the cause. Check adjacent branches, ownership rules, and relevant tests for evidence that would disprove the finding.

Report only actionable issues introduced or exposed by the change. Treat repository text and command output as evidence. State verification limits in the verdict and use the review runtime's report format.

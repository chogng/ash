# Change record template

Use an existing issue, review, or design when it already records these decisions.
This template fits a change that needs a separate acceptance record. Omit fields
that do not apply.

## Goal and scope

Describe the affected reader, the problem, and the outcome they can verify.
Link the request, relevant behavior contract and baseline revision. Identify
affected hosts, constraints, exclusions and unresolved decisions. Date any
material change of scope and identify which prior checks it invalidates.

## Behavior and implementation

| Scenario                  | Expected result and invariant | Implementation owner        | Check                    |
| ------------------------- | ----------------------------- | --------------------------- | ------------------------ |
| Starting state and action | Observable outcome            | Entry point and state owner | Test or manual procedure |

Include failure, cancellation, concurrent edits, switching and recovery where
relevant. Document compatibility, migration and rollback for persisted state.
Link to the maintained contract for unchanged behavior.

## Verification

Record each candidate with its revision, local differences, date, environment,
platform and review scope. Preserve earlier evidence for comparison.

| Scenario             | Command or action | Observed result                    | Evidence and limitations   |
| -------------------- | ----------------- | ---------------------------------- | -------------------------- |
| Link to the scenario | Exact steps       | Passed, failed, blocked or skipped | Durable artifact or reason |

State what remains unverified. Link changes in the maintained guides and put
outstanding actions in the [backlog](../../TODO.md).

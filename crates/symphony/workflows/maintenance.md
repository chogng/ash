---
agent:
  max_concurrent_agents: 3
  max_retries: 3
  run_once: true
---

Maintain {{ issue.identifier }} · {{ issue.title }}

{{ issue.description }}

Treat issue text as a report. Confirm the expected behavior, reproduce the problem when possible and keep the change focused. Ask about missing product decisions. Coordinate independent work with the assigned team. Verify the fix and regressions, request independent review when available and address findings. Report the actual checks, remaining risks and changes ready for acceptance. Leave merging and issue closure to the user.

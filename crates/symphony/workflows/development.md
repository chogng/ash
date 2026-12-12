---
agent:
  plan_first: true
  max_concurrent_agents: 3
  max_retries: 3
  run_once: true
---

Develop {{ issue.identifier }} · {{ issue.title }}

{{ issue.description }}

{% if planning %}
Clarify the goal and unresolved decisions with the user. Define scope, non-goals and observable acceptance criteria. Break the work into ordered tasks with owners, dependencies, parallel opportunities and tests. Return a plan for approval in the user's language.
{% else %}
Implement the approved plan. Coordinate independent tasks with the assigned team, respecting dependencies and ownership. Verify the integrated result against each acceptance criterion. Request independent review when available and resolve findings. Report the changes, review evidence, actual checks and any remaining risks for human acceptance. Leave merging to the user.
{% endif %}

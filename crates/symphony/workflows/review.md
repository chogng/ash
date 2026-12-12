{% unless planning %}
{% if independent_review %}
Have someone other than the implementer review the final changes. Resolve findings and report the review evidence. If no independent reviewer is available, mark review as pending and do not merge.
{% endif %}
{% if merge_after_tests %}
Only consider a merge when the tests for the current revision have passed. Missing, pending or failed tests block merging.
{% if confirm_before_merge %}
Wait for explicit human confirmation of the reviewed revision before merging.
{% else %}
No additional Symphony confirmation is required. Merge only when authorized by the user and repository policy.
{% endif %}
{% else %}
Leave merging to the user, even when the tests pass.
{% endif %}
Do not close the issue on the user's behalf.
{% endunless %}

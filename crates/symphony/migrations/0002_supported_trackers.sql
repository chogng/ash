-- Version 1 stored repository trackers as tagged objects. GitHub is the supported variant.
WITH unsupported_workflows AS (
    SELECT workflow.key AS id
    FROM symphony_state AS state, json_each(state.body, '$.workflows') AS workflow
    WHERE state.id = 1
      AND json_type(workflow.value, '$.workflow.tracker') = 'object'
      AND json_type(workflow.value, '$.workflow.tracker.Github') IS NULL
), unsupported_jobs AS (
    SELECT job.key AS id
    FROM symphony_state AS state, json_each(state.body, '$.jobs') AS job
    WHERE state.id = 1
      AND json_extract(job.value, '$.workflow_id') IN (SELECT id FROM unsupported_workflows)
)
UPDATE symphony_state
SET body = json_set(
    body,
    '$.workflows', json((
        SELECT json_group_object(key, json(value))
        FROM json_each(body, '$.workflows')
        WHERE key NOT IN (SELECT id FROM unsupported_workflows)
    )),
    '$.jobs', json((
        SELECT json_group_object(key, json(value))
        FROM json_each(body, '$.jobs')
        WHERE key NOT IN (SELECT id FROM unsupported_jobs)
    )),
    '$.commands', json((
        SELECT json_group_object(key, json(value))
        FROM json_each(body, '$.commands')
        WHERE json_extract(value, '$[1]') NOT IN (SELECT id FROM unsupported_workflows)
          AND json_extract(value, '$[1]') NOT IN (SELECT id FROM unsupported_jobs)
    ))
)
WHERE id = 1 AND EXISTS (SELECT 1 FROM unsupported_workflows);

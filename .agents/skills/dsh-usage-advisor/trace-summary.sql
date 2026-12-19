-- Read-only sanitized trace_events export matching the repository schema.
-- Bind :profile and :session to authorized IDs and :start_ms, :end_ms to
-- integer epoch milliseconds via a prepared statement. No wildcard scope.
-- A session ID may span versions. No joins or version-specific claims.
WITH sample AS (
  SELECT kind, json_extract(payload_json, '$.attributes') AS a
  FROM trace_events
  WHERE profile = :profile AND occurred_ms >= :start_ms AND occurred_ms < :end_ms
    AND schema_version IN (1, 2)
    AND json_extract(payload_json, '$.sessionId') = :session
    AND kind IN ('memory.completed','routing.decided','context.selected',
                 'model.completed','trace.coverage')
)
SELECT kind,
  CASE WHEN kind = 'memory.completed' THEN
    CASE json_extract(a,'$.operation') WHEN 'recall' THEN 'recall' WHEN 'save' THEN 'save' END
  END AS operation,
  CASE
    WHEN kind IN ('memory.completed','model.completed')
      AND json_extract(a,'$.outcome') IN ('ok','zero','not-captured','error','completed','aborted')
      THEN json_extract(a,'$.outcome')
    WHEN kind = 'routing.decided' THEN CASE
      WHEN json_extract(a,'$.reasonCode') = 'no-eligible-route' THEN 'no-eligible-route'
      WHEN length(json_extract(a,'$.recommendedModel')) > 0 THEN 'recommended'
      ELSE 'unknown' END
    WHEN kind = 'context.selected' THEN 'estimate'
    WHEN kind = 'trace.coverage' AND json_extract(a,'$.state') IN ('degraded','unlinked','dropped','recovered')
      THEN json_extract(a,'$.state')
    ELSE 'unknown'
  END AS signal,
  count(*) AS events,
  avg(CASE WHEN kind = 'context.selected' AND json_type(a,'$.tokenCount') = 'integer'
           THEN json_extract(a,'$.tokenCount') END) AS mean_estimated_tokens,
  count(CASE WHEN kind = 'context.selected' AND json_type(a,'$.tokenCount') = 'integer'
             THEN 1 END) AS measured_estimates
FROM sample GROUP BY 1,2,3 ORDER BY 1,2,3;

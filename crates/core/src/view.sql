-- The one definition of time, usefulness and "in force". All readers use it, and nothing here is stored.
-- `(SELECT now_ms())` is calculated one time for each query, so all rows have the same time.
-- It is a temporary view, so it always agrees with the functions of the program that reads.
CREATE TEMP VIEW memory AS
WITH facts AS (
  SELECT i.*, w.lifetimes,
    ((SELECT now_ms()) - i.fresh_from) / 86400000.0 AS age_days,
    iif(i.kind = 'page', 1.0, decay(i.type, ((SELECT now_ms()) - i.fresh_from) / 86400000.0)) AS decay,
    confidence(i.kind, i.type) AS confidence,
    iif(i.pinned, 1.5, 1.0) AS pin,
    CASE
      WHEN i.credit >= i.doubt THEN min(2.0, 2 * i.credit / (i.credit + i.doubt))
      -- Not used is never worse than neutral. Only evidence of an error is.
      WHEN i.corrected_count > 0 OR i.misleading_count > i.used_count
        THEN max(0.5, 2 * i.credit / (i.credit + i.doubt))
      ELSE 1.0
    END AS usefulness,
    EXISTS (SELECT 1 FROM source s JOIN item p ON p.id = s.page WHERE s.ref = i.id AND p.live) AS cited,
    EXISTS (SELECT 1 FROM source s JOIN item p ON p.id = s.page
            WHERE s.ref = i.id AND p.live AND s.entry_revision = i.revision) AS compiled
  FROM main.item i JOIN main.workspace w ON w.name = i.workspace
),
earned AS (
  SELECT *,
    kind = 'entry' AND usefulness >= 1.5
      AND (SELECT count(DISTINCT e.session) >= 3 AND count(DISTINCT e.day) >= 2
           FROM evidence e WHERE e.item = facts.id AND e.fact = 'used')
      AS candidate
  FROM facts
),
dated AS (
  -- The exceptions, in order: a date of a person, pinned, cited, candidate, the clock of the type.
  SELECT *,
    CASE
      WHEN kind = 'page' THEN NULL
      WHEN expires_at IS NOT NULL THEN expires_at
      WHEN pinned OR cited OR candidate THEN NULL
      ELSE fresh_from + lifetime(type, lifetimes) * 86400000
    END AS expires_on
  FROM earned
),
judged AS (
  SELECT *, coalesce((SELECT now_ms()) > expires_on, 0) AS expired, superseded_by IS NOT NULL AS superseded FROM dated
),
named AS (
  SELECT *,
    CASE
      WHEN kind = 'page' THEN iif(live, 'in_force', 'retired')
      WHEN superseded THEN 'superseded'
      WHEN expired THEN 'expired'
      ELSE 'in_force'
    END AS state
  FROM judged
)
SELECT *,
  state = 'in_force' AS in_force,
  kind = 'entry' AND state = 'in_force' AND type NOT IN ('step', 'summary', 'correction')
    AND skipped IS NULL AND NOT blocked AND NOT compiled AS waiting,
  decay * confidence * usefulness * pin AS worth
FROM named;

-- The number of texts that have each word of the search index.
CREATE VIRTUAL TABLE temp.vocabulary USING fts5vocab('main', 'fts', 'row');

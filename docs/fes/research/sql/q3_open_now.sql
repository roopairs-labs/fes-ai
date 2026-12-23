-- open now: :at (timestamptz). Parses the one hours format in the data ("M - F 8:00a - 5:00p",
-- "Monday - Friday 7a - 4p", "M - Th ...; F ..."). Multi-zone states are tested in both zones;
-- if the zones disagree the answer is unknown.
WITH tz(state, zones) AS (VALUES
  ('CA','{America/Los_Angeles}'::text[]),('WA','{America/Los_Angeles}'),('NV','{America/Los_Angeles}'),
  ('OR','{America/Los_Angeles,America/Boise}'),('AZ','{America/Phoenix}'),('MT','{America/Denver}'),
  ('NM','{America/Denver}'),('CO','{America/Denver}'),('UT','{America/Denver}'),
  ('TX','{America/Chicago,America/Denver}'),('IL','{America/Chicago}'),('WI','{America/Chicago}'),
  ('MO','{America/Chicago}'),('MN','{America/Chicago}'),('TN','{America/Chicago,America/New_York}'),
  ('KY','{America/New_York,America/Chicago}'),('FL','{America/New_York,America/Chicago}'),
  ('IN','{America/Indiana/Indianapolis,America/Chicago}'),('OH','{America/New_York}'),('PA','{America/New_York}'),
  ('NY','{America/New_York}'),('MA','{America/New_York}'),('ME','{America/New_York}'),('MD','{America/New_York}'),
  ('NJ','{America/New_York}'),('GA','{America/New_York}'),('NC','{America/New_York}'),('VA','{America/New_York}'),
  ('MI','{America/Detroit,America/Chicago}')
), seg AS (
  SELECT l.id, l."stateCode", s.part,
    regexp_match(
      regexp_replace(regexp_replace(regexp_replace(s.part, 'Monday', 'M'), 'Thursday', 'Th'), 'Friday', 'F'),
      '^\s*(M|Tu|W|Th|F|Sa|Su)(?:\s*-\s*(M|Tu|W|Th|F|Sa|Su))?\s+(\d{1,2})(?::(\d{2}))?\s*([ap])\s*-\s*(\d{1,2})(?::(\d{2}))?\s*([ap])\s*$') AS m
  FROM "Location" l
  JOIN "Tool" t ON t.id = l."toolId" AND t.status = 'Published'
  CROSS JOIN LATERAL unnest(string_to_array(l.hours->>'asPublished', ';')) AS s(part)
  WHERE l."isPublic" AND l.hours ? 'asPublished'
), win AS (
  SELECT id, "stateCode",
    array_position('{M,Tu,W,Th,F,Sa,Su}'::text[], m[1]) AS d1,
    array_position('{M,Tu,W,Th,F,Sa,Su}'::text[], COALESCE(m[2], m[1])) AS d2,
    make_time((m[3]::int % 12) + CASE m[5] WHEN 'p' THEN 12 ELSE 0 END, COALESCE(m[4], '0')::int, 0) AS opens,
    make_time((m[6]::int % 12) + CASE m[8] WHEN 'p' THEN 12 ELSE 0 END, COALESCE(m[7], '0')::int, 0) AS closes,
    m IS NULL AS unparsed
  FROM seg
), per_zone AS (
  SELECT w.id, z.zone,
    bool_or(NOT w.unparsed
      AND extract(isodow FROM (:'at'::timestamptz AT TIME ZONE z.zone)) BETWEEN w.d1 AND w.d2
      AND (:'at'::timestamptz AT TIME ZONE z.zone)::time >= w.opens
      AND (:'at'::timestamptz AT TIME ZONE z.zone)::time <  w.closes) AS open_here,
    bool_or(w.unparsed) AS any_unparsed
  FROM win w LEFT JOIN tz ON tz.state = w."stateCode"
  CROSS JOIN LATERAL unnest(COALESCE(tz.zones, '{}'::text[])) AS z(zone)
  GROUP BY w.id, z.zone
)
SELECT l.id, t.slug, l.city, l."stateCode", l.hours->>'asPublished' AS hours_as_published,
  CASE WHEN bool_or(pz.any_unparsed) OR count(pz.zone) = 0 THEN 'unknown'
       WHEN bool_and(pz.open_here) THEN 'open'
       WHEN NOT bool_or(pz.open_here) THEN 'closed'
       ELSE 'unknown' END AS open_now,
  string_agg(pz.zone, ',') AS zones_tested
FROM "Location" l JOIN "Tool" t ON t.id = l."toolId"
LEFT JOIN per_zone pz ON pz.id = l.id
WHERE t.status = 'Published' AND l."isPublic" AND l.hours IS NOT NULL
GROUP BY l.id, t.slug, l.city, l."stateCode", l.hours
ORDER BY open_now, l."stateCode";

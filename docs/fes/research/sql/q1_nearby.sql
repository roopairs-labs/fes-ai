-- nearby with coverage: :zip, :miles, :area_status
WITH p AS (
  SELECT z.zip,
         ST_SetSRID(ST_MakePoint(z.lng, z.lat), 4326)::geography AS g,
         ARRAY(SELECT zc."countyFips" FROM "ZipCounty" zc WHERE zc.zip = z.zip) AS fips,
         ARRAY(SELECT DISTINCT c."stateCode" FROM "ZipCounty" zc JOIN "County" c ON c.fips = zc."countyFips" WHERE zc.zip = z.zip) AS states
  FROM "ZipCentroid" z WHERE z.zip = :'zip'
), near AS (
  SELECT DISTINCT ON (t.id) t.id, t.slug, t.name, l.id AS loc_id, l.city, l."stateCode",
         ST_Distance(l.geo, p.g) / 1609.344 AS miles
  FROM "Location" l
  JOIN "Tool" t ON t.id = l."toolId"
  CROSS JOIN p
  WHERE t.status = 'Published' AND l."isPublic" AND l.geo IS NOT NULL
    AND ST_DWithin(l.geo, p.g, :miles * 1609.344)
  ORDER BY t.id, l.geo <-> p.g
), area_hits AS (
  SELECT a."toolId", a.id, a.kind, a."sourceUrl", a."observedAt", a.origin,
    CASE a.kind
      WHEN 'zip'    THEN EXISTS (SELECT 1 FROM "ServiceAreaZip" sz WHERE sz."areaId" = a.id AND sz.zip = p.zip)
      WHEN 'county' THEN EXISTS (SELECT 1 FROM "ServiceAreaCounty" sc WHERE sc."areaId" = a.id AND sc."countyFips" = ANY (p.fips))
      WHEN 'state'  THEN EXISTS (SELECT 1 FROM "ServiceAreaState" ss WHERE ss."areaId" = a.id AND ss."stateCode" = ANY (p.states))
      WHEN 'radius' THEN ST_DWithin(al.geo, p.g, a."radiusMiles" * 1609.344)
    END AS hit,
    -- edge: county hit but ZIP reaches an uncovered county, or radius within the outer 10%
    CASE a.kind
      WHEN 'county' THEN cardinality(p.fips) > 1 AND EXISTS (
        SELECT 1 FROM unnest(p.fips) f WHERE NOT EXISTS (
          SELECT 1 FROM "ServiceAreaCounty" sc WHERE sc."areaId" = a.id AND sc."countyFips" = f))
      WHEN 'radius' THEN ST_Distance(al.geo, p.g) > 0.9 * a."radiusMiles" * 1609.344
      ELSE false
    END AS edge
  FROM "ServiceArea" a
  LEFT JOIN "Location" al ON al.id = a."locationId" AND al."isPublic"
  CROSS JOIN p
  WHERE a.status::text = :'area_status' AND a."toolId" IN (SELECT id FROM near)
), cov AS (
  SELECT "toolId",
    CASE WHEN bool_or(hit AND NOT edge) THEN 'covered'
         WHEN bool_or(hit) THEN 'edge'
         ELSE 'not_listed' END AS coverage,
    (array_agg(kind::text ORDER BY hit DESC, edge))[1] AS via,
    max("observedAt") AS observed_at
  FROM area_hits GROUP BY "toolId"
)
SELECT n.slug, n.name, n.city, n."stateCode", round(n.miles::numeric, 1) AS miles,
       COALESCE(c.coverage, 'unknown') AS coverage, c.via, c.observed_at::date,
       ARRAY(SELECT b.name::text FROM "Relationship" r JOIN "Brand" b ON b.id = r."brandId"
             WHERE r."fromToolId" = n.id AND r.kind = 'oem_listed_service' AND r."assertedBy" = 'issuer'
               AND r."endedAt" IS NULL AND (r."fromLocationId" IS NULL OR r."fromLocationId" = n.loc_id)) AS listed_by
FROM near n LEFT JOIN cov c ON c."toolId" = n.id
ORDER BY CASE COALESCE(c.coverage, 'unknown') WHEN 'covered' THEN 0 WHEN 'edge' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END, n.miles
LIMIT 20;

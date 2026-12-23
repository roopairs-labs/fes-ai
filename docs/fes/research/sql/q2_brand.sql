-- brand filter: :brand (slug, name or alias), optional :state
WITH b AS (
  SELECT br.id, br.name, br.slug FROM "Brand" br
  WHERE br.slug = lower(:'brand') OR br.name = :'brand'::citext
     OR br.id IN (SELECT "brandId" FROM "BrandAlias" WHERE alias = :'brand'::citext)
  LIMIT 1
)
SELECT t.slug, t.name,
  ARRAY(SELECT DISTINCT c.name::text FROM "_CategoryToTool" ct JOIN "Category" c ON c.id = ct."A" WHERE ct."B" = t.id) AS types,
  json_agg(json_build_object(
     'kind', r.kind, 'assertedBy', r."assertedBy",
     'source', sr.source, 'url', sr.url, 'lastSeenAt', r."lastSeenAt"::date,
     'locationId', r."fromLocationId", 'region', tu.name)
   ORDER BY (r."assertedBy" = 'issuer') DESC, r.kind) AS evidence,
  bool_or(r.kind = 'oem_listed_service' AND r."assertedBy" = 'issuer') AS listed_by_oem
FROM b
JOIN "Relationship" r ON r."brandId" = b.id AND r."endedAt" IS NULL
JOIN "Tool" t ON t.id = r."fromToolId" AND t.status = 'Published'
LEFT JOIN "SourceRecord" sr ON sr.id = r."sourceRecordId"
LEFT JOIN "TerritoryUnit" tu ON tu.id = r."territoryUnitId"
WHERE (:'state' = '' OR EXISTS (SELECT 1 FROM "Location" l WHERE l."toolId" = t.id AND l."isPublic" AND l."stateCode" = :'state'))
GROUP BY t.id, t.slug, t.name
ORDER BY listed_by_oem DESC, t.name
LIMIT 25;

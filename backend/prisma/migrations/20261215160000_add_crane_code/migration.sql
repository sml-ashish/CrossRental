-- Crane codes: <vendor tag>-<6-digit number>, e.g. SGC-000001.
-- The tag rules here must match src/lib/craneCode.ts (craneCodeTagFromName).

CREATE FUNCTION crane_code_tag_tmp(vendor_name text) RETURNS text AS $$
DECLARE
  words text[];
  tag text := '';
BEGIN
  SELECT array_agg(w ORDER BY ord) INTO words
  FROM unnest(regexp_split_to_array(upper(coalesce(vendor_name, '')), '[^A-Z]+')) WITH ORDINALITY AS t(w, ord)
  WHERE w <> '' AND w NOT IN ('PVT', 'PRIVATE', 'LTD', 'LIMITED', 'LLP', 'CO', 'AND', 'OF');

  IF words IS NULL THEN RETURN 'VEN'; END IF;
  IF array_length(words, 1) = 1 THEN
    IF length(words[1]) >= 2 THEN RETURN left(words[1], 3); END IF;
    RETURN 'VEN';
  END IF;
  FOR i IN 1..least(4, array_length(words, 1)) LOOP
    tag := tag || left(words[i], 1);
  END LOOP;
  RETURN tag;
END
$$ LANGUAGE plpgsql IMMUTABLE;

ALTER TABLE "vendors" ADD COLUMN "craneCodeTag" TEXT;
ALTER TABLE "cranes" ADD COLUMN "craneCode" TEXT;
CREATE SEQUENCE "crane_code_seq";

-- Fix a tag for every vendor that already has cranes.
UPDATE "vendors" SET "craneCodeTag" = crane_code_tag_tmp("name")
WHERE "id" IN (SELECT DISTINCT "vendorId" FROM "cranes");

-- Number existing cranes in the order they were added.
WITH numbered AS (
  SELECT c."id", v."craneCodeTag" AS tag,
         row_number() OVER (ORDER BY c."createdAt", c."id") AS n
  FROM "cranes" c JOIN "vendors" v ON v."id" = c."vendorId"
)
UPDATE "cranes" c
SET "craneCode" = numbered.tag || '-' ||
  CASE WHEN numbered.n < 1000000 THEN lpad(numbered.n::text, 6, '0') ELSE numbered.n::text END
FROM numbered
WHERE numbered."id" = c."id";

-- New cranes continue after the backfill.
SELECT setval('crane_code_seq', greatest((SELECT count(*) FROM "cranes"), 1), (SELECT count(*) FROM "cranes") > 0);

ALTER TABLE "cranes" ALTER COLUMN "craneCode" SET NOT NULL;
CREATE UNIQUE INDEX "cranes_craneCode_key" ON "cranes"("craneCode");

DROP FUNCTION crane_code_tag_tmp(text);

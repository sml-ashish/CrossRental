-- Replace the crane type taxonomy with TMC / CC / Telehandler / Forklift /
-- Hydra / Farana / Palfinger / JCB.
-- Mapping of old codes: CRAWLER, MINI_CRAWLER -> CC;
-- TRUCK_MOUNTED, TYRE_MOUNTED, ALL_TERRAIN, ROUGH_TERRAIN, TRACTOR_MOUNTED -> TMC.
-- TOWER has no equivalent in the new list and was mapped to CC as the nearest
-- heavy-lift category — review any TOWER rows and correct them if needed.

-- New reference rows first, so the remapped foreign keys have targets.
INSERT INTO "crane_types" ("code", "name", "sortOrder") VALUES
  ('TMC', 'TMC', 10),
  ('CC', 'CC', 20),
  ('TELEHANDLER', 'Telehandler', 30),
  ('FORKLIFT', 'Forklift', 40),
  ('HYDRA', 'Hydra', 50),
  ('FARANA', 'Farana', 60),
  ('PALFINGER', 'Palfinger', 70),
  ('JCB', 'JCB', 80);

-- Remap referencing rows.
UPDATE "enquiry_line_items" SET "craneTypeCode" = 'CC' WHERE "craneTypeCode" IN ('CRAWLER', 'MINI_CRAWLER', 'TOWER');
UPDATE "enquiry_line_items" SET "craneTypeCode" = 'TMC' WHERE "craneTypeCode" IN ('TRUCK_MOUNTED', 'TYRE_MOUNTED', 'ALL_TERRAIN', 'ROUGH_TERRAIN', 'TRACTOR_MOUNTED');
UPDATE "cranes" SET "typeOfCraneCode" = 'CC' WHERE "typeOfCraneCode" IN ('CRAWLER', 'MINI_CRAWLER', 'TOWER');
UPDATE "cranes" SET "typeOfCraneCode" = 'TMC' WHERE "typeOfCraneCode" IN ('TRUCK_MOUNTED', 'TYRE_MOUNTED', 'ALL_TERRAIN', 'ROUGH_TERRAIN', 'TRACTOR_MOUNTED');
UPDATE "rfqs" SET "craneType" = 'CC' WHERE "craneType" IN ('CRAWLER', 'MINI_CRAWLER', 'TOWER');
UPDATE "rfqs" SET "craneType" = 'TMC' WHERE "craneType" IN ('TRUCK_MOUNTED', 'TYRE_MOUNTED', 'ALL_TERRAIN', 'ROUGH_TERRAIN', 'TRACTOR_MOUNTED');

-- Mobilisation rates are per type and per band; old-type rows cannot transfer
-- to the new taxonomy, so they are removed and re-seeded for the new types.
DELETE FROM "mobilisation_rates" WHERE "craneTypeCode" IN ('CRAWLER', 'MINI_CRAWLER', 'TOWER', 'TRUCK_MOUNTED', 'TYRE_MOUNTED', 'ALL_TERRAIN', 'ROUGH_TERRAIN', 'TRACTOR_MOUNTED');

-- Drop the old reference rows.
DELETE FROM "crane_types" WHERE "code" IN ('CRAWLER', 'MINI_CRAWLER', 'TOWER', 'TRUCK_MOUNTED', 'TYRE_MOUNTED', 'ALL_TERRAIN', 'ROUGH_TERRAIN', 'TRACTOR_MOUNTED');

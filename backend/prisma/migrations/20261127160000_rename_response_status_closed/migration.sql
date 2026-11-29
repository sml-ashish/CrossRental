-- A vendor who never quoted before another vendor's award now reads Closed on
-- the recipient row. RFQ-level status still reads Finalised; only the
-- per-vendor response label changes.
ALTER TYPE "ResponseStatus" RENAME VALUE 'FINALISED' TO 'CLOSED';

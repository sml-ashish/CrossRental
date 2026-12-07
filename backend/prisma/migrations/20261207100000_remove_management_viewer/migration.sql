-- Remove the Management Viewer role entirely.
-- Its accounts are deleted first (audit entries keep the actor's name and email;
-- their user link is set null by the existing rule). A Management Viewer could
-- not create RFQs, so the one restricting reference (rfqs.createdById) cannot block this.
DELETE FROM "users" WHERE "role" = 'management_viewer';

-- Postgres cannot drop an enum value: rebuild the type without it.
ALTER TYPE "UserRole" RENAME TO "UserRole_old";
CREATE TYPE "UserRole" AS ENUM ('vendor_user', 'admin_user', 'sales_user');
ALTER TABLE "users" ALTER COLUMN "role" TYPE "UserRole" USING ("role"::text::"UserRole");
DROP TYPE "UserRole_old";

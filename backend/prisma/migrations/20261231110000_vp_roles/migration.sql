-- Vendor Portal (SConnect) staff roles.
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'spoc';
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'procurement_team';
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'gst_team';
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'ap_team';

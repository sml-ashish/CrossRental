-- The enquiry no longer captures a site PIN or map coordinates (2026-12-22).
-- The site is the city and state; distances anchor on the RFQ's own pin with
-- the geocoder / city-centre fallbacks. The RFQ's own site fields are untouched.
-- AlterTable
ALTER TABLE "enquiries" DROP COLUMN "siteCoordinateSource",
DROP COLUMN "siteLatitude",
DROP COLUMN "siteLongitude",
DROP COLUMN "sitePincode";

-- AlterTable
ALTER TABLE "enquiries" ADD COLUMN     "siteCoordinateSource" "CoordinateSource",
ADD COLUMN     "siteLatitude" DECIMAL(10,7),
ADD COLUMN     "siteLongitude" DECIMAL(10,7),
ADD COLUMN     "sitePincode" TEXT;

-- Replace the enquiry line's preferred year of manufacture (YOM, Int) with a
-- unit-of-measure (UOM, text: Days / Months / Hours). Existing YOM year values
-- are dropped with the column.
-- AlterTable
ALTER TABLE "enquiry_line_items" DROP COLUMN "yom",
ADD COLUMN     "uom" TEXT;

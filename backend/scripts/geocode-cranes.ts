import "dotenv/config";
import { prisma } from "../src/lib/database";
import { tryGeocode } from "../src/lib/geo";

/**
 * Gives a map pin to every crane that was saved without one.
 *
 * A crane is saved even when the geocoder fails (brief 6.3), so cranes created
 * while Google refused the key, for example with billing off, have a city and
 * state but no coordinates. They show "Location unverified" and "Distance
 * unavailable" until a pin exists.
 *
 * `npm run cranes:geocode` is a dry run: it reports which cranes would get a pin
 * and changes nothing. `--apply` saves the pins. Only cranes with no coordinates
 * are touched, so a pin a vendor dropped by hand is never overwritten, and it is
 * safe to run again.
 */

const APPLY = process.argv.includes("--apply");

async function main(): Promise<void> {
  const cranes = await prisma.crane.findMany({
    where: { OR: [{ latitude: null }, { longitude: null }] },
    select: {
      id: true,
      serialRegistrationNo: true,
      currentLocation: true,
      stateCode: true,
      pincode: true,
    },
    orderBy: { serialRegistrationNo: "asc" },
  });

  console.log(`${cranes.length} crane(s) have no coordinates. ${APPLY ? "Applying." : "Dry run."}`);

  let placed = 0;
  let failed = 0;
  for (const crane of cranes) {
    const result = await tryGeocode({
      location: crane.currentLocation,
      state: crane.stateCode,
      pincode: crane.pincode,
    });
    if (!result.ok) {
      failed += 1;
      console.log(`  ${crane.serialRegistrationNo}: not placed (${result.reason})`);
      continue;
    }
    placed += 1;
    console.log(`  ${crane.serialRegistrationNo}: ${crane.currentLocation} -> ${result.point.lat}, ${result.point.lng}`);
    if (APPLY) {
      await prisma.crane.update({
        where: { id: crane.id },
        data: {
          latitude: result.point.lat,
          longitude: result.point.lng,
          coordinateSource: "auto",
          geocodedBy: result.provider,
          geocodedAt: new Date(),
        },
      });
    }
  }

  console.log(`${placed} placed, ${failed} not placed.${APPLY ? "" : " Run with --apply to save."}`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

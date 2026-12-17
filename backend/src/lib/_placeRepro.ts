import { prisma } from "./database";
import { distancesToPlaces } from "../services/distance.service";
async function main() {
  const rows = await prisma.crane.findMany({ where: { serialRegistrationNo: { in: ["DEMO-EL-0113", "DEMO-SL-0111"] } }, select: { serialRegistrationNo: true, currentLocation: true, pincode: true, state: { select: { name: true } } } });
  const site = { lat: 18.5204, lng: 73.8567 }; // Pune
  const out = await distancesToPlaces(site, rows.map((r) => ({ location: r.currentLocation, state: r.state.name, pincode: r.pincode })));
  rows.forEach((r, i) => console.log(r.serialRegistrationNo, r.currentLocation, r.state.name, JSON.stringify(out[i])));
}
main().catch((e) => console.error("ERR", e instanceof Error ? e.message : e)).finally(() => process.exit(0));

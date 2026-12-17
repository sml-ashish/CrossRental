import { prisma } from "./database";
import { resolveSiteAnchor } from "../services/site-anchor.service";
import { distancesFrom } from "../services/distance.service";
async function main() {
  const anchor = await resolveSiteAnchor({ siteLocation: "pune", siteStateCode: "MH", siteLatitude: null, siteLongitude: null, siteState: { name: "Maharashtra" } } as never);
  console.log("anchor", anchor);
  if (!anchor) return;
  const rows = await prisma.crane.findMany({ where: { serialRegistrationNo: { in: ["DEMO-EL-0104", "DEMO-EL-0112", "DEMO-MK-0101"] } }, select: { serialRegistrationNo: true, latitude: true, longitude: true } });
  const out = await distancesFrom(anchor.point, rows.map((r) => ({ lat: Number(r.latitude), lng: Number(r.longitude) })));
  rows.forEach((r, i) => console.log(r.serialRegistrationNo, out[i]));
}
main().catch((e) => { console.error("ERR", e instanceof Error ? e.message : e); }).finally(() => process.exit(0));

import { prisma } from "./database";
async function main() {
  const rows = await prisma.vendor.findMany({ where: { bankAccountNoEnc: { not: null } }, select: { name: true, onboardingStatus: true, bankAccountHolderName: true, bankName: true, bankBranch: true, bankAccountType: true } });
  for (const r of rows) console.log(r.name, r.onboardingStatus, JSON.stringify([r.bankAccountHolderName, r.bankName, r.bankBranch, r.bankAccountType]));
  console.log("rows", rows.length);
}
main().catch((e) => console.error("ERR", e instanceof Error ? e.message : e)).finally(() => process.exit(0));

import { prisma } from "./database";
import { createApiKey } from "../services/apiKey.service";
import { writeFileSync } from "fs";
async function main() {
  const admin = await prisma.user.upsert({
    where: { email: "apitest-admin@example.invalid" },
    create: { email: "apitest-admin@example.invalid", fullName: "API test admin", role: "admin_user", isActive: true },
    update: {},
  });
  const { secret } = await createApiKey("Local test", { id: admin.id, email: admin.email, role: admin.role, vendorId: null, crAccess: true, vpAccess: false });
  writeFileSync(process.argv[2]!, secret);
  console.log("key written");
}
main().catch((e) => console.error("ERR", e instanceof Error ? e.message : e)).finally(() => process.exit(0));

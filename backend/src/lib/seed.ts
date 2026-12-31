import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";

/**
 * Minimal user seed.
 *
 * Seeds developer/admin portal users from DEVELOPER_EMAILS (comma-separated;
 * DEVELOPER_EMAIL also accepted). These accounts sign in via OTP.
 *
 * Email templates are seeded separately: `npm run seed:templates`.
 */

const adapter = new PrismaPg({ connectionString: process.env["DATABASE_URL"] });
const prisma = new PrismaClient({ adapter });

function developerEmails(): string[] {
  return Array.from(
    new Set(
      `${process.env["DEVELOPER_EMAILS"] ?? process.env["DEVELOPER_EMAIL"] ?? ""}`
        .split(",")
        .map((value) => value.trim().toLowerCase())
        .filter((value) => value !== ""),
    ),
  );
}

async function main() {
  console.log("[seed] starting");

  const emails = developerEmails();
  if (emails.length === 0) {
    console.log("  no developer emails configured (DEVELOPER_EMAILS / DEVELOPER_EMAIL)");
    console.log("[seed] done");
    return;
  }

  for (const email of emails) {
    const user = await prisma.user.upsert({
      where: { email },
      create: {
        email,
        role: "admin_user",
        isActive: true,
        // Developer portal access is controlled by DEVELOPER_EMAILS.
        // CR/VP app access is controlled by these flags (default off).
        crAccess: false,
        vpAccess: false,
        // Internal accounts are OTP-only and never hold a password hash.
        passwordHash: null,
      },
      update: {
        role: "admin_user",
        isActive: true,
      },
      select: { email: true, role: true, crAccess: true, vpAccess: true, isActive: true },
    });

    console.log(
      `  developer user: ${user.email} (${user.role}, active=${user.isActive}, cr=${user.crAccess}, vp=${user.vpAccess}, developer-portal via DEVELOPER_EMAILS, OTP sign-in)`,
    );
  }

  console.log("[seed] done");
}

main()
  .catch((err) => {
    console.error("[seed] failed", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";
import { DEFAULT_EMAIL_TEMPLATES, EMAIL_TEMPLATE_KEYS } from "../services/emailTemplates";

/**
 * Seeds email templates only (separate from `npm run seed`, which seeds users).
 *
 * - Creates missing templates.
 * - By default preserves existing template edits.
 * - Set EMAIL_TEMPLATE_RESET=1 to overwrite subject/body for all templates.
 */

const adapter = new PrismaPg({ connectionString: process.env["DATABASE_URL"] });
const prisma = new PrismaClient({ adapter });

async function main() {
  console.log("[seed:templates] starting");

  const reset = process.env["EMAIL_TEMPLATE_RESET"] === "1";
  for (const template of DEFAULT_EMAIL_TEMPLATES) {
    await prisma.emailTemplate.upsert({
      where: { key: template.key },
      create: template,
      update: reset ? { subject: template.subject, bodyHtml: template.bodyHtml } : {},
    });
  }

  // Remove templates no longer in the default set. EmailLog rows stay.
  const deleted = await prisma.emailTemplate.deleteMany({
    where: { key: { notIn: [...EMAIL_TEMPLATE_KEYS] } },
  });

  console.log(`  email templates upserted: ${DEFAULT_EMAIL_TEMPLATES.length}${reset ? " (reset)" : ""}`);
  if (deleted.count > 0) console.log(`  obsolete templates removed: ${deleted.count}`);
  console.log("[seed:templates] done");
}

main()
  .catch((err) => {
    console.error("[seed:templates] failed", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

import { prisma } from "./database";
async function main() {
  const [op, a, b] = process.argv.slice(2);
  if (op === "mail_fail") { const r = await prisma.emailLog.updateMany({ where: { entity: "rfq", entityId: a!, template: "rfq_invitation", toEmail: b! }, data: { status: "FAILED" } }); console.log(r.count); }
}
main().then(() => process.exit(0));

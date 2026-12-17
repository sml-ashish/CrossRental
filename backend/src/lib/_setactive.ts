import { prisma } from "./database";
async function main() { await prisma.user.update({ where: { email: process.argv[2]! }, data: { isActive: process.argv[3] === "1" } }); console.log("ok"); }
main().finally(() => process.exit(0));

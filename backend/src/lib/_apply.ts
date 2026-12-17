import ExcelJS from "exceljs";
import { readFileSync } from "node:fs";
async function main() {
  const file = "../CrossRental End-to-End Test Plan (1).xlsx";
  const results = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as Record<string, [string, string]>;
  const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(file); let applied = 0;
  for (const [id, [status, note]] of Object.entries(results)) for (const ws of wb.worksheets) ws.eachRow((row, n) => {
    if (n === 1 || String(row.getCell(1).value) !== id) return;
    row.getCell(10).value = status; row.getCell(11).value = "Claude (Playwright)"; row.getCell(12).value = `${new Date().toISOString().slice(0, 10)}: ${note}`; applied++;
  });
  await wb.xlsx.writeFile(file); console.log("applied", applied);
}
main();

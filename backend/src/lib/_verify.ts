import ExcelJS from "exceljs";
async function main() {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile("../CrossRental End-to-End Test Plan (1).xlsx");
  const ws = wb.getWorksheet("01 Auth & Access")!;
  for (const r of [2,3,6,8]) console.log(ws.getCell(`A${r}`).value, "|", ws.getCell(`J${r}`).value, "|", ws.getCell(`K${r}`).value, "|", String(ws.getCell(`L${r}`).value).slice(0,60));
  const ov = wb.getWorksheet("Overview")!;
  console.log("formula kept:", JSON.stringify(ov.getCell("E6").value).slice(0,120));
  console.log("dropdown kept:", JSON.stringify((ws.getCell("J9") as unknown as { dataValidation?: unknown }).dataValidation));
  console.log("sheets:", wb.worksheets.length);
}
main();

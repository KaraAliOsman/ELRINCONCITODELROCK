// Tests for the Excel sync plan (src/stockSync.ts). No Worker needed.
//   node scripts/test-excel-sync.mjs
//   EXCEL_PATH="C:/…/STOCK TIENDA 1.xlsx" node scripts/test-excel-sync.mjs   (also checks the real workbook)
import { build } from "esbuild";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readFile, rm } from "node:fs/promises";

const out = path.join(tmpdir(), `excel-sync-${process.pid}.mjs`);
await build({
  entryPoints: ["src/stockSync.ts"],
  bundle: true,
  format: "esm",
  platform: "neutral",
  outfile: out,
  logLevel: "silent",
});
const { parseWorkbook, planSync, sheetKind, MANUAL_SOURCE } = await import(pathToFileURL(out).href);
await rm(out, { force: true });

let passed = 0,
  failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log("  ✓ " + name);
  } catch (e) {
    failed++;
    console.log("  ✗ " + name + "\n      " + e.message);
  }
}
function eq(a, b, msg) {
  if (JSON.stringify(a) !== JSON.stringify(b))
    throw new Error(`${msg}: esperado ${JSON.stringify(b)}, obtenido ${JSON.stringify(a)}`);
}
const site = (id, artist, title, format, content, price, stock, extra = {}) => ({
  id, artist, title, format, content, language: "es", price, stock,
  active: 1, version: 1, source: "STOCK", reserved: 0, ...extra,
});

console.log("\nSincronización con Excel\n");
test("reconoce las hojas de stock e ignora la de cuentas", () => {
  eq(sheetKind("VINILOS EN ESPAÑOL"), { format: "vinilo", language: "es" }, "vinilos es");
  eq(sheetKind("VINILOS INGLES"), { format: "vinilo", language: "en" }, "vinilos en");
  eq(sheetKind("CDS ESPAÑOL"), { format: "cd", language: "es" }, "cds es");
  eq(sheetKind("CDS INGLES"), { format: "cd", language: "en" }, "cds en");
  eq(sheetKind("W CUENTAS"), null, "cuentas");
});
test("salta encabezados y filas vacías; informa filas inválidas", () => {
  const r = parseWorkbook([
    { sheet: "VINILOS EN ESPAÑOL", data: [
      ["ARTISTA", "CONT", "ALBUM", "VALOR", "CANTIDAD"], [null, null, null, null, null],
      ["LOS TRES", "1 VIN", "LA ESPADA Y LA PARED", 28990, 2],
      ["SIN PRECIO", "1 VIN", "DISCO", null, 1],
      ["CANTIDAD MALA", "1 VIN", "DISCO", 1000, 1.5],
    ] },
    { sheet: "W CUENTAS", data: [["VENTAS", null, null, 1, 2]] },
  ]);
  eq(r.items.length, 1, "ítems");
  eq(r.issues.map((i) => i.reason), ["Precio vacío o inválido", "Cantidad inválida"], "problemas");
  eq(r.ignored, ["W CUENTAS"], "hojas ignoradas");
  eq(r.items[0].row, 3, "fila de Excel");
});
test("acepta precios escritos como texto ($35.990)", () => {
  const r = parseWorkbook([{ sheet: "CDS INGLES", data: [["X", "1CD", "Y", "$35.990", "2"]] }]);
  eq([r.items[0].price, r.items[0].stock], [35990, 2], "precio y stock");
});
const excel = (rows) => parseWorkbook([{ sheet: "VINILOS EN ESPAÑOL", data: rows }]).items;
test("sin cambios no genera actualizaciones aunque cambie el orden de filas", () => {
  const items = excel([["B", "1 VIN", "DOS", 2000, 1], ["A", "1VIN", "UNO", 1000, 3]]);
  const plan = planSync(items, [site("v1", "A", "UNO", "vinilo", "1 VIN", 1000, 3), site("v2", "B", "DOS", "vinilo", "1 VIN", 2000, 1)]);
  eq([plan.updates.length, plan.creates.length, plan.unchanged], [0, 0, 2], "plan");
});
test("cambia precio y stock; crea los discos nuevos", () => {
  const items = excel([["A", "1 VIN", "UNO", 1500, 0], ["C", "2VIN", "TRES", 3000, 4]]);
  const plan = planSync(items, [site("v1", "A", "UNO", "vinilo", "1 VIN", 1000, 3)]);
  eq(plan.updates.map((u) => [u.product.id, u.price, u.stock]), [["v1", 1500, 0]], "actualización");
  eq(plan.creates.map((c) => c.title), ["TRES"], "nuevos");
});
test("los discos que ya no están en el Excel quedan agotados (no se borran)", () => {
  const plan = planSync(excel([["A", "1 VIN", "UNO", 1000, 3]]), [
    site("v1", "A", "UNO", "vinilo", "1 VIN", 1000, 3),
    site("v2", "VENDIDO", "YA NO ESTA", "vinilo", "1 VIN", 9000, 1),
    site("v3", "AGOTADO", "SIN STOCK", "vinilo", "1 VIN", 9000, 0),
  ]);
  eq(plan.updates.map((u) => [u.product.id, u.stock, u.item]), [["v2", 0, null]], "faltantes");
  eq(plan.missing, 1, "conteo");
  eq(planSync(excel([]), [site("v2", "X", "Y", "vinilo", "1", 1, 1)], { markMissing: false }).updates.length, 0, "opción desactivada");
});
test("los discos creados en el panel no se tocan si no están en el Excel", () => {
  const plan = planSync([], [site("n1", "NUEVO", "PANEL", "cd", "1 CD", 5000, 2, { source: MANUAL_SOURCE })]);
  eq(plan.updates.length, 0, "actualizaciones");
});
test("descuenta las unidades apartadas en pedidos web abiertos", () => {
  const plan = planSync(excel([["A", "1 VIN", "UNO", 1000, 3]]), [site("v1", "A", "UNO", "vinilo", "1 VIN", 1000, 1, { reserved: 2 })]);
  eq([plan.updates.length, plan.unchanged], [0, 1], "3 en estante − 2 apartados = 1 a la venta");
  const more = planSync(excel([["A", "1 VIN", "UNO", 1000, 1]]), [site("v1", "A", "UNO", "vinilo", "1 VIN", 1000, 0, { reserved: 2 })]);
  eq(more.updates.length, 0, "nunca negativo");
});
test("tolera espacios, tildes y mayúsculas; empareja si solo cambió CONT", () => {
  const plan = planSync(excel([["2PAC ", "2 VIN", "The Best  Of 2 Pac", 45000, 1]]), [site("v1", "2 PAC", "THE BEST OF 2 PAC", "vinilo", "1VIN", 45000, 1)]);
  eq([plan.matched, plan.creates.length, plan.updates.length], [1, 0, 0], "emparejado");
});
test("filas repetidas se emparejan una a una", () => {
  const plan = planSync(excel([["A", "1 VIN", "UNO", 1000, 1], ["A", "1 VIN", "UNO", 1200, 2]]), [
    site("v1", "A", "UNO", "vinilo", "1 VIN", 1000, 1),
    site("v2", "A", "UNO", "vinilo", "1 VIN", 1200, 2),
  ]);
  eq([plan.matched, plan.updates.length, plan.creates.length], [2, 0, 0], "duplicados");
});

if (process.env.EXCEL_PATH) {
  const { default: readExcel } = await import("read-excel-file/node");
  const sheets = await readExcel(process.env.EXCEL_PATH);
  const parsed = parseWorkbook(sheets);
  const catalogue = JSON.parse(await readFile("data/catalogue-source.json", "utf8")).map((p) => ({ ...p, version: 1, reserved: 0 }));
  const plan = planSync(parsed.items, catalogue);
  console.log(
    `\n  Excel real: ${parsed.items.length} filas válidas, ${parsed.issues.length} con problemas, hojas ${parsed.used.join(" / ")}; ignoradas: ${parsed.ignored.join(", ")}`,
  );
  console.log(`  Contra el catálogo importado de ese Excel: ${plan.matched} emparejados, ${plan.updates.length} cambios, ${plan.creates.length} nuevos, ${plan.missing} faltantes`);
  test("el Excel real coincide con el catálogo que se importó de él", () => {
    eq(parsed.ignored, ["W CUENTAS"], "hoja de cuentas ignorada");
    eq([plan.updates.length, plan.creates.length, plan.missing], [0, 0, 0], "sin cambios");
    eq(plan.matched, catalogue.length, "todo emparejado");
  });
}
console.log(`\n${passed} correctas, ${failed} fallidas`);
process.exit(failed ? 1 : 0);

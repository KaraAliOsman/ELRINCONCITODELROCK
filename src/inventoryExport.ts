// Download the inventory as the owner's own workbook layout, so the file can
// be edited in Excel and dropped back into the panel (see stockSync.ts).
import { api } from "./api";
import type { SiteProduct } from "./stockSync";

const SHEETS: [string, "vinilo" | "cd", "es" | "en"][] = [
  ["VINILOS EN ESPAÑOL", "vinilo", "es"],
  ["VINILOS INGLES", "vinilo", "en"],
  ["CDS ESPAÑOL", "cd", "es"],
  ["CDS INGLES", "cd", "en"],
];

export async function downloadInventoryExcel(
  filter: { formato?: "vinilo" | "cd"; solo_con_stock?: boolean } = {},
) {
  const [{ default: writeExcelFile }, snapshot] = await Promise.all([
    import("write-excel-file/browser"),
    api<{ products: SiteProduct[] }>("/api/admin/inventory/snapshot"),
  ]);
  // Excel holds units on the shelf: what is for sale plus what web orders hold.
  const rows = snapshot.products
    .map((p) => ({ ...p, shelf: p.stock + (p.reserved || 0) }))
    .filter((p) => (filter.formato ? p.format === filter.formato : true))
    .filter((p) => (filter.solo_con_stock ? p.shelf > 0 : true))
    .sort((a, b) => a.artist.localeCompare(b.artist, "es") || a.title.localeCompare(b.title, "es"));
  const sheets = SHEETS.filter(([, f]) => !filter.formato || f === filter.formato).map(
    ([sheet, format, language]) => ({
      sheet,
      data: [
        ["ARTISTA", "CONT", "ALBUM", "VALOR", "CANTIDAD"],
        ...rows
          .filter((p) => p.format === format && (p.language === "es" ? "es" : "en") === language)
          .map((p) => [p.artist, p.content, p.title, p.price, p.shelf]),
      ],
    }),
  );
  const date = new Date().toISOString().slice(0, 10);
  await writeExcelFile(sheets).toFile(`STOCK TIENDA ${date}.xlsx`);
  return rows.length;
}

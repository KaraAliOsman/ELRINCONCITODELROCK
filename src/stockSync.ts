// Sync the shop with the owner's stock workbook ("STOCK TIENDA.xlsx").
//
// Pure functions (src/stockSync.ts), no browser or Worker APIs: the panel runs them on a dropped
// file and scripts/test-excel-sync.mjs runs them on the real workbook.
//
// Workbook layout (one sheet per format and language):
//   VINILOS EN ESPAÑOL · VINILOS INGLES · CDS ESPAÑOL · CDS INGLES
//   columns: ARTISTA | CONT | ALBUM | VALOR | CANTIDAD
// Any other sheet (e.g. the private accounts sheet) is ignored and never sent.
//
// Discs are matched by artist + album + format (+ contents such as "2VIN"),
// never by row number, so reordering or inserting rows in Excel is safe.
import { normal } from "./types";

export type WorkbookSheet = { sheet: string; data: unknown[][] };
export type ExcelItem = {
  artist: string;
  title: string;
  format: "vinilo" | "cd";
  content: string;
  language: "es" | "en";
  price: number;
  stock: number;
  sheet: string;
  row: number;
};
export type ExcelIssue = { sheet: string; row: number; text: string; reason: string };
export type SiteProduct = {
  id: string;
  artist: string;
  title: string;
  format: "vinilo" | "cd";
  content: string;
  language: string;
  price: number;
  stock: number;
  active: number;
  version: number;
  source: string;
  /** Units held by open web orders (pending, confirmed, ready). */
  reserved: number;
};
export type PlannedUpdate = {
  product: SiteProduct;
  item: ExcelItem | null;
  price: number;
  stock: number;
};
export type SyncPlan = {
  updates: PlannedUpdate[];
  creates: ExcelItem[];
  /** Subset of updates: discs on the site that are no longer in the workbook. */
  missing: number;
  unchanged: number;
  matched: number;
};

export const MANUAL_SOURCE = "Añadido desde administración";

/** Which stock sheet this is, or null for sheets that must be ignored. */
export function sheetKind(name: string) {
  const n = normal(name);
  const format = /\bvinil/.test(n) ? "vinilo" : /\bcds?\b/.test(n) ? "cd" : null;
  if (!format) return null;
  const language = /\bespa/.test(n) ? "es" : "en";
  return { format, language } as const;
}

function number(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const digits = v.replace(/[$\s.]/g, "").replace(",", ".");
    if (/^-?\d+(\.\d+)?$/.test(digits)) return Number(digits);
  }
  return null;
}
const cell = (v: unknown) =>
  v === null || v === undefined ? "" : String(v).replace(/\s+/g, " ").trim();

export function parseWorkbook(sheets: WorkbookSheet[]) {
  const items: ExcelItem[] = [],
    issues: ExcelIssue[] = [],
    used: string[] = [],
    ignored: string[] = [];
  for (const { sheet, data } of sheets) {
    const kind = sheetKind(sheet);
    if (!kind) {
      ignored.push(sheet);
      continue;
    }
    used.push(sheet);
    data.forEach((raw, i) => {
      const row = Array.isArray(raw) ? raw : [];
      const artist = cell(row[0]),
        content = cell(row[1]),
        title = cell(row[2]);
      if (!artist && !title) return;
      if (normal(artist) === "artista" || normal(title) === "album") return;
      const text = [artist, title].filter(Boolean).join(" — ");
      const price = number(row[3]),
        stock = number(row[4] ?? 0);
      if (!artist || !title) {
        issues.push({ sheet, row: i + 1, text, reason: "Falta el artista o el álbum" });
        return;
      }
      if (price === null || price <= 0 || !Number.isInteger(price) || price > 20000000) {
        issues.push({ sheet, row: i + 1, text, reason: "Precio vacío o inválido" });
        return;
      }
      if (stock === null || stock < 0 || !Number.isInteger(stock) || stock > 100000) {
        issues.push({ sheet, row: i + 1, text, reason: "Cantidad inválida" });
        return;
      }
      items.push({
        artist: artist.slice(0, 200),
        title: title.slice(0, 300),
        format: kind.format,
        content: (content || (kind.format === "cd" ? "1 CD" : "1 VIN")).slice(0, 40),
        language: kind.language,
        price,
        stock,
        sheet,
        row: i + 1,
      });
    });
  }
  return { items, issues, used, ignored };
}

const contentKey = (s: string) => normal(s).replace(/\s+/g, "");
const looseKey = (p: { artist: string; title: string; format: string }) =>
  normal(p.artist).replace(/\s+/g, "") + "|" + normal(p.title) + "|" + p.format;
const fullKey = (p: { artist: string; title: string; format: string; content: string }) =>
  looseKey(p) + "|" + contentKey(p.content);

function group<T>(list: T[], key: (t: T) => string) {
  const map = new Map<string, T[]>();
  for (const t of list) {
    const k = key(t);
    map.set(k, [...(map.get(k) || []), t]);
  }
  return map;
}

/**
 * Plans the changes that make the site match the workbook.
 * Excel quantities are units on the shelf; units already held by open web
 * orders are still on the shelf, so they are subtracted from what is for sale.
 */
export function planSync(
  items: ExcelItem[],
  products: SiteProduct[],
  { markMissing = true } = {},
): SyncPlan {
  const ordered = [...products].sort((a, b) => a.id.localeCompare(b.id));
  const pairs: [SiteProduct, ExcelItem][] = [];
  const freeProducts = new Set(ordered);
  const freeItems = new Set(items);
  // 1) exact match, 2) same artist/album/format when contents were edited.
  for (const key of [fullKey, looseKey]) {
    const byKey = group([...freeProducts], key);
    for (const item of items) {
      if (!freeItems.has(item)) continue;
      const candidates = byKey.get(key(item));
      const p = candidates?.find((c) => freeProducts.has(c));
      if (!p) continue;
      pairs.push([p, item]);
      freeProducts.delete(p);
      freeItems.delete(item);
    }
  }
  const updates: PlannedUpdate[] = [];
  let unchanged = 0;
  for (const [p, item] of pairs) {
    const stock = Math.max(0, item.stock - (p.reserved || 0));
    if (p.price !== item.price || p.stock !== stock)
      updates.push({ product: p, item, price: item.price, stock });
    else unchanged++;
  }
  let missing = 0;
  if (markMissing)
    for (const p of freeProducts) {
      if (p.source === MANUAL_SOURCE || p.stock === 0) continue;
      updates.push({ product: p, item: null, price: p.price, stock: 0 });
      missing++;
    }
  return {
    updates,
    creates: [...freeItems],
    missing,
    unchanged,
    matched: pairs.length,
  };
}

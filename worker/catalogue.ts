// Ready-made catalogue. Lists, counts, categories and searches used to scan
// the whole products table on every request, which used up the 5M rows/day of
// D1 Free. Now the catalogue lives in a few rows (catalogue_chunks), is kept in
// memory by each isolate, and is rebuilt only after a product changes.
// Checkout and single-disc pages still read the product row itself.
import { normal, type Product } from "../src/types";
import schema from "../migrations/0005_catalogue_snapshot.sql";

export type CatalogueItem = Product & {
  search_text: string;
  updated_at: string;
};
const FIELDS = [
  "id",
  "slug",
  "artist",
  "title",
  "format",
  "content",
  "language",
  "category",
  "price",
  "stock",
  "image",
  "description",
  "featured",
  "active",
  "version",
  "search_text",
  "updated_at",
] as const;
/** Discs per stored row: keeps each row far below D1's 2 MB limit. */
const PART = 400;
/** Visitors trigger at most one rebuild per this many seconds. */
const REBUILD_SECONDS = 300;
type State = { version: number; built_version: number; built_at: number };
type Catalogue = {
  version: number;
  /** Every disc, in the store's default order. */
  items: CatalogueItem[];
  categories?: string[];
};
let memory: Catalogue | null = null;

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byArtist = (a: CatalogueItem, b: CatalogueItem) =>
  compare(a.artist, b.artist) || compare(a.title, b.title);

const readState = (db: D1Database) =>
  db
    .prepare(
      "SELECT version,built_version,built_at FROM catalogue_state WHERE id=1",
    )
    .first<State>();
const createTables = (db: D1Database) =>
  db.batch(
    schema
      .replace(/^--.*$/gm, "")
      .split(/;\s*\n(?=CREATE|INSERT)/)
      .map((sql) => db.prepare(sql.trim())),
  );

/** `fresh` (admin panel) never returns data older than the last change. */
export async function loadCatalogue(
  db: D1Database,
  { fresh = false } = {},
): Promise<Catalogue> {
  let state: State | null;
  try {
    state = await readState(db);
  } catch (e) {
    if (!(e instanceof Error) || !/no such table/i.test(e.message)) throw e;
    await createTables(db);
    state = await readState(db);
  }
  if (!state) throw new Error("Missing catalogue state");
  const now = Math.floor(Date.now() / 1000);
  const rebuild =
    state.built_version !== state.version &&
    (fresh || !state.built_version || now - state.built_at >= REBUILD_SECONDS);
  if (!rebuild && memory?.version === state.built_version) return memory;
  const read = [
    db.prepare("SELECT built_version FROM catalogue_state WHERE id=1"),
    db.prepare("SELECT data FROM catalogue_chunks ORDER BY part"),
  ];
  // A batch is one transaction: the copy and its version always match.
  const results = await db.batch(
    rebuild
      ? [
          db.prepare("DELETE FROM catalogue_chunks"),
          db.prepare(
            `INSERT INTO catalogue_chunks(part,data) SELECT rowid/${PART},json_group_array(json_array(${FIELDS.join(",")})) FROM products GROUP BY rowid/${PART}`,
          ),
          db
            .prepare(
              "UPDATE catalogue_state SET built_version=version,built_at=? WHERE id=1",
            )
            .bind(now),
          ...read,
        ]
      : read,
  );
  const [version, chunks] = results.slice(-2);
  const items: CatalogueItem[] = [];
  for (const { data } of chunks.results as { data: string }[])
    for (const row of JSON.parse(data) as unknown[][]) {
      const item: Record<string, unknown> = {};
      for (let i = 0; i < FIELDS.length; i++) item[FIELDS[i]] = row[i];
      items.push(item as unknown as CatalogueItem);
    }
  items.sort(
    (a, b) =>
      Number(b.featured) - Number(a.featured) ||
      Number(!!b.image) - Number(!!a.image) ||
      byArtist(a, b),
  );
  memory = {
    version: (version.results[0] as { built_version: number }).built_version,
    items,
  };
  return memory;
}

export function publicProduct(item: CatalogueItem): Product {
  const { search_text: _s, updated_at: _u, ...product } = item;
  return product as Product;
}

/** Same filters and order for the store and the panel. */
export function filterCatalogue(
  catalogue: Catalogue,
  q: URLSearchParams,
  admin: boolean,
  /** Discs found by barcode or exact id, listed even if the text differs. */
  extra: string[] = [],
) {
  const words = normal((q.get("q") || "").trim().slice(0, 150))
    .split(" ")
    .filter(Boolean)
    .slice(0, 8);
  const format = q.get("format"),
    language = q.get("language"),
    category = q.get("category"),
    max = Number(q.get("maxPrice"));
  const list = catalogue.items.filter(
    (p) =>
      (admin || Number(p.active) === 1) &&
      (!words.length ||
        words.every((w) => p.search_text.includes(w)) ||
        extra.includes(p.id)) &&
      ((format !== "vinilo" && format !== "cd") || p.format === format) &&
      ((language !== "es" && language !== "en") || p.language === language) &&
      (!category || category.length >= 60 || p.category === category) &&
      (admin || q.get("available") === "0" || p.stock > 0) &&
      (q.get("featured") !== "1" || Number(p.featured) === 1) &&
      (!(Number.isFinite(max) && max > 0) || p.price <= max),
  );
  const sort = q.get("sort");
  if (sort === "price_asc") list.sort((a, b) => a.price - b.price);
  else if (sort === "price_desc") list.sort((a, b) => b.price - a.price);
  else if (sort === "artist") list.sort(byArtist);
  return list;
}

export function topCategories(catalogue: Catalogue) {
  if (!catalogue.categories) {
    const count = new Map<string, number>();
    for (const p of catalogue.items)
      if (Number(p.active) === 1 && p.stock > 0 && p.category)
        count.set(p.category, (count.get(p.category) || 0) + 1);
    catalogue.categories = [...count]
      .sort((a, b) => b[1] - a[1] || compare(a[0], b[0]))
      .slice(0, 12)
      .map(([name]) => name);
  }
  return catalogue.categories;
}

export function catalogueStats(catalogue: Catalogue) {
  const s = { total: 0, available: 0, units: 0, vinyl: 0, cds: 0 };
  for (const p of catalogue.items) {
    if (Number(p.active) !== 1) continue;
    s.total++;
    s.units += p.stock;
    if (p.stock > 0) {
      s.available++;
      if (p.format === "vinilo") s.vinyl++;
      else s.cds++;
    }
  }
  return s;
}

export function inventoryStats(catalogue: Catalogue) {
  const s = { products: 0, available: 0, units: 0, low_stock: 0 };
  for (const p of catalogue.items) {
    s.products++;
    s.units += p.stock;
    if (p.stock > 0) s.available++;
    if (p.stock <= 1 && Number(p.active) === 1) s.low_stock++;
  }
  return s;
}

// Read-only catalogue used only when D1 refuses queries (daily quota of the
// free plan). Served from a static asset built from a products-only export
// (no customer data), so browsing keeps working; orders need D1 and wait.
import { normal } from "../src/types";

type Item = {
  id: string; slug: string; artist: string; title: string; format: string;
  content: string; language: string; category: string; price: number;
  stock: number; image: string; description: string; featured: number;
  active: number; version: number;
};
type Snapshot = { settings: Record<string, unknown>; products: (Item & { _s?: string })[] };
let cached: Promise<Snapshot> | null = null;

export const FALLBACK_NOTICE =
  "Estamos con mucho tráfico: puedes ver el catálogo, pero las compras en línea están pausadas por unas horas. Para reservar ahora, escríbenos por Instagram @elrinconcitodelrock.";

export function loadSnapshot(assets: Fetcher, origin: string) {
  cached ??= assets
    .fetch(new Request(origin + "/fallback-catalogue.json"))
    .then((r) => r.json() as Promise<Snapshot>)
    .then((s) => {
      for (const p of s.products) p._s = normal(p.artist + " " + p.title + " " + p.content);
      return s;
    })
    .catch((e) => {
      cached = null;
      throw e;
    });
  return cached;
}
const strip = ({ _s, ...p }: Item & { _s?: string }) => p;

export async function fallbackStore(assets: Fetcher, origin: string) {
  const s = await loadSnapshot(assets, origin);
  const live = s.products;
  return {
    settings: { ...s.settings, onlinePayment: false, reservationPayment: true, notice: FALLBACK_NOTICE },
    stats: {
      total: live.length,
      available: live.filter((p) => p.stock > 0).length,
      units: live.reduce((n, p) => n + p.stock, 0),
      vinyl: live.filter((p) => p.format === "vinilo" && p.stock > 0).length,
      cds: live.filter((p) => p.format === "cd" && p.stock > 0).length,
    },
    degraded: true,
  };
}

export async function fallbackList(assets: Fetcher, url: URL) {
  const s = await loadSnapshot(assets, url.origin);
  const q = url.searchParams;
  const words = normal((q.get("q") || "").slice(0, 150)).split(" ").filter(Boolean).slice(0, 8);
  const fmt = q.get("format"), lang = q.get("language"), cat = q.get("category");
  const max = Number(q.get("maxPrice"));
  let list = s.products.filter(
    (p) =>
      words.every((w) => p._s!.includes(w)) &&
      (fmt === "vinilo" || fmt === "cd" ? p.format === fmt : true) &&
      (lang === "es" || lang === "en" ? p.language === lang : true) &&
      (cat ? p.category === cat : true) &&
      (q.get("available") !== "0" ? p.stock > 0 : true) &&
      (q.get("featured") === "1" ? p.featured === 1 : true) &&
      (Number.isFinite(max) && max > 0 ? p.price <= max : true),
  );
  const by = (a: Item, b: Item) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title);
  const sort = q.get("sort") || "featured";
  list = [...list].sort(
    sort === "price_asc" ? (a, b) => a.price - b.price
    : sort === "price_desc" ? (a, b) => b.price - a.price
    : sort === "artist" ? by
    : (a, b) => b.featured - a.featured || Number(!!b.image) - Number(!!a.image) || by(a, b),
  );
  const limit = Math.min(Math.max(Math.floor(Number(q.get("limit")) || 24), 1), 48);
  const page = Math.max(Math.floor(Number(q.get("page")) || 1), 1);
  return {
    products: list.slice((page - 1) * limit, page * limit).map(strip),
    total: list.length,
    page,
    limit,
    degraded: true,
  };
}

export async function fallbackProduct(assets: Fetcher, origin: string, key: string) {
  const s = await loadSnapshot(assets, origin);
  const p = s.products.find((x) => x.id === key || x.slug === key);
  return p ? strip(p) : null;
}

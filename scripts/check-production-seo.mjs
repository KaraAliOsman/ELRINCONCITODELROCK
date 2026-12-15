// Checks the public SEO setup of the live store. Read-only: only GET/HEAD
// requests, plus one POST to a page URL on www that must be redirected (308)
// before the Worker does anything with it.
// Usage: node scripts/check-production-seo.mjs [https://el-rinconcito-del-rock.cl]
import assert from "node:assert/strict";

const site = new URL(process.argv[2] || "https://el-rinconcito-del-rock.cl");
const origin = site.origin;
const www = `${site.protocol}//www.${site.host}`;
let passed = 0,
  failed = 0;
async function check(label, fn) {
  try {
    await fn();
    passed++;
    console.log("OK   " + label);
  } catch (e) {
    failed++;
    console.log("FAIL " + label + "\n     " + (e?.message || e));
  }
}
const get = (url, init = {}) =>
  fetch(url, {
    redirect: "manual",
    headers: { "User-Agent": "rinconcito-seo-check" },
    ...init,
  });
const head = (html, re) => html.match(re)?.[1] ?? null;
const canonicalOf = (html) =>
  head(html, /<link rel="canonical" href="([^"]+)"/);
const robotsOf = (html) => head(html, /<meta name="robots" content="([^"]+)"/);

let sitemapUrls = [];
await check("robots.txt usa la dirección sin www", async () => {
  const r = await get(origin + "/robots.txt");
  assert.equal(r.status, 200);
  const text = await r.text();
  assert.match(text, /^User-agent: \*$/m);
  assert.ok(text.includes(`Sitemap: ${origin}/sitemap.xml`), text);
  assert.ok(!text.includes("www."), "robots.txt no debe mencionar www");
  for (const path of ["/admin", "/api/", "/pedido/"])
    assert.ok(text.includes("Disallow: " + path), "Falta Disallow " + path);
});
await check("sitemap.xml solo tiene URLs canónicas sin www", async () => {
  const r = await get(origin + "/sitemap.xml");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") || "", /xml/);
  const xml = await r.text();
  sitemapUrls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.ok(sitemapUrls.length > 10, "Muy pocas URLs: " + sitemapUrls.length);
  for (const u of sitemapUrls) {
    assert.ok(u.startsWith(origin + "/"), "URL fuera del dominio: " + u);
    assert.ok(!u.includes("?"), "URL con parámetros: " + u);
  }
  assert.ok(sitemapUrls.includes(origin + "/"));
  assert.ok(sitemapUrls.includes(origin + "/tienda"));
  assert.ok(sitemapUrls.some((u) => u.startsWith(origin + "/disco/")));
  assert.equal(new Set(sitemapUrls).size, sitemapUrls.length, "URLs repetidas");
  assert.match(xml, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);
});
await check("www redirige con 301 conservando ruta y parámetros", async () => {
  for (const path of ["/", "/tienda?format=vinilo&sort=price", "/robots.txt"]) {
    for (const method of ["GET", "HEAD"]) {
      const r = await get(www + path, { method });
      assert.equal(r.status, 301, `${method} ${path}`);
      assert.equal(r.headers.get("location"), origin + path);
    }
  }
});
await check("www redirige con 308 los demás métodos", async () => {
  const r = await get(www + "/nosotros", { method: "POST", body: "" });
  assert.equal(r.status, 308);
  assert.equal(r.headers.get("location"), origin + "/nosotros");
});
const pages = [
  "/",
  "/tienda",
  "/nosotros",
  "/ayuda",
  "/privacidad",
  "/condiciones",
];
const titles = new Map();
await check(
  "Páginas públicas: canonical, og:url, título y descripción",
  async () => {
    const product = sitemapUrls.find((u) => u.includes("/disco/"));
    for (const url of [...pages.map((p) => origin + p), product].filter(
      Boolean,
    )) {
      const r = await get(url);
      assert.equal(r.status, 200, url);
      const html = await r.text();
      const expected = url === origin + "/" ? origin + "/" : url;
      assert.equal(canonicalOf(html), expected, "canonical de " + url);
      assert.equal(
        head(html, /<meta property="og:url" content="([^"]+)"/),
        expected,
        "og:url de " + url,
      );
      assert.equal(robotsOf(html), null, "no debe tener noindex: " + url);
      const title = head(html, /<title>([^<]+)<\/title>/) || "";
      const description =
        head(html, /<meta name="description" content="([^"]+)"/) || "";
      assert.ok(
        title.length >= 25 && title.length <= 70,
        `título (${title.length}): ${title}`,
      );
      assert.ok(
        description.length >= 70 && description.length <= 170,
        `descripción (${description.length}): ${description}`,
      );
      assert.ok(!titles.has(title), "título repetido: " + title);
      titles.set(title, url);
    }
  },
);
await check(
  "Catálogo con filtros, orden o búsqueda: noindex,follow",
  async () => {
    for (const query of ["?format=vinilo", "?q=metallica", "?sort=price"]) {
      const html = await (await get(origin + "/tienda" + query)).text();
      assert.equal(robotsOf(html), "noindex,follow", query);
      assert.equal(canonicalOf(html), null, "sin canonical en " + query);
    }
  },
);
await check("Portada con enlaces rastreables sin JavaScript", async () => {
  const html = await (await get(origin + "/")).text();
  assert.ok((html.match(/href="\/disco\/[a-z0-9-]+"/g) || []).length >= 4);
  assert.ok(html.includes('href="/tienda'));
});
await check("Datos estructurados de la tienda", async () => {
  const html = await (await get(origin + "/")).text();
  const data = JSON.parse(
    head(html, /<script type="application\/ld\+json">([\s\S]*?)<\/script>/),
  );
  const graph = data["@graph"] || [data];
  const store = graph.find((n) => n["@type"] === "MusicStore");
  const website = graph.find((n) => n["@type"] === "WebSite");
  assert.ok(store?.openingHoursSpecification?.length >= 2);
  assert.equal(store.url, origin + "/");
  assert.ok(website?.name);
});

console.log(`\n${passed} comprobaciones correctas, ${failed} con error.`);
if (failed) process.exitCode = 1;

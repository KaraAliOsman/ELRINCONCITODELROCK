// Search-engine helpers for the Worker. No Worker-only imports, so
// scripts/test-store.mjs can import this file directly.
import { displayTitle, formatLabel, type Product } from "../src/types.ts";
import {
  PAGE_META,
  STORE,
  productDescription,
  productTitle,
} from "../src/seo.ts";

export const PUBLIC_PAGES = [
  "/",
  "/tienda",
  "/nosotros",
  "/ayuda",
  "/privacidad",
  "/condiciones",
];

export const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

/**
 * One address: www.<site> answers with a permanent redirect to <site>,
 * keeping path and query (301 for GET/HEAD, 308 for other methods).
 * /api/ is never redirected, so a Mercado Pago notification or a browser
 * tab that started on www keeps working.
 */
export function wwwRedirect(url: URL, method: string, siteUrl: string) {
  const site = new URL(siteUrl);
  if (url.hostname !== "www." + site.hostname) return null;
  if (url.pathname.startsWith("/api/")) return null;
  const status = method === "GET" || method === "HEAD" ? 301 : 308;
  return new Response(null, {
    status,
    headers: {
      Location: site.origin + url.pathname + url.search,
      "Cache-Control": "public,max-age=86400",
    },
  });
}

/** Path without a trailing slash (except the home page). */
export function cleanPath(path: string) {
  return path.length > 1 ? path.replace(/\/+$/, "") || "/" : path;
}

export function robotsTxt(siteUrl: string) {
  return [
    "User-agent: *",
    "Allow: /",
    "Disallow: /admin",
    "Disallow: /api/",
    "Disallow: /pedido/",
    `Sitemap: ${siteUrl}/sitemap.xml`,
    "",
  ].join("\n");
}

export function sitemapXml(
  siteUrl: string,
  products: { slug: string; updated_at: string }[],
) {
  const day = (iso: string) =>
    /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : "";
  const catalogue = products.reduce((max, p) => {
    const d = day(p.updated_at);
    return d > max ? d : max;
  }, "");
  const entry = (path: string, lastmod = "") =>
    `<url><loc>${escapeHtml(siteUrl + path)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`;
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    PUBLIC_PAGES.map((p) =>
      entry(p, p === "/" || p === "/tienda" ? catalogue : ""),
    ).join("") +
    products.map((p) => entry("/disco/" + p.slug, day(p.updated_at))).join("") +
    "</urlset>\n"
  );
}

export type StoreInfo = { name: string; instagram: string };

/** MusicStore + WebSite, with the facts documented for the store. */
export function storeSchema(siteUrl: string, store: StoreInfo) {
  const days = [
    "https://schema.org/Monday",
    "https://schema.org/Tuesday",
    "https://schema.org/Wednesday",
    "https://schema.org/Thursday",
    "https://schema.org/Friday",
    "https://schema.org/Saturday",
  ];
  // Sunday is closed: per schema.org, days without hours are closed days.
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "MusicStore",
        "@id": siteUrl + "/#tienda",
        name: store.name,
        url: siteUrl + "/",
        logo: siteUrl + "/assets/logo.jpg",
        image: [siteUrl + "/social-cover.png", siteUrl + "/assets/logo.jpg"],
        description: PAGE_META["/"].description,
        address: {
          "@type": "PostalAddress",
          streetAddress: "Freire 1119",
          addressLocality: "Concepción",
          addressRegion: "Biobío",
          addressCountry: "CL",
        },
        openingHoursSpecification: [
          {
            "@type": "OpeningHoursSpecification",
            dayOfWeek: days,
            opens: "11:00",
            closes: "13:00",
          },
          {
            "@type": "OpeningHoursSpecification",
            dayOfWeek: days,
            opens: "13:40",
            closes: "18:30",
          },
        ],
        areaServed: { "@type": "Country", name: "Chile" },
        currenciesAccepted: "CLP",
        sameAs: [store.instagram],
      },
      {
        "@type": "WebSite",
        "@id": siteUrl + "/#sitio",
        url: siteUrl + "/",
        name: store.name,
        inLanguage: "es-CL",
        publisher: { "@id": siteUrl + "/#tienda" },
      },
    ],
  };
}

export type PageSeo = {
  title: string;
  description: string;
  /** Absent for pages that must not be indexed. */
  canonical: string | null;
  robots: string | null;
  ogUrl: string;
};

/**
 * Metadata for a page. The catalogue with filters, order, search or page
 * number gets "noindex,follow" (and no canonical): those lists change with
 * every parameter, so Google is asked not to index them but still follows
 * their links to the product pages.
 */
export function pageSeo(
  siteUrl: string,
  url: URL,
  product?: Product | null,
): PageSeo {
  const path = cleanPath(url.pathname);
  const meta = PAGE_META[path] || PAGE_META["/"];
  const self = siteUrl + (path === "/" ? "/" : path);
  if (product)
    return {
      title: productTitle(product),
      description: productDescription(product),
      canonical: self,
      robots: null,
      ogUrl: self,
    };
  if (path === "/tienda" && url.search.length > 1)
    return {
      ...meta,
      canonical: null,
      robots: "noindex,follow",
      ogUrl: siteUrl + "/tienda",
    };
  if (
    path === "/favoritos" ||
    path.startsWith("/admin") ||
    path.startsWith("/pedido/")
  )
    return {
      ...meta,
      canonical: null,
      robots: "noindex,nofollow",
      ogUrl: self,
    };
  return { ...meta, canonical: self, robots: null, ogUrl: self };
}

export function headTags(
  seo: PageSeo,
  image: string,
  schema: unknown,
  preloadImage = "",
) {
  const e = escapeHtml;
  return [
    `<meta name="description" content="${e(seo.description)}">`,
    seo.canonical ? `<link rel="canonical" href="${e(seo.canonical)}">` : "",
    `<meta property="og:site_name" content="${e(STORE)}">`,
    `<meta property="og:locale" content="es_CL">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:title" content="${e(seo.title)}">`,
    `<meta property="og:description" content="${e(seo.description)}">`,
    `<meta property="og:image" content="${e(image)}">`,
    image.endsWith("/social-cover.png")
      ? `<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${e(STORE + ": vinilos y CDs en Concepción")}">`
      : "",
    `<meta property="og:url" content="${e(seo.ogUrl)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    preloadImage
      ? `<link rel="preload" as="image" href="${e(preloadImage)}" fetchpriority="high">`
      : "",
    `<script type="application/ld+json">${JSON.stringify(schema).replaceAll("<", "\\u003c")}</script>`,
  ].join("");
}

type Link = Pick<Product, "slug" | "artist" | "title" | "content">;
const discLink = (p: Link) =>
  `<li><a href="/disco/${escapeHtml(p.slug)}">${escapeHtml(displayTitle(p.artist))} – ${escapeHtml(displayTitle(p.title))} (${escapeHtml(formatLabel(p))})</a></li>`;

/** Plain links shown before JavaScript runs (and to crawlers without it). */
export function crawlLinks(opts: {
  heading: string;
  products: Link[];
  categories: string[];
  next?: string;
  previous?: string;
}) {
  const e = escapeHtml;
  const cats = [
    `<li><a href="/tienda">Todo el catálogo</a></li>`,
    `<li><a href="/tienda?format=vinilo">Vinilos</a></li>`,
    `<li><a href="/tienda?format=cd">CDs</a></li>`,
    ...opts.categories.map(
      (c) =>
        `<li><a href="/tienda?category=${encodeURIComponent(c)}">${e(c)}</a></li>`,
    ),
  ].join("");
  const pager = [
    opts.previous ? `<a href="${e(opts.previous)}">Página anterior</a>` : "",
    opts.next ? `<a href="${e(opts.next)}">Página siguiente</a>` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    `<nav class="ssr-links" aria-label="Catálogo">` +
    (opts.products.length
      ? `<h2>${e(opts.heading)}</h2><ul>${opts.products.map(discLink).join("")}</ul>`
      : "") +
    (pager ? `<p>${pager}</p>` : "") +
    `<h2>Categorías</h2><ul>${cats}</ul>` +
    `<p><a href="/nosotros">La tienda</a> · <a href="/ayuda">Ayuda</a> · <a href="/condiciones">Condiciones</a> · <a href="/privacidad">Privacidad</a></p>` +
    `</nav>`
  );
}

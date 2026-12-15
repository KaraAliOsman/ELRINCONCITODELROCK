// Mobile Lighthouse summary: runs each URL several times and prints the median.
// Usage: node scripts/lighthouse-summary.mjs [--runs 3] <url> [<url> ...]
// Uses LIGHTHOUSE_BIN when set, otherwise `npx lighthouse@12`.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
let runs = 3;
const urls = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--runs") runs = Math.max(1, Number(args[++i]) || 1);
  else urls.push(args[i]);
}
if (!urls.length) throw new Error("Give at least one URL.");

const bin = process.env.LIGHTHOUSE_BIN;
const dir = mkdtempSync(path.join(tmpdir(), "lighthouse-"));
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
const chromeFlags = "--headless=new --no-sandbox --disable-dev-shm-usage";
const rows = [];
try {
  for (const url of urls) {
    const reports = [];
    for (let run = 0; run < runs; run++) {
      const out = path.join(dir, `report-${rows.length}-${run}.json`);
      const lighthouseArgs = [
        url,
        "--quiet",
        "--output=json",
        `--output-path=${out}`,
        `--chrome-flags=${chromeFlags}`,
        "--only-categories=performance,seo,accessibility,best-practices",
      ];
      const result = bin
        ? spawnSync(bin, lighthouseArgs, { encoding: "utf8" })
        : spawnSync("npx", ["--yes", "lighthouse@12", ...lighthouseArgs], {
            encoding: "utf8",
          });
      if (result.status !== 0) {
        process.stderr.write(result.stderr || "");
        throw new Error(`Lighthouse failed for ${url}`);
      }
      reports.push(JSON.parse(readFileSync(out, "utf8")));
    }
    const pick = (fn) => median(reports.map(fn));
    const audit = (r, id) => r.audits[id]?.numericValue ?? NaN;
    const score = (r, id) => Math.round((r.categories[id]?.score ?? 0) * 100);
    const byPerformance = [...reports].sort(
      (a, b) => score(a, "performance") - score(b, "performance"),
    );
    const middle = byPerformance[Math.floor(byPerformance.length / 2)];
    const weak = Object.values(middle.audits)
      .filter(
        (a) =>
          a.score !== null &&
          a.score < 0.9 &&
          ["metric", "binary", "numeric"].includes(a.scoreDisplayMode) &&
          ![
            "first-contentful-paint",
            "largest-contentful-paint",
            "total-blocking-time",
            "cumulative-layout-shift",
            "speed-index",
            "interactive",
          ].includes(a.id),
      )
      .map((a) => `${a.id}${a.displayValue ? ` (${a.displayValue})` : ""}`);
    const problems = ["errors-in-console", "inspector-issues"]
      .flatMap((id) =>
        (middle.audits[id]?.details?.items || []).map(
          (item) =>
            `${id}: ${String(item.description || item.issueType || item.source || "").slice(0, 160)} ${item.sourceLocation?.url || item.url || ""}`,
        ),
      )
      .slice(0, 6);
    rows.push({
      url,
      problems,
      performance: pick((r) => score(r, "performance")),
      seo: pick((r) => score(r, "seo")),
      accessibility: pick((r) => score(r, "accessibility")),
      bestPractices: pick((r) => score(r, "best-practices")),
      fcp: pick((r) => audit(r, "first-contentful-paint")),
      lcp: pick((r) => audit(r, "largest-contentful-paint")),
      tbt: pick((r) => audit(r, "total-blocking-time")),
      cls: pick((r) => audit(r, "cumulative-layout-shift")),
      si: pick((r) => audit(r, "speed-index")),
      lcpElement:
        middle.audits["largest-contentful-paint-element"]?.details?.items?.[0]
          ?.items?.[0]?.node?.snippet || "",
      weak,
    });
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
const s = (ms) => (ms / 1000).toFixed(1) + " s";
console.log(`Lighthouse móvil (mediana de ${runs} ejecuciones)`);
for (const r of rows) {
  console.log(
    `\n${r.url}\n  Rendimiento ${r.performance} · SEO ${r.seo} · Accesibilidad ${r.accessibility} · Buenas prácticas ${r.bestPractices}\n  FCP ${s(r.fcp)} · LCP ${s(r.lcp)} · TBT ${Math.round(r.tbt)} ms · CLS ${r.cls.toFixed(3)} · Speed Index ${s(r.si)}\n  Elemento LCP: ${r.lcpElement.slice(0, 160)}\n  Por mejorar: ${r.weak.join(", ") || "nada destacado"}${r.problems.length ? "\n  Detalle: " + r.problems.join("\n          ") : ""}`,
  );
}
console.log("\nLIGHTHOUSE_JSON " + JSON.stringify(rows));

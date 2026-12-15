// Tests for the panel assistant against the LOCAL Worker, with a mock of the
// OpenRouter API (no key, no quota). The Worker must run with
//   OPENROUTER_API_KEY=<anything>  OPENROUTER_BASE=http://127.0.0.1:<MOCK_AI_PORT>
// scripts/ci-verify.mjs sets this up (npm run test:ci).
import http from "node:http";
import { execFileSync } from "node:child_process";

const BASE = process.env.BASE_URL || "http://127.0.0.1:8787";
if (!["127.0.0.1", "localhost"].includes(new URL(BASE).hostname))
  throw new Error("Solo contra el Worker local.");
const PORT = Number(process.env.MOCK_AI_PORT || 8791);
const PASSWORD = process.env.ADMIN_PASSWORD || "";
if (!PASSWORD) throw new Error("Falta ADMIN_PASSWORD.");

// ── Mock OpenRouter: scripted by the last user message ───────────────────
const seen = [];
let script = () => ({ content: "hola" });
const mock = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const body = JSON.parse(raw || "{}");
    seen.push(body);
    const reply = script(body);
    res.writeHead(reply.status || 200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify(
        reply.status
          ? { error: { message: "rate limited", code: reply.status } }
          : {
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: reply.content ?? "",
                    ...(reply.tool ? { tool_calls: [{ id: "c1", type: "function", function: { name: reply.tool, arguments: JSON.stringify(reply.args || {}) } }] } : {}),
                  },
                },
              ],
            },
      ),
    );
  });
});
await new Promise((r) => mock.listen(PORT, "127.0.0.1", r));
const lastTool = (b) => [...b.messages].reverse().find((m) => m.role === "tool");
const afterTool = (b) => b.messages.at(-1)?.role === "tool";

let passed = 0,
  failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  ✓ " + name);
  } catch (e) {
    failed++;
    console.log("  ✗ " + name + "\n      " + (e?.message || e));
  }
}
const assert = (ok, msg) => {
  if (!ok) throw new Error(msg);
};
let cookie = "";
async function call(path, body, auth = true) {
  const r = await fetch(BASE + path, {
    method: body ? "POST" : "GET",
    headers: { Origin: BASE, "Content-Type": "application/json", ...(auth && cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = r.headers.get("set-cookie");
  if (set?.startsWith("rdr_session=")) cookie = set.split(";")[0];
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
const ask = (text) => call("/api/admin/assistant", { messages: [{ role: "user", content: text }] });

console.log(`\nAsistente del panel (OpenRouter simulado) contra ${BASE}\n`);
try {
  execFileSync(
    process.execPath,
    ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "rinconcito-db", "--local", "--command", "DELETE FROM rate_limits"],
    { stdio: "ignore", windowsHide: true },
  );
  await test("sin sesión el asistente no responde", async () => {
    const r = await call("/api/admin/assistant", { messages: [{ role: "user", content: "hola" }] }, false);
    assert(r.status === 401, "respondió " + r.status);
  });
  assert((await call("/api/admin/login", { password: PASSWORD })).status === 200, "login");
  const disc = (await call("/api/admin/products?limit=1&q=metallica")).data.products[0];
  assert(disc, "no hay disco de prueba");

  await test("consulta: ejecuta la búsqueda en el servidor con datos reales", async () => {
    script = (b) => (afterTool(b) ? { content: "Encontré discos." } : { tool: "buscar_discos", args: { texto: "metallica" } });
    const r = await ask("¿qué tengo de metallica?");
    assert(r.status === 200 && r.data.reply === "Encontré discos.", JSON.stringify(r.data));
    const result = JSON.parse(lastTool(seen.at(-1)).content);
    assert(result.discos.some((d) => d.id === disc.id), "la herramienta no devolvió el inventario");
    assert(seen.at(-1).model === "openrouter/free" || seen.at(-1).model, "sin modelo");
  });
  await test("el prompt dice que los cambios necesitan confirmación", async () => {
    assert(/SOLO PROPONEN/.test(seen.at(-1).messages[0].content), "falta la regla");
  });
  let proposal;
  await test("un cambio de precio vuelve como propuesta y NO se aplica solo", async () => {
    script = (b) => (afterTool(b) ? { content: "Listo para confirmar." } : { tool: "cambiar_precio", args: { id: disc.id, precio: disc.price + 1000 } });
    const r = await ask("sube mil pesos");
    proposal = r.data.actions?.[0];
    assert(proposal?.type === "precio" && proposal.price === disc.price + 1000, JSON.stringify(r.data));
    const now = (await call("/api/admin/products?limit=1&q=" + encodeURIComponent(disc.id))).data.products[0];
    assert(now.price === disc.price, "el precio cambió sin confirmar");
  });
  await test("confirmar aplica el precio", async () => {
    const r = await call("/api/admin/assistant/apply", { action: { type: "precio", productId: disc.id, price: proposal.price } });
    const now = (await call("/api/admin/products?limit=1&q=" + encodeURIComponent(disc.id))).data.products[0];
    assert(r.status === 200 && now.price === disc.price + 1000, JSON.stringify(r.data));
    await call("/api/admin/assistant/apply", { action: { type: "precio", productId: disc.id, price: disc.price } });
  });
  await test("cambiar stock deja registro en el historial del disco", async () => {
    const r = await call("/api/admin/assistant/apply", { action: { type: "stock", productId: disc.id, stock: disc.stock + 2 } });
    const moves = (await call(`/api/admin/products/${disc.id}/movements`)).data.movements;
    assert(r.status === 200 && moves[0].reason === "Asistente: ajuste" && moves[0].delta === 2, JSON.stringify(moves[0]));
    await call("/api/admin/assistant/apply", { action: { type: "stock", productId: disc.id, stock: disc.stock } });
  });
  await test("confirmar re-valida: precio inválido, disco inexistente, datos faltantes", async () => {
    const bad = await call("/api/admin/assistant/apply", { action: { type: "precio", productId: disc.id, price: -5 } });
    const missing = await call("/api/admin/assistant/apply", { action: { type: "precio", productId: "no-existe", price: 1000 } });
    const empty = await call("/api/admin/assistant/apply", { action: { type: "crear", nuevo: { artist: "X" } } });
    assert(bad.status === 400 && missing.status === 404 && empty.status === 400, [bad.status, missing.status, empty.status].join(","));
  });
  await test("una propuesta con id inventado no genera tarjeta", async () => {
    script = (b) => (afterTool(b) ? { content: "No lo encontré." } : { tool: "cambiar_precio", args: { id: "id-inventado", precio: 1000 } });
    const r = await ask("cambia el precio de algo");
    assert(r.data.actions.length === 0 && /no existe/i.test(lastTool(seen.at(-1)).content), JSON.stringify(r.data));
  });
  await test("'eliminar' oculta el disco de la web y se puede volver a mostrar", async () => {
    const hide = await call("/api/admin/assistant/apply", { action: { type: "ocultar", productId: disc.id } });
    const pub = await fetch(`${BASE}/api/products/${disc.id}`);
    const show = await call("/api/admin/assistant/apply", { action: { type: "mostrar", productId: disc.id } });
    const back = await fetch(`${BASE}/api/products/${disc.id}`);
    assert(hide.status === 200 && pub.status === 404 && show.status === 200 && back.status === 200, [hide.status, pub.status, show.status, back.status].join(","));
  });
  await test("crear disco nuevo con confirmación", async () => {
    const r = await call("/api/admin/assistant/apply", {
      action: { type: "crear", nuevo: { artist: "PRUEBA ASISTENTE", title: "DISCO DE PRUEBA", format: "cd", content: "1 CD", language: "es", price: 9990, stock: 0 } },
    });
    const found = (await call("/api/admin/products?limit=5&q=prueba%20asistente")).data.products;
    assert(r.status === 200 && found.length >= 1, JSON.stringify(r.data));
    for (const p of found)
      await call("/api/admin/assistant/apply", { action: { type: "ocultar", productId: p.id } });
  });
  await test("si el modelo no escribe respuesta, se pide un resumen sin herramientas", async () => {
    script = (b) =>
      b.tool_choice === "none"
        ? { content: "Resumen final." }
        : afterTool(b)
          ? { content: "" }
          : { tool: "resumen_inventario" };
    const r = await ask("¿cómo está el inventario?");
    assert(r.data.reply === "Resumen final.", JSON.stringify(r.data));
  });
  await test("límite del modelo gratuito: mensaje claro", async () => {
    script = () => ({ status: 429 });
    const r = await ask("hola");
    assert(r.status === 429 && /límite/.test(r.data.error), JSON.stringify(r.data));
  });
} finally {
  mock.close();
}
console.log(`\n${passed} correctas, ${failed} fallidas`);
process.exit(failed ? 1 : 0);

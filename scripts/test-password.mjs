// Admin password change against the LOCAL Worker. Restores the original
// state at the end (removes the stored hash, so ADMIN_PASSWORD applies again).
import { execFileSync } from "node:child_process";

const BASE = process.env.BASE_URL || "http://127.0.0.1:8787";
if (!["127.0.0.1", "localhost"].includes(new URL(BASE).hostname)) throw new Error("Solo local.");
const PASSWORD = process.env.ADMIN_PASSWORD;
if (!PASSWORD) throw new Error("Falta ADMIN_PASSWORD.");
const sql = (q) =>
  execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "rinconcito-db", "--local", "--command", q], { stdio: "ignore", windowsHide: true });

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log("  ✓ " + name); }
  catch (e) { failed++; console.log("  ✗ " + name + "\n      " + e.message); }
}
const assert = (ok, m) => { if (!ok) throw new Error(m); };
async function call(path, body, cookie = "") {
  const r = await fetch(BASE + path, {
    method: body ? "POST" : "GET",
    headers: { Origin: BASE, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = r.headers.get("set-cookie");
  return { status: r.status, data: await r.json().catch(() => ({})), cookie: set?.startsWith("rdr_session=") ? set.split(";")[0] : "" };
}
const login = async (password) => (await call("/api/admin/login", { password })).cookie;

console.log(`\nCambio de contraseña del panel contra ${BASE}\n`);
sql("DELETE FROM rate_limits; DELETE FROM settings WHERE key='admin_auth'");
const NEW = "nueva-clave-de-prueba-" + Date.now();
try {
  const a = await login(PASSWORD), b = await login(PASSWORD);
  await test("sin sesión no se puede cambiar", async () => {
    const r = await call("/api/admin/password", { current: PASSWORD, next: NEW });
    assert(r.status === 401, "respondió " + r.status);
  });
  await test("exige la contraseña actual correcta", async () => {
    const r = await call("/api/admin/password", { current: "incorrecta", next: NEW }, a);
    assert(r.status === 400, "respondió " + r.status);
  });
  await test("exige al menos 10 caracteres", async () => {
    const r = await call("/api/admin/password", { current: PASSWORD, next: "corta" }, a);
    assert(r.status === 400, "respondió " + r.status);
  });
  let kept = "";
  await test("cambia la contraseña, mantiene esta sesión y cierra las otras", async () => {
    const r = await call("/api/admin/password", { current: PASSWORD, next: NEW }, a);
    kept = r.cookie;
    assert(r.status === 200 && kept, JSON.stringify(r.data));
    assert((await call("/api/admin/session", null, kept)).status === 200, "se cerró la sesión actual");
    assert((await call("/api/admin/session", null, b)).status === 401, "la otra sesión sigue abierta");
  });
  await test("la contraseña anterior ya no entra y la nueva sí", async () => {
    assert((await call("/api/admin/login", { password: PASSWORD })).status === 401, "la anterior todavía entra");
    assert(await login(NEW), "la nueva no entra");
  });
  await test("se guarda cifrada, nunca en texto", async () => {
    const out = execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "rinconcito-db", "--local", "--json", "--command", "SELECT value FROM settings WHERE key='admin_auth'"], { windowsHide: true }).toString();
    assert(!out.includes(NEW) && /"iter\\?":\s*100000/.test(out), "formato inesperado");
  });
} finally {
  sql("DELETE FROM settings WHERE key='admin_auth'; DELETE FROM rate_limits");
}
console.log(`\n${passed} correctas, ${failed} fallidas`);
process.exit(failed ? 1 : 0);

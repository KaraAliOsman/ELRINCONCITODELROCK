// End-to-end tests for online payments (Mercado Pago) against the LOCAL Worker.
//
// A small mock of the Mercado Pago API runs inside this script, so every case
// (approved, rejected, wrong amount, refund, late payment…) is deterministic and
// no real money or credentials are involved. The Worker must run with:
//
//   MP_ACCESS_TOKEN=<any value of 21+ characters>
//   MP_WEBHOOK_SECRET=<same as below>
//   MP_API_BASE=http://127.0.0.1:<MOCK_MP_PORT>
//
//   BASE_URL=http://127.0.0.1:8787 MP_WEBHOOK_SECRET=... MOCK_MP_PORT=8790 \
//   ADMIN_PASSWORD=... node scripts/test-payments.mjs
//
// scripts/ci-verify.mjs sets all of this up automatically (npm run test:ci).
import crypto from "node:crypto";
import http from "node:http";
import { execFileSync } from "node:child_process";

const BASE = process.env.BASE_URL || process.env.TEST_URL || "http://127.0.0.1:8787";
const host = new URL(BASE).hostname;
if (!["127.0.0.1", "localhost", "[::1]"].includes(host))
  throw new Error("Estas pruebas solo corren contra el Worker local.");
const SECRET = process.env.MP_WEBHOOK_SECRET || "";
const PORT = Number(process.env.MOCK_MP_PORT || 8790);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
if (!SECRET) throw new Error("Falta MP_WEBHOOK_SECRET.");

// ── Mock Mercado Pago API ────────────────────────────────────────────────
const payments = new Map();
const preferences = [];
let nextPayment = 9000000000000 + (Date.now() % 1000000000) * 1000;
const mock = http.createServer((req, res) => {
  const url = new URL(req.url, "http://mock");
  const send = (status, data) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  if (!/^Bearer .{21,}$/.test(req.headers.authorization || ""))
    return send(401, { message: "invalid access token" });
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    if (req.method === "POST" && url.pathname === "/checkout/preferences") {
      const body = JSON.parse(raw);
      const id = "pref-" + (preferences.length + 1);
      preferences.push({ id, body, idempotency: req.headers["x-idempotency-key"] });
      return send(201, {
        id,
        init_point: `https://www.mercadopago.cl/checkout/v1/redirect?pref_id=${id}`,
      });
    }
    const one = url.pathname.match(/^\/v1\/payments\/(\d+)$/);
    if (req.method === "GET" && one) {
      const p = payments.get(one[1]);
      return p ? send(200, p) : send(404, { message: "Payment not found" });
    }
    if (req.method === "GET" && url.pathname === "/v1/payments/search") {
      const ref = url.searchParams.get("external_reference");
      return send(200, {
        results: [...payments.values()].filter((p) => p.external_reference === ref),
      });
    }
    send(404, { message: "not found" });
  });
});
await new Promise((resolve) => mock.listen(PORT, "127.0.0.1", resolve));
function mockPayment(orderId, amount, status = "approved", currency = "CLP") {
  const id = String(nextPayment++);
  payments.set(id, {
    id: Number(id),
    status,
    status_detail: status === "approved" ? "accredited" : "cc_rejected_other_reason",
    external_reference: orderId,
    transaction_amount: amount,
    currency_id: currency,
    payment_type_id: "credit_card",
    payment_method_id: "master",
    date_approved: status === "approved" ? new Date().toISOString() : null,
    live_mode: false,
  });
  return id;
}

// ── Helpers ──────────────────────────────────────────────────────────────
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
function assert(ok, message) {
  if (!ok) throw new Error(message);
}
let cookie = "";
async function local(path, init = {}) {
  const r = await fetch(BASE + path, {
    ...init,
    headers: {
      Origin: BASE,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...init.headers,
    },
  });
  const set = r.headers.get("set-cookie");
  if (set?.startsWith("rdr_session=")) cookie = set.split(";")[0];
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data };
}
function signed(paymentId, secret = SECRET) {
  const ts = String(Date.now());
  const requestId = crypto.randomUUID();
  const manifest = `id:${paymentId};request-id:${requestId};ts:${ts};`;
  const v1 = crypto.createHmac("sha256", secret).update(manifest).digest("hex");
  return { "x-signature": `ts=${ts},v1=${v1}`, "x-request-id": requestId };
}
async function webhook(paymentId, headers = {}) {
  const r = await fetch(
    `${BASE}/api/payments/mercadopago/webhook?data.id=${paymentId}&type=payment`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ action: "payment.updated", type: "payment", data: { id: String(paymentId) } }),
    },
  );
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
let products = [];
async function newOrder(payment = "mercadopago", extra = {}) {
  const p = products.shift();
  assert(p, "No quedan productos con stock para probar.");
  const r = await local("/api/orders", {
    method: "POST",
    headers: { "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({
      items: [{ id: p.id, quantity: 1 }],
      name: "Prueba Pagos",
      email: "prueba-pagos@example.com",
      phone: "+56 9 1111 1111",
      delivery: "pickup",
      consent: true,
      payment,
      ...extra,
    }),
  });
  assert(r.status === 201, `Pedido no creado (${r.status}): ${JSON.stringify(r.data)}`);
  return { ...r.data, total: p.price, product: p };
}
const order = (o, sync = false) =>
  local(`/api/orders/${o.id}${sync ? "?sync=1" : ""}`, {
    headers: { Authorization: "Bearer " + o.token },
  });
const stockOf = async (id) => (await local("/api/products/" + id)).data.stock;

// ── Tests ────────────────────────────────────────────────────────────────
console.log(`\nPagos en línea (Mercado Pago simulado) contra ${BASE}\n`);
try {
  // Same local D1 as the Worker: start without leftover rate limits.
  execFileSync(
    process.execPath,
    ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "rinconcito-db", "--local", "--command", "DELETE FROM rate_limits; UPDATE settings SET value=json_set(value,'$.paymentMode','both') WHERE key='store'"],
    { stdio: "ignore", windowsHide: true },
  );
  for (let page = 1; products.length < 12 && page <= 40; page++)
    products.push(
      ...(
        await local(`/api/products?limit=48&sort=artist&page=${page}`)
      ).data.products.filter((p) => p.stock > 1 && p.price >= 1000),
    );

  await test("la tienda ofrece pago en línea y reserva", async () => {
    const r = await local("/api/store");
    assert(r.data.settings.onlinePayment === true, "onlinePayment no está activo");
    assert(r.data.settings.reservationPayment === true, "reservationPayment no está activo");
  });

  const a = await newOrder();
  await test("un pedido en línea aparta stock por 60 minutos", async () => {
    const r = await order(a);
    const minutes = (new Date(r.data.expires_at) - Date.now()) / 60000;
    assert(r.data.payment_method === "mercadopago", "payment_method incorrecto");
    assert(r.data.status === "pending" && r.data.payment_status === "unpaid", "estado inicial incorrecto");
    assert(minutes > 55 && minutes <= 60, "vence en " + minutes.toFixed(1) + " min");
    assert((await stockOf(a.product.id)) === a.product.stock - 1, "no descontó stock");
  });
  await test("iniciar el pago exige el token privado del pedido", async () => {
    const r = await local(`/api/orders/${a.id}/pay`, { method: "POST" });
    assert(r.status === 404, "respondió " + r.status);
    const bad = await local(`/api/orders/${a.id}/pay`, {
      method: "POST",
      headers: { Authorization: "Bearer " + "x".repeat(43) },
    });
    assert(bad.status === 404, "token falso respondió " + bad.status);
  });
  await test("iniciar el pago crea una preferencia correcta y devuelve el checkout", async () => {
    const r = await local(`/api/orders/${a.id}/pay`, {
      method: "POST",
      headers: { Authorization: "Bearer " + a.token },
    });
    assert(r.status === 200, `respondió ${r.status}: ${JSON.stringify(r.data)}`);
    assert(r.data.url.startsWith("https://www.mercadopago.cl/"), "URL inesperada: " + r.data.url);
    const pref = preferences.at(-1).body;
    const sum = pref.items.reduce((n, i) => n + i.unit_price * i.quantity, 0);
    assert(sum === a.total, `ítems suman ${sum}, total ${a.total}`);
    assert(pref.items.every((i) => i.currency_id === "CLP"), "moneda distinta de CLP");
    assert(pref.external_reference === a.id, "external_reference incorrecto");
    assert(pref.binary_mode === true, "binary_mode desactivado");
    assert(pref.expires === true, "la preferencia no vence");
    const closes = new Date(pref.expiration_date_to.replace("-00:00", "Z"));
    const o = await order(a);
    assert(closes < new Date(o.data.expires_at), "el checkout cierra después de la reserva");
    assert(pref.back_urls.success.endsWith(`/pedido/${a.id}?pago=aprobado`), "back_url incorrecta");
    assert(!JSON.stringify(pref).includes(a.token), "la preferencia expone el token privado");
    assert(preferences.at(-1).idempotency, "falta X-Idempotency-Key");
  });
  await test("una firma inválida no confirma un pago que la API no respalda", async () => {
    const id = mockPayment(a.id, a.total);
    payments.delete(id);
    const r = await webhook(id, signed(id, "otra-firma"));
    const o = await order(a);
    assert(r.status === 200 && r.data.ignored, JSON.stringify(r));
    assert(o.data.payment_status === "unpaid", "se marcó como pagado");
  });
  await test("un webhook de un pago inexistente se ignora", async () => {
    const r = await webhook("123", signed("123"));
    assert(r.status === 200 && r.data.ignored, JSON.stringify(r));
  });
  await test("un pago aprobado de OTRO pedido no confirma este", async () => {
    const id = mockPayment("pedido-que-no-existe", a.total);
    const r = await webhook(id, signed(id));
    const o = await order(a);
    assert(r.data.result === "unknown_order" && o.data.payment_status === "unpaid", JSON.stringify(r.data));
  });
  await test("un pago aprobado en otra moneda no confirma", async () => {
    const id = mockPayment(a.id, a.total, "approved", "USD");
    const r = await webhook(id, signed(id));
    const o = await order(a);
    assert(r.data.result === "mismatch" && o.data.payment_status === "unpaid", JSON.stringify(r.data));
  });
  await test("un pago aprobado por un monto menor no confirma", async () => {
    const id = mockPayment(a.id, a.total - 100);
    const r = await webhook(id, signed(id));
    const o = await order(a);
    assert(r.data.result === "mismatch" && o.data.payment_status === "unpaid", JSON.stringify(r.data));
  });
  await test("un pago rechazado deja el pedido sin pagar", async () => {
    const id = mockPayment(a.id, a.total, "rejected");
    const r = await webhook(id, signed(id));
    const o = await order(a);
    assert(r.data.result === "rejected" && o.data.payment_status === "unpaid", JSON.stringify(r.data));
  });
  let approved = "";
  await test("pago aprobado + webhook firmado confirma el pedido", async () => {
    approved = mockPayment(a.id, a.total);
    const r = await webhook(approved, signed(approved));
    assert(r.status === 200 && r.data.result === "paid", JSON.stringify(r.data));
    const o = await order(a);
    assert(o.data.payment_status === "paid" && o.data.status === "confirmed", JSON.stringify(o.data).slice(0, 200));
    assert(o.data.paid_at, "falta paid_at");
  });
  await test("repetir la notificación no duplica nada", async () => {
    const r = await webhook(approved, signed(approved));
    assert(r.data.result === "already_paid", JSON.stringify(r.data));
    assert((await stockOf(a.product.id)) === a.product.stock - 1, "el stock cambió");
  });
  await test("un pedido pagado no puede iniciar otro pago", async () => {
    const r = await local(`/api/orders/${a.id}/pay`, {
      method: "POST",
      headers: { Authorization: "Bearer " + a.token },
    });
    assert(r.status === 409, "respondió " + r.status);
  });
  await test("una notificación sin firma también se verifica contra la API", async () => {
    const b = await newOrder();
    const id = mockPayment(b.id, b.total);
    const r = await webhook(id);
    const o = await order(b);
    assert(r.data.result === "paid" && o.data.payment_status === "paid", JSON.stringify(r.data));
  });
  await test("al volver de Mercado Pago, ?sync=1 confirma aunque no llegue el webhook", async () => {
    const c = await newOrder();
    mockPayment(c.id, c.total);
    const before = await order(c);
    assert(before.data.payment_status === "unpaid", "se confirmó sin sincronizar");
    const o = await order(c, true);
    assert(o.data.payment_status === "paid" && o.data.status === "confirmed", JSON.stringify(o.data).slice(0, 200));
  });
  await test("un reembolso en Mercado Pago marca el pedido como reembolsado", async () => {
    payments.get(approved).status = "refunded";
    const r = await webhook(approved, signed(approved));
    const o = await order(a);
    assert(r.data.result === "refunded" && o.data.payment_status === "refunded", JSON.stringify(r.data));
  });
  await test("envío con costo a coordinar: se cobran solo los discos", async () => {
    const d = await newOrder("mercadopago", {
      delivery: "shipping",
      address: "Calle Falsa 123",
      city: "Concepción",
      region: "Biobío",
    });
    const r = await local(`/api/orders/${d.id}/pay`, {
      method: "POST",
      headers: { Authorization: "Bearer " + d.token },
    });
    assert(r.status === 200, "respondió " + r.status);
    const pref = preferences.at(-1).body;
    const sum = pref.items.reduce((n, i) => n + i.unit_price * i.quantity, 0);
    assert(sum === d.total, `cobra ${sum} en vez de ${d.total}`);
  });
  await test("reservar sin pagar en línea sigue funcionando", async () => {
    const e = await newOrder("reservation");
    const o = await order(e);
    assert(o.data.payment_method === "reservation" && o.data.status === "pending", JSON.stringify(o.data).slice(0, 200));
    const hours = (new Date(o.data.expires_at) - Date.now()) / 3600000;
    assert(hours > 1, "una reserva no debería durar solo " + hours.toFixed(2) + " h");
  });
  if (ADMIN_PASSWORD) {
    await test("pago aprobado tras cancelar: se registra, no toma stock y avisa", async () => {
      const login = await local("/api/admin/login", {
        method: "POST",
        body: JSON.stringify({ password: ADMIN_PASSWORD }),
      });
      assert(login.status === 200, "no se pudo iniciar sesión");
      const f = await newOrder();
      const cancel = await local("/api/admin/orders/" + f.id, {
        method: "PATCH",
        body: JSON.stringify({ status: "cancelled" }),
      });
      assert(cancel.status === 200, "no se pudo cancelar: " + JSON.stringify(cancel.data));
      const stock = await stockOf(f.product.id);
      const id = mockPayment(f.id, f.total);
      const r = await webhook(id, signed(id));
      assert(r.data.result === "late", JSON.stringify(r.data));
      const o = await local("/api/admin/orders/" + f.id);
      assert(o.data.status === "cancelled" && o.data.payment_status === "paid", "estado " + o.data.status + "/" + o.data.payment_status);
      assert(/reembolsar/.test(o.data.admin_notes), "sin nota para la tienda");
      assert(o.data.payments?.some((p) => p.id === id && p.status === "approved"), "no registró el pago: " + JSON.stringify(o.data.payments));
      assert((await stockOf(f.product.id)) === stock, "tomó stock de un pedido cancelado");
      const refund = await local("/api/admin/orders/" + f.id, {
        method: "PATCH",
        body: JSON.stringify({ status: "cancelled", payment_status: "refunded" }),
      });
      assert(refund.status === 200, "no se pudo registrar el reembolso: " + JSON.stringify(refund.data));
    });
    await test("el panel puede desactivar el pago en línea", async () => {
      const cfg = (await local("/api/admin/settings")).data;
      const put = (mode) =>
        local("/api/admin/settings", { method: "PUT", body: JSON.stringify({ ...cfg, paymentMode: mode }) });
      assert((await put("reservation")).status === 200, "no guardó");
      const off = await local("/api/store");
      const rejected = await local("/api/orders", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          items: [{ id: products[0].id, quantity: 1 }],
          name: "Prueba",
          email: "p@example.com",
          phone: "+56911111111",
          delivery: "pickup",
          consent: true,
          payment: "mercadopago",
        }),
      });
      assert((await put("both")).status === 200, "no restauró");
      assert(off.data.settings.onlinePayment === false, "siguió activo");
      assert(rejected.status === 400, "aceptó pago en línea desactivado");
    });
  } else console.log("  · (sin ADMIN_PASSWORD: se omiten pruebas del panel)");
} finally {
  mock.close();
}
console.log(`\n${passed} correctas, ${failed} fallidas`);
process.exit(failed ? 1 : 0);

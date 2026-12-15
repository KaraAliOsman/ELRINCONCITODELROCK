import {
  displayTitle,
  formatLabel,
  normal,
  IMPORT_BATCH_SIZE,
  type Product,
  type StoreSettings,
} from "../src/types";
import { timingSafeEqual } from "node:crypto";
import {
  cleanPath,
  crawlLinks,
  escapeHtml,
  headTags,
  pageSeo,
  robotsTxt,
  sitemapXml,
  storeSchema,
  wwwRedirect,
} from "./seo";
import { notifyOwner } from "./order-email";
import { AssistantError, applyAction, chat, type AssistantEnv } from "./assistant";
import { fallbackList, fallbackProduct, fallbackStore } from "./fallback";
import { SPOTLIGHT_IDS } from "../src/seo";
import {
  MpError,
  checkSignature,
  createPreference,
  getPayment,
  mpConfigured,
  notificationPaymentId,
  orderTotal,
  searchPayments,
  type MpEnv,
  type MpPayment,
} from "./mercadopago";

type AppEnv = Env &
  MpEnv &
  Omit<AssistantEnv, "DB"> & {
    ADMIN_PASSWORD: string;
    SESSION_SECRET: string;
    OWNER_EMAIL?: string;
    SITE_ORIGIN?: string;
    /** "off" disables the public edge cache (local tests). */
    EDGE_CACHE?: string;
    SIMULATE_D1_QUOTA?: string;
  };
/** Minutes a disc stays reserved while the buyer pays online. */
const ONLINE_HOLD_MINUTES = 60;
/** Online orders expire this long after expires_at, so a late webhook still lands. */
const ONLINE_GRACE = "-10 minutes";
type PaymentMode = "both" | "online" | "reservation";
function paymentOptions(env: AppEnv, cfg: StoreSettings) {
  const mode = (cfg.paymentMode as string) || "both";
  const online = mpConfigured(env) && mode !== "reservation";
  return { online, reservation: !online || mode !== "online" };
}
class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
const enc = new TextEncoder();
function likePattern(value: string) {
  let prefix = "",
    bytes = 0;
  for (const character of value.replace(/[%_]/g, "")) {
    const size = enc.encode(character).length;
    if (bytes + size > 48) break;
    prefix += character;
    bytes += size;
  }
  return "%" + prefix + "%";
}
const publicColumns =
  "id,slug,artist,title,format,content,language,category,price,stock,image,description,featured,active,version";
const barcodeColumns =
  ",COALESCE((SELECT code FROM product_barcodes WHERE product_id=products.id AND kind='internal'),'') AS barcode,COALESCE((SELECT code FROM product_barcodes WHERE product_id=products.id AND kind='retail'),'') AS retail_barcode";
const barcodeMatch =
  "code=? OR (kind='retail' AND substr('00000000000000'||code,-14)=?)";
const gtinKey = (code: string) =>
  /^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code) ? code.padStart(14, "0") : "";
const duplicateBarcode = (e: unknown) =>
  e instanceof Error &&
  (e.message.includes("product_barcodes.code") ||
    e.message.includes("product_barcodes_gtin"));
function retailBarcode(value: unknown) {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string")
    throw new HttpError(
      400,
      "El código debe ser texto para conservar sus ceros iniciales.",
    );
  const code = value.trim();
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code))
    throw new HttpError(
      400,
      "El código de fábrica debe ser un EAN o UPC de 8, 12, 13 o 14 dígitos.",
    );
  const digits = [...code].map(Number);
  const check = digits.pop()!;
  const sum = digits
    .reverse()
    .reduce((n, d, i) => n + d * (i % 2 === 0 ? 3 : 1), 0);
  if ((10 - (sum % 10)) % 10 !== check)
    throw new HttpError(
      400,
      "Revisa el EAN / UPC: su dígito de control no coincide.",
    );
  return code;
}
function text(v: unknown, max = 250) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}
function int(v: unknown, min: number, max: number) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max)
    throw new HttpError(400, "Revisa los valores numéricos.");
  return v;
}
async function body(req: Request) {
  if (!req.headers.get("Content-Type")?.startsWith("application/json"))
    throw new HttpError(415, "Usa el formato JSON.");
  if (Number(req.headers.get("Content-Length") || 0) > 65536)
    throw new HttpError(413, "La solicitud es demasiado grande.");
  const reader = req.body?.getReader();
  if (!reader) throw new HttpError(400, "Faltan los datos.");
  let length = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 65536) {
      await reader.cancel();
      throw new HttpError(413, "La solicitud es demasiado grande.");
    }
    chunks.push(value);
  }
  const combined = new Uint8Array(length);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.length;
  }
  try {
    const b = JSON.parse(new TextDecoder().decode(combined));
    if (!b || typeof b !== "object" || Array.isArray(b)) throw 0;
    return b as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Los datos no son válidos.");
  }
}
async function settings(env: AppEnv) {
  const row = await env.DB.prepare(
    "SELECT value FROM settings WHERE key='store'",
  ).first<{ value: string }>();
  if (!row) throw new Error("Missing store settings");
  return JSON.parse(row.value) as StoreSettings;
}
function sameOrigin(req: Request) {
  if (req.headers.get("Origin") !== new URL(req.url).origin)
    throw new HttpError(403, "La solicitud debe venir de esta tienda.");
}
const b64 = (data: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(data)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
function un64(s: string) {
  return Uint8Array.from(
    atob(s.replaceAll("-", "+").replaceAll("_", "/")),
    (c) => c.charCodeAt(0),
  );
}
async function hmacKey(secret: string) {
  return crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}
async function digest(s: string) {
  return b64(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}
// Admin password chosen from the panel: PBKDF2-SHA256 with a random salt,
// stored in settings. Until it is set, the ADMIN_PASSWORD secret is used.
// `v` grows on every change and is embedded in sessions, so a change signs
// out every other open session.
type AdminAuth = { salt: string; hash: string; iter: number; v: number };
const PBKDF2_ITER = 100000;
async function adminAuth(env: AppEnv) {
  const row = await env.DB.prepare(
    "SELECT value FROM settings WHERE key='admin_auth'",
  ).first<{ value: string }>();
  return row ? (JSON.parse(row.value) as AdminAuth) : null;
}
async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iter: number) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, key, 256),
  );
}
async function passwordMatches(env: AppEnv, password: string) {
  const auth = await adminAuth(env);
  if (auth) {
    const got = await pbkdf2(password, un64(auth.salt) as Uint8Array<ArrayBuffer>, auth.iter);
    const want = un64(auth.hash);
    return got.length === want.length && timingSafeEqual(got, want);
  }
  const [provided, expected] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(password)),
    crypto.subtle.digest("SHA-256", enc.encode(env.ADMIN_PASSWORD || crypto.randomUUID())),
  ]);
  return !!env.ADMIN_PASSWORD && timingSafeEqual(new Uint8Array(provided), new Uint8Array(expected));
}
async function sessionToken(env: AppEnv) {
  const payload = b64(
    enc.encode(
      JSON.stringify({
        exp: Date.now() + 8 * 3600000,
        nonce: crypto.randomUUID(),
        v: (await adminAuth(env))?.v || 0,
      }),
    ).buffer,
  );
  return (
    payload +
    "." +
    b64(
      await crypto.subtle.sign(
        "HMAC",
        await hmacKey(env.SESSION_SECRET),
        enc.encode(payload),
      ),
    )
  );
}
async function authenticated(req: Request, env: AppEnv) {
  const token = req.headers
    .get("Cookie")
    ?.match(/(?:^|;\s*)rdr_session=([^;]+)/)?.[1];
  if (!token) return false;
  try {
    const [payload, sig] = token.split(".");
    return (
      (await crypto.subtle.verify(
        "HMAC",
        await hmacKey(env.SESSION_SECRET),
        un64(sig),
        enc.encode(payload),
      )) &&
      (() => {
        const data = JSON.parse(new TextDecoder().decode(un64(payload)));
        return data.exp > Date.now() ? data : null;
      })() !== null &&
      (JSON.parse(new TextDecoder().decode(un64(payload))).v || 0) ===
        ((await adminAuth(env))?.v || 0)
    );
  } catch {
    return false;
  }
}
async function requireAdmin(req: Request, env: AppEnv) {
  if (!(await authenticated(req, env)))
    throw new HttpError(401, "Inicia sesión para continuar.");
}
async function rateLimit(
  req: Request,
  env: AppEnv,
  group: string,
  limit: number,
  seconds = 3600,
) {
  const ip = req.headers.get("CF-Connecting-IP") || "local";
  const key = group + ":" + (await digest(ip + env.SESSION_SECRET));
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare(
    "INSERT INTO rate_limits(key,hits,reset_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN reset_at<=? THEN 1 ELSE hits+1 END,reset_at=CASE WHEN reset_at<=? THEN ? ELSE reset_at END RETURNING hits,reset_at",
  )
    .bind(key, now + seconds, now, now, now + seconds)
    .first<{ hits: number; reset_at: number }>();
  if (row && row.hits > limit)
    throw new HttpError(
      429,
      "Demasiados intentos. Inténtalo de nuevo más tarde.",
    );
}
async function expireReservations(env: AppEnv) {
  await env.DB.prepare(
    `UPDATE orders SET status='expired',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE status='pending' AND payment_status='unpaid' AND ((payment_method='reservation' AND expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')) OR (payment_method='mercadopago' AND expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now','${ONLINE_GRACE}')))`,
  ).run();
}
async function queryProducts(url: URL, env: AppEnv, admin = false) {
  const clauses = admin ? ["1=1"] : ["active=1"];
  const bindings: (string | number)[] = [];
  const rawQuery = (url.searchParams.get("q") || "").trim().slice(0, 150);
  const q = normal(rawQuery);
  const words = q.split(" ").filter(Boolean).slice(0, 8);
  if (words.length) {
    const search = words.map(() => "search_text LIKE ?").join(" AND ");
    bindings.push(...words.map(likePattern));
    clauses.push(
      admin
        ? `(( ${search} ) OR id=? OR id=(SELECT product_id FROM product_barcodes WHERE ${barcodeMatch}))`
        : `(${search})`,
    );
    if (admin) bindings.push(rawQuery, rawQuery, gtinKey(rawQuery));
  }
  const fmt = url.searchParams.get("format");
  if (fmt === "vinilo" || fmt === "cd") {
    clauses.push("format=?");
    bindings.push(fmt);
  }
  const lang = url.searchParams.get("language");
  if (lang === "es" || lang === "en") {
    clauses.push("language=?");
    bindings.push(lang);
  }
  const category = url.searchParams.get("category");
  if (category && category.length < 60) {
    clauses.push("category=?");
    bindings.push(category);
  }
  if (url.searchParams.get("available") !== "0" && !admin)
    clauses.push("stock>0");
  if (url.searchParams.get("featured") === "1") clauses.push("featured=1");
  const max = Number(url.searchParams.get("maxPrice"));
  if (Number.isFinite(max) && max > 0) {
    clauses.push("price<=?");
    bindings.push(max);
  }
  const limit = Math.min(
    Math.max(Math.floor(Number(url.searchParams.get("limit")) || 24), 1),
    admin ? 100 : 48,
  );
  const page = Math.max(Number(url.searchParams.get("page")) || 1, 1);
  if (!Number.isInteger(page) || page > 10000)
    throw new HttpError(400, "Página inválida.");
  const sorts: Record<string, string> = {
    price_asc: "price ASC",
    price_desc: "price DESC",
    artist: "artist ASC,title ASC",
    featured: "featured DESC,(image != '') DESC,artist ASC,title ASC",
  };
  const order =
    sorts[url.searchParams.get("sort") || "featured"] || sorts.featured;
  const where = clauses.join(" AND ");
  const [rows, count] = await env.DB.batch([
    env.DB.prepare(
      `SELECT ${publicColumns}${admin ? ",source,updated_at" + barcodeColumns : ""} FROM products WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ).bind(...bindings, limit, (page - 1) * limit),
    env.DB.prepare(
      `SELECT COUNT(*) AS total FROM products WHERE ${where}`,
    ).bind(...bindings),
  ]);
  return {
    products: rows.results as unknown as Product[],
    total: (count.results[0] as { total: number }).total,
    page,
    limit,
  };
}
async function listProducts(url: URL, env: AppEnv, admin = false) {
  if (!admin) quotaGuard(env);
  return json(await queryProducts(url, env, admin));
}
async function createOrder(
  req: Request,
  env: AppEnv,
  b: Record<string, unknown>,
  pos = false,
  ctx?: ExecutionContext,
) {
  if (!pos) quotaGuard(env);
  await expireReservations(env);
  const cfg = await settings(env);
  const raw = b.items;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 40)
    throw new HttpError(400, "Tu bolsa debe tener entre 1 y 40 productos.");
  const items = new Map<string, number>();
  for (const r of raw) {
    const id = text(r?.id, 80);
    if (!id) throw new HttpError(400, "Producto inválido.");
    items.set(id, (items.get(id) || 0) + int(r?.quantity, 1, 20));
  }
  for (const qty of items.values()) int(qty, 1, 20);
  const name = text(b.name, 120),
    email = text(b.email, 200).toLowerCase(),
    phone = text(b.phone, 40),
    delivery = pos ? "pickup" : b.delivery;
  if (
    name.length < 2 ||
    (!pos && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) ||
    (!pos && phone.replace(/\D/g, "").length < 8)
  )
    throw new HttpError(400, "Revisa tu nombre, correo y teléfono.");
  if (!["pickup", "shipping"].includes(String(delivery)))
    throw new HttpError(400, "Elige una forma de entrega.");
  if (
    !pos &&
    ((delivery === "shipping" && !cfg.shippingEnabled) ||
      (delivery === "pickup" && !cfg.pickupEnabled))
  )
    throw new HttpError(400, "Esta forma de entrega no está disponible.");
  const address = text(b.address, 250),
    city = text(b.city, 120),
    region = text(b.region, 120);
  if (
    delivery === "shipping" &&
    (address.length < 5 || city.length < 2 || region.length < 2)
  )
    throw new HttpError(400, "Completa la dirección de envío.");
  if (!pos && b.consent !== true)
    throw new HttpError(400, "Acepta las condiciones para crear el pedido.");
  const options = paymentOptions(env, cfg);
  const paymentMethod =
    !pos && b.payment === "mercadopago" ? "mercadopago" : "reservation";
  if (!pos && paymentMethod === "mercadopago" && !options.online)
    throw new HttpError(
      400,
      "El pago en línea no está disponible en este momento. Elige reservar.",
    );
  if (!pos && paymentMethod === "reservation" && !options.reservation)
    throw new HttpError(400, "Elige pagar en línea para completar el pedido.");
  const idempotency = text(req.headers.get("Idempotency-Key"), 80);
  if (!/^[a-zA-Z0-9-]{16,80}$/.test(idempotency))
    throw new HttpError(400, "Falta el identificador del pedido.");
  const hash = await digest(
    JSON.stringify({
      items: [...items].sort(),
      name,
      email,
      phone,
      delivery,
      address,
      city,
      region,
      notes: text(b.notes, 1000),
      pos,
      ...(paymentMethod === "mercadopago" ? { paymentMethod } : {}),
      ...(pos
        ? { prices: raw.map((r) => [r.id, r.expected_price ?? null]).sort() }
        : {}),
    }),
  );
  const existing = await env.DB.prepare(
    "SELECT id,code,token,request_hash FROM orders WHERE idempotency_key=?",
  )
    .bind(idempotency)
    .first<{ id: string; code: string; token: string; request_hash: string }>();
  if (existing) {
    if (existing.request_hash !== hash)
      throw new HttpError(409, "Este intento ya pertenece a otro pedido.");
    return json(
      { id: existing.id, code: existing.code, token: existing.token },
      200,
    );
  }
  const ids = [...items.keys()];
  const rows = await env.DB.prepare(
    `SELECT ${publicColumns} FROM products WHERE id IN (${ids.map(() => "?").join(",")})`,
  )
    .bind(...ids)
    .all<Product>();
  const products = rows.results;
  if (products.length !== ids.length)
    throw new HttpError(400, "Un producto ya no está disponible.");
  let subtotal = 0;
  for (const p of products) {
    if (!p.active || p.stock < items.get(p.id)!)
      throw new HttpError(409, `No queda suficiente stock de ${p.title}.`);
    if (
      pos &&
      raw.some(
        (r) =>
          r.id === p.id &&
          r.expected_price !== undefined &&
          r.expected_price !== p.price,
      )
    )
      throw new HttpError(
        409,
        `El precio de ${p.title} cambió. Quita el disco y vuelve a escanearlo antes de cobrar.`,
      );
    subtotal += p.price * items.get(p.id)!;
  }
  const id = crypto.randomUUID(),
    token = b64(crypto.getRandomValues(new Uint8Array(32)).buffer),
    code = "RDR-" + id.replaceAll("-", "").slice(0, 10).toUpperCase();
  const expires = new Date(
    Date.now() +
      (paymentMethod === "mercadopago"
        ? ONLINE_HOLD_MINUTES * 60000
        : cfg.reservationHours * 3600000),
  ).toISOString();
  const shipping = delivery === "pickup" ? 0 : cfg.shippingCost;
  const statements = [
    env.DB.prepare(
      "INSERT INTO orders(id,code,token,idempotency_key,request_hash,customer_name,email,phone,delivery,address,city,region,notes,subtotal,shipping_cost,status,payment_status,expires_at,channel,payment_method) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).bind(
      id,
      code,
      token,
      idempotency,
      hash,
      name,
      email,
      phone,
      delivery,
      address,
      city,
      region,
      text(b.notes, 1000),
      subtotal,
      shipping,
      pos ? "completed" : "pending",
      pos ? "paid" : "unpaid",
      expires,
      pos ? "store" : "web",
      paymentMethod,
    ),
  ];
  for (const p of products)
    statements.push(
      env.DB.prepare(
        "INSERT INTO order_items(order_id,product_id,artist,title,format,quantity,unit_price) VALUES(?,?,?,?,?,?,?)",
      ).bind(id, p.id, p.artist, p.title, p.format, items.get(p.id)!, p.price),
    );
  try {
    await env.DB.batch(statements);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("INSUFFICIENT_STOCK") || msg.includes("PRICE_CHANGED"))
      throw new HttpError(
        409,
        "El stock o precio cambió. Actualiza la bolsa y vuelve a intentar.",
      );
    if (msg.includes("idempotency_key")) {
      const repeat = await env.DB.prepare(
        "SELECT id,code,token,request_hash FROM orders WHERE idempotency_key=?",
      )
        .bind(idempotency)
        .first<{
          id: string;
          code: string;
          token: string;
          request_hash: string;
        }>();
      if (repeat && repeat.request_hash === hash)
        return json({ id: repeat.id, code: repeat.code, token: repeat.token });
    }
    throw e;
  }
  console.log(
    JSON.stringify({
      event: pos ? "store_sale_created" : "order_created",
      order_id: id,
      items: items.size,
    }),
  );
  // Owner notification: only for new web reservations, after they are stored.
  // Online orders notify when Mercado Pago confirms the payment instead, so
  // abandoned checkouts do not reach the owner's inbox.
  // Idempotent repeats return earlier and never reach this point.
  // Local tests have no OWNER_EMAIL, so there the e-mail is skipped and logged.
  if (!pos && ctx && paymentMethod === "reservation")
    ctx.waitUntil(
      notifyOwner(env, {
        code,
        createdAt: new Date(),
        expiresAt: expires,
        customerName: name,
        email,
        phone,
        delivery: String(delivery),
        address,
        city,
        region,
        notes: text(b.notes, 1000),
        items: products.map((p) => ({
          artist: p.artist,
          title: p.title,
          format: formatLabel(p),
          quantity: items.get(p.id)!,
          unitPrice: p.price,
        })),
        subtotal,
        shipping,
        adminUrl: new URL(req.url).origin + "/admin",
      }),
    );
  return json({ id, code, token }, 201);
}
async function orderDetails(id: string, env: AppEnv, admin = false) {
  const order = await env.DB.prepare(
    `SELECT ${admin ? "*" : "id,code,customer_name,delivery,subtotal,shipping_cost,status,payment_status,payment_method,paid_at,tracking,created_at,expires_at"} FROM orders WHERE id=?`,
  )
    .bind(id)
    .first();
  if (!order) throw new HttpError(404, "No encontramos ese pedido.");
  const lines = await env.DB.prepare(
    "SELECT product_id,artist,title,format,quantity,unit_price FROM order_items WHERE order_id=?",
  )
    .bind(id)
    .all();
  if (!admin) return { ...order, items: lines.results };
  const payments = await env.DB.prepare(
    "SELECT id,provider,status,status_detail,amount,currency,method,updated_at FROM payments WHERE order_id=? ORDER BY updated_at DESC",
  )
    .bind(id)
    .all();
  return { ...order, items: lines.results, payments: payments.results };
}
async function updateOrder(
  id: string,
  b: Record<string, unknown>,
  env: AppEnv,
) {
  await expireReservations(env);
  const order = await env.DB.prepare("SELECT * FROM orders WHERE id=?")
    .bind(id)
    .first<{
      status: string;
      payment_status: string;
      delivery: string;
      shipping_cost: number | null;
      tracking: string;
      admin_notes: string;
      channel: string;
    }>();
  if (!order) throw new HttpError(404, "Pedido no encontrado.");
  const target = text(b.status, 30) || order.status;
  const payment = text(b.payment_status, 20) || order.payment_status;
  const transitions: Record<string, string[]> = {
    pending: ["confirmed", "cancelled"],
    confirmed: ["ready", "shipped", "cancelled"],
    ready: ["completed", "cancelled"],
    shipped: ["completed"],
    completed: order.channel === "store" ? ["cancelled"] : [],
    cancelled: [],
    expired: [],
  };
  if (target !== order.status && !transitions[order.status]?.includes(target))
    throw new HttpError(409, "Ese cambio de estado no está permitido.");
  if (!["unpaid", "paid", "refunded"].includes(payment))
    throw new HttpError(400, "Estado de pago inválido.");
  if (
    ["cancelled", "expired"].includes(order.status) &&
    payment !== order.payment_status &&
    !(order.payment_status === "paid" && payment === "refunded")
  )
    throw new HttpError(409, "Este pedido ya está cerrado.");
  if (payment === "unpaid" && order.payment_status === "paid")
    throw new HttpError(
      409,
      "Un pago registrado solo puede marcarse como reembolsado.",
    );
  if (
    (target === "shipped" && order.delivery !== "shipping") ||
    (target === "ready" && order.delivery !== "pickup")
  )
    throw new HttpError(400, "El estado no corresponde a esta entrega.");
  if (
    ["confirmed", "ready", "shipped", "completed"].includes(target) &&
    payment !== "paid"
  )
    throw new HttpError(400, "Registra el pago recibido antes de confirmar.");
  if (
    target === "cancelled" &&
    order.payment_status === "paid" &&
    payment !== "refunded"
  )
    throw new HttpError(
      400,
      "Confirma el reembolso antes de cancelar un pedido pagado.",
    );
  const shipping =
    b.shipping_cost === undefined
      ? order.shipping_cost
      : b.shipping_cost === null
        ? null
        : int(b.shipping_cost, 0, 500000);
  if (
    ["confirmed", "shipped", "completed"].includes(target) &&
    order.delivery === "shipping" &&
    shipping === null
  )
    throw new HttpError(400, "Confirma el costo de envío antes de continuar.");
  const res = await env.DB.prepare(
    "UPDATE orders SET status=?,payment_status=?,tracking=?,shipping_cost=?,admin_notes=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status=? AND payment_status=? RETURNING id",
  )
    .bind(
      target,
      payment,
      b.tracking === undefined ? order.tracking : text(b.tracking, 200),
      shipping,
      b.admin_notes === undefined
        ? order.admin_notes
        : text(b.admin_notes, 2000),
      id,
      order.status,
      order.payment_status,
    )
    .first();
  if (!res) throw new HttpError(409, "El pedido cambió. Vuelve a cargarlo.");
  await env.DB.prepare(
    "INSERT INTO audit_log(action,entity_id,detail) VALUES(?,?,?)",
  )
    .bind("order_updated", id, JSON.stringify({ status: target, payment }))
    .run();
  return json({ ok: true });
}
async function updateProduct(
  id: string,
  b: Record<string, unknown>,
  env: AppEnv,
) {
  const current = await env.DB.prepare("SELECT * FROM products WHERE id=?")
    .bind(id)
    .first<Product>();
  if (!current) throw new HttpError(404, "Producto no encontrado.");
  const version = int(b.version, 1, 100000000);
  const price = int(b.price, 1, 20000000),
    stock = int(b.stock, 0, 100000);
  const artist = text(b.artist, 200),
    title = text(b.title, 300);
  if (!artist || !title) throw new HttpError(400, "Completa artista y álbum.");
  const image = text(b.image, 1000);
  if (
    image &&
    !image.startsWith("/assets/") &&
    !image.startsWith("/api/images/") &&
    !/^https:\/\//.test(image)
  )
    throw new HttpError(
      400,
      "La imagen debe ser una URL HTTPS o una imagen de la tienda.",
    );
  const retail =
    b.retail_barcode === undefined
      ? (
          await env.DB.prepare(
            "SELECT code FROM product_barcodes WHERE product_id=? AND kind='retail'",
          )
            .bind(id)
            .first<{ code: string }>()
        )?.code || ""
      : retailBarcode(b.retail_barcode);
  const update = env.DB.prepare(
    "UPDATE products SET artist=?,title=?,price=?,stock=?,image=?,description=?,featured=?,active=?,category=?,search_text=?,version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND version=?",
  ).bind(
    artist,
    title,
    price,
    stock,
    image,
    text(b.description, 2000),
    b.featured ? 1 : 0,
    b.active ? 1 : 0,
    text(b.category, 60) || current.category,
    normal(artist + " " + title + " " + current.content),
    id,
    version,
  );
  // The version guard applies to aliases and stock movements as well as the
  // product. A duplicate barcode rolls back every statement in this batch.
  let results;
  try {
    results = await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO stock_movements(product_id,delta,reason) SELECT id,?-stock,'Ajuste manual' FROM products WHERE id=? AND version=? AND stock<>?",
      ).bind(stock, id, version, stock),
      env.DB.prepare(
        "DELETE FROM product_barcodes WHERE product_id=? AND kind='retail' AND EXISTS(SELECT 1 FROM products WHERE id=? AND version=?)",
      ).bind(id, id, version),
      env.DB.prepare(
        "INSERT INTO product_barcodes(code,product_id,kind) SELECT ?,id,'retail' FROM products WHERE id=? AND version=? AND ?<>''",
      ).bind(retail, id, version, retail),
      env.DB.prepare(
        "INSERT INTO audit_log(action,entity_id,detail) SELECT 'product_updated',id,? FROM products WHERE id=? AND version=?",
      ).bind(
        JSON.stringify({ stock, price, retail_barcode: retail }),
        id,
        version,
      ),
      update,
    ]);
  } catch (e) {
    if (duplicateBarcode(e))
      throw new HttpError(
        409,
        "Ese código ya está asignado a otro disco. Usa la etiqueta interna para distinguir ediciones.",
      );
    throw e;
  }
  if (results[4].meta.changes !== 1)
    throw new HttpError(
      409,
      "El stock cambió desde que abriste el producto. Actualízalo antes de guardar.",
    );
  return json({ ok: true });
}
type PaymentOrder = {
  id: string;
  code: string;
  token: string;
  channel: string;
  status: string;
  payment_status: string;
  payment_method: string;
  payment_ref: string;
  customer_name: string;
  email: string;
  phone: string;
  delivery: string;
  address: string;
  city: string;
  region: string;
  notes: string;
  subtotal: number;
  shipping_cost: number | null;
  expires_at: string;
  created_at: string;
};
async function emailOwnerAboutOrder(
  env: AppEnv,
  order: PaymentOrder,
  origin: string,
  statusLabel: string,
  subjectPrefix: string,
) {
  const lines = await env.DB.prepare(
    "SELECT artist,title,format,quantity,unit_price FROM order_items WHERE order_id=?",
  )
    .bind(order.id)
    .all<{
      artist: string;
      title: string;
      format: string;
      quantity: number;
      unit_price: number;
    }>();
  await notifyOwner(env, {
    code: order.code,
    createdAt: new Date(order.created_at),
    expiresAt: order.expires_at,
    customerName: order.customer_name,
    email: order.email,
    phone: order.phone,
    delivery: order.delivery,
    address: order.address,
    city: order.city,
    region: order.region,
    notes: order.notes,
    items: lines.results.map((l) => ({
      artist: l.artist,
      title: l.title,
      format: l.format === "cd" ? "CD" : "Vinilo",
      quantity: l.quantity,
      unitPrice: l.unit_price,
    })),
    subtotal: order.subtotal,
    shipping: order.shipping_cost,
    adminUrl: origin + "/admin",
    statusLabel,
    subjectPrefix,
  });
}
/**
 * Records a payment read from the Mercado Pago API and applies it to its order.
 * Never trusts a notification body: `p` must come from getPayment/searchPayments.
 */
async function applyPayment(
  env: AppEnv,
  p: MpPayment,
  origin: string,
  ctx?: ExecutionContext,
) {
  const orderId = String(p.external_reference || "").slice(0, 80);
  const order = orderId
    ? await env.DB.prepare("SELECT * FROM orders WHERE id=?")
        .bind(orderId)
        .first<PaymentOrder>()
    : null;
  const pid = String(p.id);
  if (!order || order.channel !== "web") {
    console.warn(
      JSON.stringify({ event: "payment_unknown_order", payment: pid }),
    );
    return "unknown_order";
  }
  const amount = Math.round(Number(p.transaction_amount) || 0);
  const currency = String(p.currency_id || "").slice(0, 8);
  const method = [p.payment_type_id, p.payment_method_id]
    .filter(Boolean)
    .join(" / ")
    .slice(0, 80);
  await env.DB.prepare(
    "INSERT INTO payments(id,provider,order_id,status,status_detail,amount,currency,method) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET order_id=excluded.order_id,status=excluded.status,status_detail=excluded.status_detail,amount=excluded.amount,currency=excluded.currency,method=excluded.method,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')",
  )
    .bind(
      pid,
      "mercadopago",
      order.id,
      String(p.status).slice(0, 40),
      String(p.status_detail || "").slice(0, 120),
      amount,
      currency,
      method,
    )
    .run();
  const expected = orderTotal(order.subtotal, order.shipping_cost);
  const audit = (action: string, detail: unknown) =>
    env.DB.prepare(
      "INSERT INTO audit_log(action,entity_id,detail) VALUES(?,?,?)",
    )
      .bind(action, order.id, JSON.stringify(detail))
      .run();
  if (p.status === "approved") {
    if (currency !== "CLP" || amount !== expected) {
      await audit("payment_mismatch", { payment: pid, amount, currency, expected });
      await env.DB.prepare(
        "UPDATE orders SET admin_notes=substr(admin_notes||?,1,2000),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",
      )
        .bind(
          `\n[Mercado Pago] Pago ${pid} aprobado por ${amount} ${currency}, distinto del total ${expected} CLP. No se confirmó el pedido: revisar y reembolsar si corresponde.`,
          order.id,
        )
        .run();
      console.error(
        JSON.stringify({ event: "payment_mismatch", order: order.code, payment: pid }),
      );
      return "mismatch";
    }
    if (order.payment_status === "paid") return "already_paid";
    const confirmed = await env.DB.prepare(
      "UPDATE orders SET status='confirmed',payment_status='paid',payment_method='mercadopago',payment_ref=?,paid_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status='pending' AND payment_status='unpaid' RETURNING id",
    )
      .bind(pid, order.id)
      .first();
    if (confirmed) {
      await audit("payment_approved", { payment: pid, amount });
      console.log(
        JSON.stringify({ event: "payment_approved", order: order.code, payment: pid }),
      );
      const send = emailOwnerAboutOrder(
        env,
        order,
        origin,
        `Pagado con Mercado Pago (pago ${pid})`,
        "Pedido pagado",
      );
      if (ctx) ctx.waitUntil(send);
      else await send;
      return "paid";
    }
    // The reservation closed before the payment arrived: keep the money on
    // record and ask the store to review stock or refund. Stock is not taken.
    const late = await env.DB.prepare(
      "UPDATE orders SET payment_status='paid',payment_method='mercadopago',payment_ref=?,paid_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),admin_notes=substr(admin_notes||?,1,2000),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND payment_status='unpaid' RETURNING id",
    )
      .bind(
        pid,
        `\n[Mercado Pago] Pago ${pid} aprobado con el pedido ya ${order.status === "expired" ? "vencido" : "cancelado"}. Los discos se liberaron: confirmar stock con el cliente o reembolsar desde Mercado Pago.`,
        order.id,
      )
      .first();
    if (late) {
      await audit("payment_after_close", { payment: pid, status: order.status });
      const send = emailOwnerAboutOrder(
        env,
        order,
        origin,
        "Pagado DESPUÉS de vencer: revisar stock o reembolsar",
        "Revisar pago",
      );
      if (ctx) ctx.waitUntil(send);
      else await send;
      return "late";
    }
    return "ignored";
  }
  if (
    ["refunded", "charged_back"].includes(p.status) &&
    order.payment_ref === pid &&
    order.payment_status === "paid"
  ) {
    await env.DB.prepare(
      "UPDATE orders SET payment_status='refunded',admin_notes=substr(admin_notes||?,1,2000),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND payment_status='paid'",
    )
      .bind(
        `\n[Mercado Pago] Pago ${pid} ${p.status === "refunded" ? "reembolsado" : "con contracargo"}.`,
        order.id,
      )
      .run();
    await audit("payment_" + p.status, { payment: pid });
    return p.status;
  }
  return p.status;
}
async function reconcileOrder(env: AppEnv, orderId: string, origin: string) {
  const payments = await searchPayments(env, orderId);
  let result = "none";
  for (const p of payments.sort((a, b) =>
    a.status === "approved" ? -1 : b.status === "approved" ? 1 : 0,
  )) {
    if (String(p.external_reference || "") !== orderId) continue;
    result = await applyPayment(env, p, origin);
    if (result === "paid" || result === "already_paid") break;
  }
  return result;
}
async function startPayment(req: Request, env: AppEnv, id: string) {
  const token = req.headers.get("Authorization")?.replace(/^Bearer /, "");
  if (!token || token.length > 60)
    throw new HttpError(404, "Pedido no encontrado.");
  await expireReservations(env);
  const order = await env.DB.prepare(
    "SELECT * FROM orders WHERE id=? AND token=?",
  )
    .bind(id, token)
    .first<PaymentOrder>();
  if (!order || order.channel !== "web")
    throw new HttpError(404, "Pedido no encontrado.");
  if (!paymentOptions(env, await settings(env)).online)
    throw new HttpError(503, "El pago en línea no está disponible ahora.");
  if (order.payment_status !== "unpaid" || order.status !== "pending")
    throw new HttpError(409, "Este pedido ya no está esperando un pago.");
  if (new Date(order.expires_at).getTime() - Date.now() < 7 * 60000)
    throw new HttpError(
      409,
      "La reserva está por vencer. Crea un pedido nuevo para pagar en línea.",
    );
  if (order.delivery === "shipping" && order.shipping_cost === null) {
    // The online charge covers the discs; shipping is agreed separately.
  }
  const lines = await env.DB.prepare(
    "SELECT product_id,artist,title,format,quantity,unit_price FROM order_items WHERE order_id=?",
  )
    .bind(id)
    .all<{
      product_id: string;
      artist: string;
      title: string;
      format: string;
      quantity: number;
      unit_price: number;
    }>();
  try {
    const pref = await createPreference(
      env,
      { ...order, items: lines.results },
      new URL(req.url).origin,
      order.id + "-" + crypto.randomUUID(),
    );
    console.log(
      JSON.stringify({ event: "payment_started", order: order.code, preference: pref.id }),
    );
    return json({ url: pref.url });
  } catch (e) {
    console.error(
      JSON.stringify({
        event: "payment_start_failed",
        order: order.code,
        status: e instanceof MpError ? e.status : 0,
        error: e instanceof Error ? e.message : "unknown",
      }),
    );
    throw new HttpError(
      502,
      "No pudimos abrir Mercado Pago. Inténtalo de nuevo en unos segundos.",
    );
  }
}
async function mercadoPagoWebhook(
  req: Request,
  env: AppEnv,
  ctx: ExecutionContext,
) {
  const url = new URL(req.url);
  await rateLimit(req, env, "mp_webhook", 600);
  const signature = await checkSignature(
    req.headers,
    url,
    env.MP_WEBHOOK_SECRET,
  );
  // The order is only ever confirmed from the payment read back from the
  // Mercado Pago API, so a signature mismatch (e.g. a legacy notification
  // format) must not block a real payment. It is logged for monitoring.
  if (signature === false)
    console.warn(JSON.stringify({ event: "payment_webhook_bad_signature" }));
  let payload: Record<string, unknown> | null = null;
  try {
    payload = await body(req);
  } catch {
    payload = null;
  }
  const paymentId = notificationPaymentId(url, payload);
  if (!paymentId) return json({ ok: true, ignored: true });
  if (!mpConfigured(env)) throw new HttpError(503, "Pagos no configurados.");
  let payment: MpPayment;
  try {
    payment = await getPayment(env, paymentId);
  } catch (e) {
    if (e instanceof MpError && e.status === 404)
      return json({ ok: true, ignored: true });
    throw e; // 500: Mercado Pago retries later.
  }
  const result = await applyPayment(env, payment, url.origin, ctx);
  return json({ ok: true, result });
}
async function reconcilePendingPayments(env: AppEnv) {
  if (!mpConfigured(env)) return;
  const { results } = await env.DB.prepare(
    "SELECT id FROM orders WHERE channel='web' AND payment_method='mercadopago' AND status='pending' AND payment_status='unpaid' AND created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-3 hours') ORDER BY created_at LIMIT 15",
  ).all<{ id: string }>();
  for (const o of results) {
    try {
      await reconcileOrder(env, o.id, env.SITE_ORIGIN || "");
    } catch (e) {
      console.error(
        JSON.stringify({
          event: "payment_reconcile_failed",
          order: o.id,
          error: e instanceof Error ? e.message : "unknown",
        }),
      );
    }
  }
}
/** Local check of the read-only fallback: SIMULATE_D1_QUOTA=1 in .dev.vars. */
function quotaGuard(env: AppEnv) {
  if (env.SIMULATE_D1_QUOTA === "1")
    throw new Error("D1_ERROR: exceeded the daily row read limit (simulated)");
}
async function storeInfo(env: AppEnv) {
  quotaGuard(env);
  const [cfg, stats] = await Promise.all([
    settings(env),
    env.DB.prepare(
      "SELECT COUNT(*) AS total,SUM(stock>0) AS available,SUM(stock) AS units,SUM(format='vinilo' AND stock>0) AS vinyl,SUM(format='cd' AND stock>0) AS cds FROM products WHERE active=1",
    ).first(),
  ]);
  const options = paymentOptions(env, cfg);
  return json({
    settings: {
      ...cfg,
      onlinePayment: options.online,
      reservationPayment: options.reservation,
    },
    stats,
  });
}
async function productInfo(env: AppEnv, key: string) {
  quotaGuard(env);
  const p = await env.DB.prepare(
    `SELECT ${publicColumns} FROM products WHERE (id=? OR slug=?) AND active=1`,
  )
    .bind(key, key)
    .first();
  if (!p) throw new HttpError(404, "Disco no encontrado.");
  return json(p);
}
async function api(req: Request, env: AppEnv, ctx: ExecutionContext) {
  const url = new URL(req.url),
    path = url.pathname,
    method = req.method;
  if (!["GET", "POST", "PATCH", "PUT"].includes(method))
    throw new HttpError(405, "Método no permitido.");
  // Server-to-server notification from Mercado Pago: no browser Origin.
  if (path === "/api/payments/mercadopago/webhook" && method === "POST")
    return mercadoPagoWebhook(req, env, ctx);
  if (method !== "GET") sameOrigin(req);
  if (path === "/api/health")
    return json({
      ok: true,
      database: !!(await env.DB.prepare("SELECT 1").first()),
    });
  if (path === "/api/store" && method === "GET") {
    try {
      return await storeInfo(env);
    } catch (e) {
      if (!isQuotaError(e)) throw e;
      return json(await fallbackStore(env.ASSETS, url.origin));
    }
  }
  if (path === "/api/products" && method === "GET") {
    try {
      return await listProducts(url, env);
    } catch (e) {
      if (!isQuotaError(e)) throw e;
      return json(await fallbackList(env.ASSETS, url));
    }
  }
  if (path.startsWith("/api/products/") && method === "GET") {
    try {
      return await productInfo(env, path.slice(14));
    } catch (e) {
      if (!isQuotaError(e)) throw e;
      const p = await fallbackProduct(env.ASSETS, url.origin, path.slice(14));
      if (!p) throw new HttpError(404, "Disco no encontrado.");
      return json(p);
    }
  }
  if (path === "/api/orders" && method === "POST") {
    await rateLimit(req, env, "orders", 10);
    return createOrder(req, env, await body(req), false, ctx);
  }
  if (path.startsWith("/api/orders/") && method === "GET") {
    const id = path.slice(12),
      token = req.headers.get("Authorization")?.replace(/^Bearer /, "");
    if (!token || token.length > 60)
      throw new HttpError(404, "Pedido no encontrado.");
    const valid = await env.DB.prepare(
      "SELECT id FROM orders WHERE id=? AND token=?",
    )
      .bind(id, token)
      .first();
    if (!valid) throw new HttpError(404, "Pedido no encontrado.");
    if (url.searchParams.get("sync") === "1" && mpConfigured(env)) {
      // Returning from Mercado Pago: confirm with its API in case the
      // notification has not arrived yet. Failures only delay the update.
      const pending = await env.DB.prepare(
        "SELECT id FROM orders WHERE id=? AND channel='web' AND payment_status='unpaid' AND status IN ('pending','expired')",
      )
        .bind(id)
        .first();
      if (pending) {
        await rateLimit(req, env, "order_sync", 60);
        try {
          await reconcileOrder(env, id, url.origin);
        } catch (e) {
          console.warn(
            JSON.stringify({
              event: "payment_sync_failed",
              error: e instanceof Error ? e.message : "unknown",
            }),
          );
        }
      }
    }
    await expireReservations(env);
    return json(await orderDetails(id, env));
  }
  if (/^\/api\/orders\/[^/]+\/pay$/.test(path) && method === "POST") {
    await rateLimit(req, env, "pay", 30);
    return startPayment(req, env, path.split("/")[3]);
  }
  if (path === "/api/requests" && method === "POST") {
    await rateLimit(req, env, "requests", 5);
    const b = await body(req);
    const name = text(b.name, 120),
      email = text(b.email, 200),
      artist = text(b.artist, 200),
      title = text(b.title, 250);
    if (
      name.length < 2 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      artist.length < 2 ||
      title.length < 1 ||
      b.consent !== true
    )
      throw new HttpError(400, "Completa los datos y acepta las condiciones.");
    const id = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO requests(id,name,email,artist,title,format,notes) VALUES(?,?,?,?,?,?,?)",
    )
      .bind(
        id,
        name,
        email,
        artist,
        title,
        text(b.format, 30) || "Cualquiera",
        text(b.notes, 1000),
      )
      .run();
    return json({ ok: true, id }, 201);
  }
  if (path.startsWith("/api/images/") && method === "GET") {
    const img = await env.DB.prepare("SELECT mime,bytes FROM images WHERE id=?")
      .bind(path.slice(12))
      .first<{ mime: string; bytes: ArrayBuffer | number[] }>();
    if (!img) throw new HttpError(404, "Imagen no encontrada.");
    return new Response(
      Array.isArray(img.bytes) ? Uint8Array.from(img.bytes) : img.bytes,
      {
        headers: {
          "Content-Type": img.mime,
          "Cache-Control": "public,max-age=31536000,immutable",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  }
  if (path === "/api/admin/login" && method === "POST") {
    await rateLimit(req, env, "login", 8, 900);
    const b = await body(req);
    if (!env.SESSION_SECRET || !(await passwordMatches(env, text(b.password, 500))))
      throw new HttpError(401, "La contraseña no es correcta.");
    return json({ ok: true }, 200, {
      "Set-Cookie": `rdr_session=${await sessionToken(env)}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=28800${url.protocol === "https:" ? "; Secure" : ""}`,
    });
  }
  if (path === "/api/admin/logout" && method === "POST")
    return json({ ok: true }, 200, {
      "Set-Cookie":
        "rdr_session=; HttpOnly; SameSite=Strict; Path=/api; Max-Age=0",
    });
  if (path.startsWith("/api/admin/")) {
    await requireAdmin(req, env);
    if (path === "/api/admin/session") return json({ ok: true });
    if (path === "/api/admin/password" && method === "POST") {
      await rateLimit(req, env, "password", 8, 3600);
      const b = await body(req);
      if (!(await passwordMatches(env, text(b.current, 500))))
        throw new HttpError(400, "La contraseña actual no es correcta.");
      const next = typeof b.next === "string" ? b.next : "";
      if (next.length < 10 || next.length > 200)
        throw new HttpError(400, "La nueva contraseña debe tener entre 10 y 200 caracteres.");
      if (next === b.current)
        throw new HttpError(400, "La nueva contraseña debe ser distinta de la actual.");
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const auth: AdminAuth = {
        salt: b64(salt.buffer),
        hash: b64((await pbkdf2(next, salt, PBKDF2_ITER)).buffer as ArrayBuffer),
        iter: PBKDF2_ITER,
        v: ((await adminAuth(env))?.v || 0) + 1,
      };
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO settings(key,value) VALUES('admin_auth',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        ).bind(JSON.stringify(auth)),
        env.DB.prepare("INSERT INTO audit_log(action,entity_id,detail) VALUES('admin_password_changed','admin','')"),
      ]);
      // Keep this session; every other one is now invalid.
      return json({ ok: true }, 200, {
        "Set-Cookie": `rdr_session=${await sessionToken(env)}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=28800${url.protocol === "https:" ? "; Secure" : ""}`,
      });
    }
    if (path === "/api/admin/dashboard") {
      await expireReservations(env);
      const results = await env.DB.batch([
        env.DB.prepare(
          "SELECT COUNT(*) AS total,SUM(status='pending') AS pending,SUM(payment_status='paid' AND status NOT IN ('cancelled','expired')) AS paid_orders,SUM(CASE WHEN payment_status='paid' AND status NOT IN ('cancelled','expired') THEN subtotal ELSE 0 END) AS revenue FROM orders",
        ),
        env.DB.prepare(
          "SELECT COUNT(*) AS products,SUM(stock>0) AS available,SUM(stock) AS units,SUM(stock<=1 AND active=1) AS low_stock FROM products",
        ),
        env.DB.prepare(
          "SELECT COUNT(*) AS count FROM requests WHERE status='new'",
        ),
        env.DB.prepare(
          "SELECT substr(created_at,1,10) AS date,SUM(subtotal) AS revenue FROM orders WHERE payment_status='paid' AND status NOT IN ('cancelled','expired') AND created_at>=datetime('now','-30 day') GROUP BY date ORDER BY date",
        ),
      ]);
      return json({
        orders: results[0].results[0],
        inventory: results[1].results[0],
        requests: results[2].results[0],
        sales: results[3].results,
      });
    }
    if (path === "/api/admin/products" && method === "GET")
      return listProducts(url, env, true);
    if (path === "/api/admin/barcodes" && method === "GET") {
      let code = url.searchParams.get("code")?.trim() || "";
      // Readers on a Spanish keyboard layout can type "-" as "'" or "?".
      if (/^rdr/i.test(code))
        code = code
          .toUpperCase()
          .replace(/[^A-Z0-9]+/g, "-")
          .replace(/^RDR-?/, "RDR-");
      if (!code || code.length > 80)
        throw new HttpError(400, "Escanea o escribe un código válido.");
      const p = await env.DB.prepare(
        `SELECT ${publicColumns}${barcodeColumns} FROM products WHERE id=(SELECT product_id FROM product_barcodes WHERE ${barcodeMatch})`,
      )
        .bind(code, gtinKey(code))
        .first<Product>();
      if (!p)
        throw new HttpError(
          404,
          "Código sin asignar. Añádelo al disco desde Inventario o imprime su etiqueta interna.",
        );
      return json(p);
    }
    if (
      /^\/api\/admin\/products\/[^/]+\/movements$/.test(path) &&
      method === "GET"
    ) {
      const id = path.split("/")[4];
      const rows = await env.DB.prepare(
        "SELECT m.id,m.delta,m.reason,m.created_at,o.code AS order_code FROM stock_movements m LEFT JOIN orders o ON o.id=m.order_id WHERE m.product_id=? ORDER BY m.id DESC LIMIT 40",
      )
        .bind(id)
        .all();
      return json({ movements: rows.results });
    }
    if (path === "/api/admin/products" && method === "POST") {
      const b = await body(req),
        artist = text(b.artist, 200),
        title = text(b.title, 300),
        format = text(b.format, 20),
        language = text(b.language, 5);
      if (
        !artist ||
        !title ||
        !["vinilo", "cd"].includes(format) ||
        !["es", "en"].includes(language)
      )
        throw new HttpError(400, "Completa los datos del nuevo disco.");
      const id = "nuevo-" + crypto.randomUUID().slice(0, 8),
        slug =
          normal(artist + " " + title).replaceAll(" ", "-") +
          "-" +
          format +
          "-" +
          id;
      const price = int(b.price, 1, 20000000),
        stock = int(b.stock, 0, 100000),
        image = text(b.image, 1000);
      const retail = retailBarcode(b.retail_barcode);
      if (
        image &&
        !image.startsWith("/api/images/") &&
        !image.startsWith("/assets/") &&
        !/^https:\/\//.test(image)
      )
        throw new HttpError(
          400,
          "Usa una imagen de la tienda o una URL HTTPS.",
        );
      try {
        await env.DB.batch([
          env.DB.prepare(
            "INSERT INTO products(id,slug,artist,title,format,content,language,category,price,stock,image,description,featured,active,search_text,source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          ).bind(
            id,
            slug,
            artist,
            title,
            format,
            text(b.content, 40) || "1 " + format.toUpperCase(),
            language,
            text(b.category, 60) || "Internacional",
            price,
            stock,
            image,
            text(b.description, 2000),
            b.featured ? 1 : 0,
            b.active === false ? 0 : 1,
            normal(artist + " " + title),
            "Añadido desde administración",
          ),
          env.DB.prepare(
            "INSERT INTO stock_movements(product_id,delta,reason) VALUES(?,?,?)",
          ).bind(id, stock, "Ingreso de producto"),
          env.DB.prepare(
            "INSERT INTO product_barcodes(code,product_id,kind) SELECT ?,?,'retail' WHERE ?<>''",
          ).bind(retail, id, retail),
        ]);
      } catch (e) {
        if (duplicateBarcode(e))
          throw new HttpError(409, "Ese código ya está asignado a otro disco.");
        throw e;
      }
      return json({ id, slug }, 201);
    }
    if (path.startsWith("/api/admin/products/") && method === "PATCH")
      return updateProduct(path.slice(20), await body(req), env);
    if (path === "/api/admin/orders" && method === "GET") {
      const filter = text(url.searchParams.get("status"), 30);
      const q = text(url.searchParams.get("q"), 100);
      const clauses = ["1=1"];
      const args: string[] = [];
      if (filter) {
        clauses.push("status=?");
        args.push(filter);
      }
      if (q) {
        clauses.push("(code LIKE ? OR customer_name LIKE ?)");
        args.push(likePattern(q), likePattern(q));
      }
      const rows = await env.DB.prepare(
        "SELECT id,code,channel,customer_name,delivery,subtotal,shipping_cost,status,payment_status,payment_method,created_at,expires_at FROM orders WHERE " +
          clauses.join(" AND ") +
          " ORDER BY created_at DESC LIMIT 100",
      )
        .bind(...args)
        .all();
      return json({ orders: rows.results });
    }
    if (path.startsWith("/api/admin/orders/")) {
      const id = path.slice(18);
      if (method === "GET") return json(await orderDetails(id, env, true));
      if (method === "PATCH") return updateOrder(id, await body(req), env);
    }
    if (path === "/api/admin/sales" && method === "POST")
      return createOrder(req, env, await body(req), true);
    if (path === "/api/admin/settings" && method === "GET")
      return json(await settings(env));
    if (path === "/api/admin/settings" && method === "PUT") {
      const b = await body(req),
        cfg = await settings(env);
      const s = { ...cfg };
      for (const k of [
        "address",
        "city",
        "hours",
        "whatsapp",
        "email",
        "shippingInfo",
        "returnInfo",
      ] as const)
        s[k] = text(b[k], k.endsWith("Info") ? 2000 : 250);
      if (s.whatsapp && !/^\d{9,15}$/.test(s.whatsapp))
        throw new HttpError(
          400,
          "WhatsApp debe incluir código de país y solo números.",
        );
      if (s.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.email))
        throw new HttpError(400, "El correo no es válido.");
      s.shippingEnabled = b.shippingEnabled === true;
      s.pickupEnabled = b.pickupEnabled === true;
      if (!s.shippingEnabled && !s.pickupEnabled)
        throw new HttpError(400, "Activa al menos una forma de entrega.");
      s.shippingCost =
        b.shippingCost === null ? null : int(b.shippingCost, 0, 500000);
      s.reservationHours = int(b.reservationHours, 1, 168);
      if (b.paymentMode !== undefined) {
        if (!["both", "online", "reservation"].includes(String(b.paymentMode)))
          throw new HttpError(400, "Modo de pago inválido.");
        s.paymentMode = b.paymentMode as PaymentMode;
      }
      await env.DB.prepare("UPDATE settings SET value=? WHERE key='store'")
        .bind(JSON.stringify(s))
        .run();
      // Show the new settings right away instead of after the edge cache TTL.
      await (caches as unknown as { default: Cache }).default
        .delete(new Request(url.origin + "/api/store"))
        .catch(() => false);
      return json({ ok: true });
    }
    if (path === "/api/admin/requests" && method === "GET") {
      const rows = await env.DB.prepare(
        "SELECT * FROM requests ORDER BY created_at DESC LIMIT 200",
      ).all();
      return json({ requests: rows.results });
    }
    if (path.startsWith("/api/admin/requests/") && method === "PATCH") {
      const b = await body(req);
      if (!["new", "contacted", "closed"].includes(String(b.status)))
        throw new HttpError(400, "Estado inválido.");
      await env.DB.prepare("UPDATE requests SET status=? WHERE id=?")
        .bind(b.status, path.slice(20))
        .run();
      return json({ ok: true });
    }
    if (path === "/api/admin/images" && method === "POST") {
      const mime = req.headers.get("Content-Type") || "";
      if (!["image/jpeg", "image/png", "image/webp"].includes(mime))
        throw new HttpError(415, "Sube una imagen JPG, PNG o WebP.");
      const data = await req.arrayBuffer();
      if (data.byteLength > 524288 || data.byteLength < 12)
        throw new HttpError(413, "La foto debe pesar menos de 512 KB.");
      const bytes = new Uint8Array(data);
      const valid =
        mime === "image/jpeg"
          ? bytes[0] === 255 && bytes[1] === 216
          : mime === "image/png"
            ? bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78
            : bytes[0] === 82 &&
              bytes[1] === 73 &&
              bytes[2] === 70 &&
              bytes[8] === 87 &&
              bytes[9] === 69 &&
              bytes[10] === 66;
      if (!valid)
        throw new HttpError(
          400,
          "El archivo no corresponde al tipo de imagen.",
        );
      const id = crypto.randomUUID();
      await env.DB.prepare("INSERT INTO images(id,mime,bytes) VALUES(?,?,?)")
        .bind(id, mime, data)
        .run();
      return json({ url: "/api/images/" + id }, 201);
    }
    if (path === "/api/admin/export" && method === "GET") {
      const kind =
        url.searchParams.get("type") === "orders" ? "orders" : "products";
      const cols =
        kind === "products"
          ? [
              "id",
              "artist",
              "title",
              "format",
              "content",
              "price",
              "stock",
              "featured",
              "active",
              "version",
              "barcode",
              "retail_barcode",
            ]
          : [
              "code",
              "customer_name",
              "email",
              "phone",
              "delivery",
              "address",
              "city",
              "subtotal",
              "shipping_cost",
              "status",
              "payment_status",
              "created_at",
            ];
      const rows = await env.DB.prepare(
        "SELECT " +
          cols
            .map((col) =>
              col === "barcode"
                ? "(SELECT code FROM product_barcodes WHERE product_id=products.id AND kind='internal') AS barcode"
                : col === "retail_barcode"
                  ? "(SELECT code FROM product_barcodes WHERE product_id=products.id AND kind='retail') AS retail_barcode"
                  : col,
            )
            .join(",") +
          " FROM " +
          kind +
          " ORDER BY " +
          (kind === "products" ? "artist,title" : "created_at DESC"),
      ).all<Record<string, unknown>>();
      const safe = (v: unknown) => {
        const s = String(v ?? "");
        return (
          '"' +
          (/^[=+\-@\t\r]/.test(s) ? "'" : "") +
          s.replaceAll('"', '""') +
          '"'
        );
      };
      return new Response(
        "\uFEFF" +
          cols.join(",") +
          "\r\n" +
          rows.results
            .map((r) => cols.map((c) => safe(r[c])).join(","))
            .join("\r\n"),
        {
          headers: {
            "Content-Type": "text/csv;charset=utf-8",
            "Content-Disposition": `attachment; filename="rinconcito-${kind}.csv"`,
            "Cache-Control": "no-store",
          },
        },
      );
    }
    if (path === "/api/admin/assistant" && method === "POST") {
      await rateLimit(req, env, "assistant", 150);
      const b = await body(req);
      try {
        return json(await chat(env, b.messages, url.origin));
      } catch (e) {
        if (e instanceof AssistantError) throw new HttpError(e.status, e.message);
        throw e;
      }
    }
    if (path === "/api/admin/assistant/apply" && method === "POST") {
      const b = await body(req);
      try {
        return json(await applyAction(env, b.action));
      } catch (e) {
        if (e instanceof AssistantError) throw new HttpError(e.status, e.message);
        throw e;
      }
    }
    if (path === "/api/admin/inventory/snapshot" && method === "GET") {
      // Everything the Excel sync needs to compare, in one compact read.
      await expireReservations(env);
      const [products, reserved] = await env.DB.batch([
        env.DB.prepare(
          "SELECT id,artist,title,format,content,language,price,stock,active,version,source FROM products ORDER BY id",
        ),
        env.DB.prepare(
          "SELECT i.product_id AS id,SUM(i.quantity) AS units FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.channel='web' AND o.status IN ('pending','confirmed','ready') GROUP BY i.product_id",
        ),
      ]);
      const held = new Map(
        (reserved.results as { id: string; units: number }[]).map((r) => [
          r.id,
          r.units,
        ]),
      );
      return json({
        products: (products.results as { id: string }[]).map((p) => ({
          ...p,
          reserved: held.get(p.id) || 0,
        })),
      });
    }
    if (path === "/api/admin/products/batch" && method === "POST") {
      // New discs from the Excel sync, a few per request (D1 Free: 50 queries).
      const b = await body(req);
      if (!Array.isArray(b.products) || b.products.length < 1 || b.products.length > 15)
        throw new HttpError(400, "Crea entre 1 y 15 discos por lote.");
      const statements: D1PreparedStatement[] = [];
      const created: string[] = [];
      for (const raw of b.products) {
        const artist = text(raw?.artist, 200),
          title = text(raw?.title, 300),
          format = text(raw?.format, 20),
          language = text(raw?.language, 5) || "es";
        if (!artist || !title || !["vinilo", "cd"].includes(format) || !["es", "en"].includes(language))
          throw new HttpError(400, "Hay un disco nuevo con datos incompletos.");
        const price = int(raw.price, 1, 20000000),
          stock = int(raw.stock, 0, 100000);
        const id = "nuevo-" + crypto.randomUUID().slice(0, 8);
        statements.push(
          env.DB.prepare(
            "INSERT INTO products(id,slug,artist,title,format,content,language,category,price,stock,image,description,featured,active,search_text,source) VALUES(?,?,?,?,?,?,?,?,?,?,'','',0,1,?,?)",
          ).bind(
            id,
            normal(artist + " " + title).replaceAll(" ", "-") + "-" + format + "-" + id,
            artist,
            title,
            format,
            text(raw.content, 40) || "1 " + format.toUpperCase(),
            language,
            language === "es" ? "En español" : "Internacional",
            price,
            stock,
            normal(artist + " " + title + " " + text(raw.content, 40)),
            "Excel · " + text(raw.sheet, 60),
          ),
          env.DB.prepare(
            "INSERT INTO stock_movements(product_id,delta,reason) VALUES(?,?,'Sincronización Excel')",
          ).bind(id, stock),
        );
        created.push(id);
      }
      await env.DB.batch(statements);
      return json({ created: created.length }, 201);
    }
    if (path === "/api/admin/import" && method === "POST") {
      const b = await body(req);
      const reason =
        b.reason === "excel" ? "Sincronización Excel" : "Importación CSV";
      if (
        !Array.isArray(b.rows) ||
        b.rows.length > IMPORT_BATCH_SIZE ||
        b.rows.length < 1
      )
        throw new HttpError(
          400,
          `Importa entre 1 y ${IMPORT_BATCH_SIZE} filas por lote.`,
        );
      const statements: D1PreparedStatement[] = [];
      const unique = new Set<string>();
      for (const row of b.rows) {
        const id = text(row?.id, 80);
        if (!id || unique.has(id))
          throw new HttpError(400, "Hay identificadores vacíos o repetidos.");
        unique.add(id);
        const price = int(row.price, 1, 20000000),
          stock = int(row.stock, 0, 100000),
          version = int(row.version, 1, 100000000);
        statements.push(
          env.DB.prepare(
            "INSERT INTO stock_movements(product_id,delta,reason) SELECT id,?-stock,? FROM products WHERE id=? AND version=? AND stock<>?",
          ).bind(stock, reason, id, version, stock),
        );
        statements.push(
          env.DB.prepare(
            "UPDATE products SET stock=?,price=?,version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND version=?",
          ).bind(stock, price, id, version),
        );
      }
      const results = await env.DB.batch(statements);
      return json({
        updated: results
          .filter((_, i) => i % 2 === 1)
          .reduce((n, r) => n + r.meta.changes, 0),
        total: b.rows.length,
      });
    }
    throw new HttpError(404, "Operación no encontrada.");
  }
  throw new HttpError(404, "Recurso no encontrado.");
}
function siteUrl(env: AppEnv) {
  return (env.SITE_ORIGIN || "https://el-rinconcito-del-rock.cl").replace(
    /\/+$/,
    "",
  );
}
async function ssrCategories(env: AppEnv) {
  const { results } = await env.DB.prepare(
    "SELECT category,COUNT(*) AS n FROM products WHERE active=1 AND stock>0 AND category<>'' GROUP BY category ORDER BY n DESC,category ASC LIMIT 12",
  ).all<{ category: string }>();
  return results.map((r) => r.category);
}
async function page(req: Request, env: AppEnv) {
  const url = new URL(req.url),
    path = url.pathname,
    site = siteUrl(env);
  if (path === "/robots.txt")
    return new Response(robotsTxt(site), {
      headers: {
        "Content-Type": "text/plain;charset=utf-8",
        "Cache-Control": "public,max-age=3600",
      },
    });
  if (path === "/sitemap.xml") {
    const { results } = await env.DB.prepare(
      "SELECT slug,updated_at FROM products WHERE active=1 AND stock>0 ORDER BY slug",
    ).all<{ slug: string; updated_at: string }>();
    return new Response(sitemapXml(site, results), {
      headers: {
        "Content-Type": "application/xml;charset=utf-8",
        "Cache-Control": "public,max-age=3600",
      },
    });
  }
  if (/\.[a-z0-9]{2,6}$/i.test(path)) return env.ASSETS.fetch(req);
  if (
    !/^\/$|^\/(tienda|favoritos|nosotros|ayuda|privacidad|condiciones|admin)\/?$|^\/(disco|pedido)\/[a-z0-9-]+$/.test(
      path,
    )
  )
    return new Response("Página no encontrada", { status: 404 });
  const clean = cleanPath(path);
  const index = await env.ASSETS.fetch(new Request(new URL("/", url), req));
  let html = await index.text();
  let product: Product | null = null;
  if (clean.startsWith("/disco/")) {
    product = await env.DB.prepare(
      `SELECT ${publicColumns} FROM products WHERE slug=? AND active=1`,
    )
      .bind(clean.slice(7))
      .first<Product>();
    if (!product) return new Response("Disco no encontrado", { status: 404 });
  }
  const seo = pageSeo(site, url, product);
  let image = site + "/social-cover.png",
    preload = "",
    heading = "El Rinconcito del Rock",
    content = "",
    links = "";
  let schema: unknown = storeSchema(site, {
    name: env.STORE_NAME,
    instagram: env.INSTAGRAM_URL,
  });
  const publicPage = !seo.robots || seo.robots === "noindex,follow";
  if (product) {
    const p = product;
    if (p.image) {
      image = new URL(p.image, site).href;
      preload = p.image;
    }
    heading = displayTitle(p.artist) + " – " + displayTitle(p.title);
    schema = {
      "@context": "https://schema.org",
      "@type": "Product",
      name: p.title,
      brand: { "@type": "Brand", name: p.artist },
      sku: p.id,
      image: p.image ? [image] : undefined,
      description: seo.description,
      offers: {
        "@type": "Offer",
        priceCurrency: "CLP",
        price: p.price,
        availability:
          "https://schema.org/" + (p.stock > 0 ? "InStock" : "OutOfStock"),
        url: seo.canonical,
      },
    };
    content = `<article class="ssr-product"><p>${escapeHtml(seo.description)}</p><p><a href="/tienda">Ver todo el catálogo</a></p></article>`;
    links = crawlLinks({
      heading: "",
      products: [],
      categories: await ssrCategories(env),
    });
  } else if (clean === "/" || clean === "/tienda") {
    try {
      const home = clean === "/";
      const query = new URLSearchParams(home ? "" : url.search);
      if (home) {
        query.set("sort", "featured");
        query.set("available", "1");
        query.set("limit", "8");
      } else query.delete("limit");
      const [list, categories] = await Promise.all([
        queryProducts(new URL("/api/products?" + query, url), env),
        ssrCategories(env),
      ]);
      const first = home
        ? SPOTLIGHT_IDS.map((id) =>
            list.products.find((p) => p.id === id),
          ).find((p) => p?.image) || list.products.find((p) => p.image)
        : list.products[0];
      if (first?.image) preload = first.image;
      const pages = Math.ceil(list.total / list.limit);
      const pageLink = (n: number) => {
        const q = new URLSearchParams(url.search);
        if (n > 1) q.set("page", String(n));
        else q.delete("page");
        const s = q.toString();
        return "/tienda" + (s ? "?" + s : "");
      };
      if (!home) heading = "Catálogo de vinilos y CDs";
      links = crawlLinks({
        heading: home ? "Discos destacados" : "Discos en esta página",
        products: list.products,
        categories,
        next: !home && list.page < pages ? pageLink(list.page + 1) : undefined,
        previous: !home && list.page > 1 ? pageLink(list.page - 1) : undefined,
      });
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
    }
  } else if (clean !== "/") {
    heading = seo.title.split(" | ")[0];
  }
  if (!publicPage) heading = "El Rinconcito del Rock";
  html = html
    .replace(
      "<title>El Rinconcito del Rock</title>",
      `<title>${escapeHtml(seo.title)}</title>`,
    )
    .replace("<!--seo-->", headTags(seo, image, schema, preload))
    .replace(
      "<h1>El Rinconcito del Rock</h1>",
      `<h1>${escapeHtml(heading)}</h1>`,
    )
    .replace("<!--ssr-content-->", content)
    .replace("<!--ssr-links-->", links);
  if (seo.robots)
    html = html.replace(
      "<!--robots-->",
      `<meta name="robots" content="${seo.robots}">`,
    );
  return new Response(html, {
    status: index.status,
    headers: {
      "Content-Type": "text/html;charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}
// Public, identical-for-everyone GETs are served from Cloudflare's edge cache
// for a short time. The catalogue queries scan the whole products table, and
// D1 Free allows 5M rows read per day: without this, normal traffic plus
// crawlers exhausted the quota and took the store down. Stock stays safe:
// checkout and payment re-check each disc in D1, never through this cache.
const EDGE_TTL = 120;
const CACHED_API = new Set(["/api/store", "/api/products"]);
const CACHED_PAGE =
  /^\/$|^\/(tienda|nosotros|ayuda|privacidad|condiciones|sitemap\.xml)\/?$|^\/disco\/[a-z0-9-]+$/;
const isQuotaError = (e: unknown) =>
  e instanceof Error && /exceeded|row read limit|7500|too many requests/i.test(e.message);
async function cacheKey(req: Request, env: AppEnv, api: boolean) {
  if (api) return new Request(req.url);
  // HTML points at hashed asset files: tie the cached page to this deployment.
  const index = await env.ASSETS.fetch(new Request(new URL("/", req.url)));
  const build = index.headers.get("etag") || "0";
  return new Request(req.url + (req.url.includes("?") ? "&" : "?") + "__b=" + encodeURIComponent(build));
}
export default {
  async fetch(req, env, ctx) {
    const redirect = wwwRedirect(new URL(req.url), req.method, siteUrl(env));
    if (redirect) return redirect;
    const path = new URL(req.url).pathname;
    const isApi = path.startsWith("/api/");
    const cacheable =
      env.EDGE_CACHE !== "off" &&
      req.method === "GET" &&
      (isApi ? CACHED_API.has(path) : CACHED_PAGE.test(path));
    const cache = (caches as unknown as { default: Cache }).default;
    let key: Request | null = null;
    if (cacheable) {
      try {
        key = await cacheKey(req, env, isApi);
        const hit = await cache.match(key);
        if (hit) {
          const headers = new Headers(hit.headers);
          headers.set("Cache-Control", isApi ? "no-store" : "no-cache");
          headers.set("X-Edge-Cache", "HIT");
          return new Response(hit.body, { status: hit.status, headers });
        }
      } catch {
        key = null;
      }
    }
    let response: Response;
    try {
      response = isApi ? await api(req, env, ctx) : await page(req, env);
      if (key && response.status === 200) {
        const stored = new Response(response.clone().body, response);
        stored.headers.set("Cache-Control", `public, s-maxage=${EDGE_TTL}`);
        ctx.waitUntil(cache.put(key, stored).catch(() => {}));
      }
    } catch (e) {
      const expected = e instanceof HttpError;
      const quota = !expected && isQuotaError(e);
      if (!isApi) {
        // Never show raw JSON instead of the store: load the app, which shows
        // its own friendly notice when the catalogue cannot be reached.
        const index = await env.ASSETS.fetch(new Request(new URL("/", req.url)));
        response = new Response(index.body, {
          status: quota ? 503 : 200,
          headers: { "Content-Type": "text/html;charset=utf-8", "Cache-Control": "no-cache" },
        });
      } else
      response = json(
        {
          error: expected
            ? e.message
            : quota
              ? "Las compras en línea están pausadas por unas horas por mucho tráfico. Para reservar ahora, escríbenos por Instagram @elrinconcitodelrock."
              : "Ocurrió un problema. Inténtalo de nuevo.",
        },
        expected ? e.status : quota ? 503 : 500,
      );
      if (!expected)
        console.error(
          JSON.stringify({
            event: "request_error",
            path: new URL(req.url).pathname,
            error: e instanceof Error ? e.message : "unknown",
          }),
        );
    }
    const headers = new Headers(response.headers);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("X-Frame-Options", "DENY");
    // The camera is used only by the barcode scanner of the private panel.
    headers.set(
      "Permissions-Policy",
      "camera=(self),microphone=(),geolocation=()",
    );
    headers.set(
      "Content-Security-Policy",
      // Cloudflare Web Analytics (injected by Cloudflare on the zone) is allowed:
      // blocking it only produced a console error on every page.
      "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self' https://cloudflareinsights.com; frame-src https://www.openstreetmap.org; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    );
    if (new URL(req.url).protocol === "https:")
      headers.set(
        "Strict-Transport-Security",
        "max-age=31536000; includeSubDomains",
      );
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        await reconcilePendingPayments(env);
        await expireReservations(env);
        await env.DB.prepare("DELETE FROM rate_limits WHERE reset_at < ?")
          .bind(Math.floor(Date.now() / 1000) - 86400)
          .run();
      })(),
    );
  },
} satisfies ExportedHandler<AppEnv>;

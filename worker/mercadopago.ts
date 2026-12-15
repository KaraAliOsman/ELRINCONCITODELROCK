// Mercado Pago Checkout Pro client. No Worker bindings here: plain fetch and
// Web Crypto, so the rules can be read (and tested) on their own.
//
// Security model:
// - The buyer is redirected to Mercado Pago; card data never touches this site.
// - A notification only says "look at payment X". The payment is always read
//   back from the Mercado Pago API with our access token, and the order is
//   confirmed only when that payment is approved, in CLP, for the exact total
//   and for this order (external_reference). A browser return never confirms.
// - When MP_WEBHOOK_SECRET is configured, the x-signature header is checked
//   and mismatches are logged; confirmation still depends only on the API.

export type MpEnv = {
  MP_ACCESS_TOKEN?: string;
  MP_WEBHOOK_SECRET?: string;
  /** Only for local tests against a mock server. */
  MP_API_BASE?: string;
};

export type MpPayment = {
  id: number | string;
  status: string;
  status_detail?: string;
  external_reference?: string | null;
  transaction_amount: number;
  currency_id: string;
  payment_type_id?: string;
  payment_method_id?: string;
  date_approved?: string | null;
  live_mode?: boolean;
};

export type PreferenceOrder = {
  id: string;
  code: string;
  customer_name: string;
  email: string;
  shipping_cost: number | null;
  expires_at: string;
  items: {
    product_id: string;
    artist: string;
    title: string;
    format: string;
    quantity: number;
    unit_price: number;
  }[];
};

export class MpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const mpConfigured = (env: MpEnv) =>
  typeof env.MP_ACCESS_TOKEN === "string" &&
  env.MP_ACCESS_TOKEN.trim().length > 20;

const base = (env: MpEnv) =>
  (env.MP_API_BASE || "https://api.mercadopago.com").replace(/\/$/, "");

async function call<T>(
  env: MpEnv,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  if (!mpConfigured(env))
    throw new MpError(503, "Mercado Pago no está configurado.");
  const response = await fetch(base(env) + path, {
    ...init,
    headers: {
      Authorization: "Bearer " + env.MP_ACCESS_TOKEN!.trim(),
      "Content-Type": "application/json",
      ...init.headers,
    },
  });
  const data = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok)
    throw new MpError(
      response.status,
      typeof data.message === "string" ? data.message : "Mercado Pago error",
    );
  return data as T;
}

/** Mercado Pago expects an explicit offset, e.g. 2026-12-15T01:00:00.000-00:00 */
const mpDate = (d: Date) => d.toISOString().replace("Z", "-00:00");

/** Total the buyer must pay online: discs plus shipping when it is known. */
export const orderTotal = (subtotal: number, shipping: number | null) =>
  subtotal + (shipping ?? 0);

export async function createPreference(
  env: MpEnv,
  order: PreferenceOrder,
  origin: string,
  attempt: string,
) {
  const https = origin.startsWith("https://");
  const back = (state: string) =>
    `${origin}/pedido/${order.id}?pago=${state}`;
  const items = order.items.map((i) => ({
    id: i.product_id.slice(0, 250),
    title: `${i.artist} — ${i.title}`.slice(0, 250),
    description: i.format.slice(0, 250),
    category_id: "others",
    quantity: i.quantity,
    unit_price: i.unit_price,
    currency_id: "CLP",
  }));
  if (order.shipping_cost && order.shipping_cost > 0)
    items.push({
      id: "despacho",
      title: "Despacho",
      description: "Envío del pedido " + order.code,
      category_id: "others",
      quantity: 1,
      unit_price: order.shipping_cost,
      currency_id: "CLP",
    });
  // Close the checkout a few minutes before the stock reservation ends, so a
  // payment can never be approved for discs that were already released.
  const closes = new Date(new Date(order.expires_at).getTime() - 5 * 60000);
  const body = {
    items,
    payer: { name: order.customer_name, email: order.email },
    external_reference: order.id,
    metadata: { order_code: order.code },
    back_urls: {
      success: back("aprobado"),
      pending: back("pendiente"),
      failure: back("rechazado"),
    },
    ...(https
      ? {
          auto_return: "approved",
          notification_url: origin + "/api/payments/mercadopago/webhook",
        }
      : {}),
    statement_descriptor: "RINCONCITO ROCK",
    // Only approved or rejected: no payments left "in process" for days.
    binary_mode: true,
    payment_methods: {
      excluded_payment_types: [{ id: "ticket" }, { id: "atm" }],
      installments: 12,
    },
    expires: true,
    expiration_date_from: mpDate(new Date(Date.now() - 60000)),
    expiration_date_to: mpDate(closes),
  };
  const r = await call<{ id: string; init_point: string }>(
    env,
    "/checkout/preferences",
    {
      method: "POST",
      headers: { "X-Idempotency-Key": attempt },
      body: JSON.stringify(body),
    },
  );
  if (!r.init_point || !/^https:\/\//.test(r.init_point))
    throw new MpError(502, "Mercado Pago no devolvió un enlace de pago.");
  return { id: r.id, url: r.init_point };
}

export function getPayment(env: MpEnv, id: string) {
  if (!/^\d{1,20}$/.test(id)) throw new MpError(400, "Pago inválido.");
  return call<MpPayment>(env, "/v1/payments/" + id);
}

export async function searchPayments(env: MpEnv, orderId: string) {
  const r = await call<{ results: MpPayment[] }>(
    env,
    "/v1/payments/search?sort=date_created&criteria=desc&limit=20&external_reference=" +
      encodeURIComponent(orderId),
  );
  return r.results || [];
}

const hex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

function sameText(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Checks Mercado Pago's x-signature header.
 * Returns null when there is no signature to check, true/false otherwise.
 * Manifest: id:[data.id];request-id:[x-request-id];ts:[ts];
 */
export async function checkSignature(
  headers: Headers,
  url: URL,
  secret: string | undefined,
): Promise<boolean | null> {
  const header = headers.get("x-signature");
  if (!header || !secret) return null;
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const [k, ...v] = p.split("=");
      return [k.trim(), v.join("=").trim()];
    }),
  );
  const ts = parts.ts || "",
    v1 = (parts.v1 || "").toLowerCase();
  if (!ts || !/^[0-9a-f]{64}$/.test(v1)) return false;
  let dataId = url.searchParams.get("data.id") || "";
  if (/^[a-z0-9]+$/i.test(dataId)) dataId = dataId.toLowerCase();
  const requestId = headers.get("x-request-id") || "";
  const manifest =
    (dataId ? `id:${dataId};` : "") +
    (requestId ? `request-id:${requestId};` : "") +
    `ts:${ts};`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret.trim()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expected = hex(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(manifest)),
  );
  return sameText(expected, v1);
}

/** Payment id from any notification shape Mercado Pago sends. */
export function notificationPaymentId(
  url: URL,
  payload: Record<string, unknown> | null,
): string {
  const type =
    url.searchParams.get("type") ||
    url.searchParams.get("topic") ||
    (typeof payload?.type === "string" ? payload.type : "") ||
    (typeof payload?.topic === "string" ? payload.topic : "");
  if (type && type !== "payment") return "";
  const data = payload?.data as { id?: unknown } | undefined;
  const id =
    url.searchParams.get("data.id") ||
    url.searchParams.get("id") ||
    (data?.id !== undefined ? String(data.id) : "");
  return /^\d{1,20}$/.test(id) ? id : "";
}

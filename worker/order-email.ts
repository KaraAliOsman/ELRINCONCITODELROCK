// Owner notification for new web orders. Pure helpers (no Worker imports) so
// scripts/test-store.mjs can import this file directly and check its output.

export const ORDER_EMAIL_FROM = "pedidos@el-rinconcito-del-rock.cl";
const STORE_NAME = "El Rinconcito del Rock";

export type OrderEmailItem = {
  artist: string;
  title: string;
  format: string;
  quantity: number;
  unitPrice: number;
};
export type OrderEmailData = {
  code: string;
  createdAt: Date;
  expiresAt: string;
  customerName: string;
  email: string;
  phone: string;
  delivery: string;
  address: string;
  city: string;
  region: string;
  notes: string;
  items: OrderEmailItem[];
  subtotal: number;
  /** null: the shipping cost is still to be agreed with the buyer. */
  shipping: number | null;
  adminUrl: string;
  /** Defaults to an unpaid reservation. */
  statusLabel?: string;
  /** Defaults to "Nuevo pedido". */
  subjectPrefix?: string;
};
type EmailBuilder = {
  from: { name: string; email: string };
  to: string;
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
};
export type OrderEmailEnv = {
  EMAIL?: { send(message: EmailBuilder): Promise<unknown> };
  OWNER_EMAIL?: string;
};
type Logger = Pick<Console, "error" | "warn" | "log">;

const EMAIL_PATTERN = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

export function escapeHtml(value: unknown) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
}
/** One line, no control characters: safe for an email header. */
export function headerText(value: unknown, max = 120) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}
export function clp(n: number) {
  return new Intl.NumberFormat("es-CL", {
    style: "currency",
    currency: "CLP",
    maximumFractionDigits: 0,
  }).format(n);
}
export function chileTime(value: Date | string) {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return "";
  return (
    new Intl.DateTimeFormat("es-CL", {
      timeZone: "America/Santiago",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(date) + " (hora de Chile)"
  );
}

export function buildOrderEmail(d: OrderEmailData) {
  const subject = headerText(
    `${headerText(d.subjectPrefix || "Nuevo pedido", 40)} ${headerText(d.code, 40)} - ${headerText(d.customerName)}`,
    200,
  );
  const deliveryLabel =
    d.delivery === "shipping" ? "Despacho" : "Retiro en tienda";
  const total = d.subtotal + (d.shipping ?? 0);
  const shippingLabel =
    d.delivery !== "shipping"
      ? "Sin costo (retiro)"
      : d.shipping === null
        ? "A coordinar con el comprador"
        : clp(d.shipping);
  const totalLabel =
    d.delivery === "shipping" && d.shipping === null
      ? `${clp(total)} + despacho a coordinar`
      : clp(total);
  const lines = d.items.map((i) => ({
    ...i,
    lineTotal: i.unitPrice * i.quantity,
  }));
  const dash = (v: string) => (v ? v : "—");
  const status = d.statusLabel || "Reservado, sin pago";
  const details: [string, string][] = [
    ["Código del pedido", d.code],
    ["Fecha", chileTime(d.createdAt)],
    ["Estado", status],
    ...(d.statusLabel
      ? []
      : ([["La reserva vence", chileTime(d.expiresAt)]] as [string, string][])),
  ];
  const buyer: [string, string][] = [
    ["Nombre", d.customerName],
    ["Correo", d.email],
    ["Teléfono", d.phone],
  ];
  const delivery: [string, string][] = [
    ["Tipo de entrega", deliveryLabel],
    ["Dirección", dash(d.address)],
    ["Ciudad", dash(d.city)],
    ["Región", dash(d.region)],
    ["Notas", dash(d.notes)],
  ];

  const textBlock = (title: string, rows: [string, string][]) =>
    [title, ...rows.map(([k, v]) => `${k}: ${v}`)].join("\n");
  const text = [
    `Nuevo pedido en ${STORE_NAME}`,
    "",
    textBlock("PEDIDO", details),
    "",
    textBlock("COMPRADOR", buyer),
    "",
    textBlock("ENTREGA", delivery),
    "",
    "PRODUCTOS",
    ...lines.map(
      (i) =>
        `- ${i.artist} — ${i.title} (${i.format}) · ${i.quantity} × ${clp(i.unitPrice)} = ${clp(i.lineTotal)}`,
    ),
    "",
    `Subtotal: ${clp(d.subtotal)}`,
    `Despacho: ${shippingLabel}`,
    `Total: ${totalLabel}`,
    "",
    `Ver el pedido en el panel: ${d.adminUrl}`,
    "",
    "Responde a este correo para escribirle directamente al comprador.",
  ].join("\n");

  const cell = "padding:6px 10px;border-bottom:1px solid #e5e5e5;";
  const htmlRows = (rows: [string, string][]) =>
    rows
      .map(
        ([k, v]) =>
          `<tr><th style="${cell}text-align:left;color:#555;font-weight:600;width:38%;vertical-align:top">${escapeHtml(k)}</th><td style="${cell}white-space:pre-wrap">${escapeHtml(v)}</td></tr>`,
      )
      .join("");
  const section = (title: string, rows: [string, string][]) =>
    `<h2 style="font-size:16px;margin:24px 0 8px">${escapeHtml(title)}</h2><table role="presentation" style="border-collapse:collapse;width:100%;font-size:14px">${htmlRows(rows)}</table>`;
  const productRows = lines
    .map(
      (i) =>
        `<tr><td style="${cell}">${escapeHtml(i.artist)}</td><td style="${cell}">${escapeHtml(i.title)}</td><td style="${cell}">${escapeHtml(i.format)}</td><td style="${cell}text-align:right">${i.quantity}</td><td style="${cell}text-align:right;white-space:nowrap">${escapeHtml(clp(i.unitPrice))}</td><td style="${cell}text-align:right;white-space:nowrap">${escapeHtml(clp(i.lineTotal))}</td></tr>`,
    )
    .join("");
  const head = (label: string, right = false) =>
    `<th style="${cell}text-align:${right ? "right" : "left"};background:#f4f4f1">${label}</th>`;
  const totals: [string, string][] = [
    ["Subtotal", clp(d.subtotal)],
    ["Despacho", shippingLabel],
    ["Total", totalLabel],
  ];
  const html = `<!doctype html><html lang="es"><body style="margin:0;padding:24px;background:#ffffff;color:#111;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:720px;margin:0 auto">
<h1 style="font-size:20px;margin:0 0 4px">${escapeHtml(d.subjectPrefix || "Nuevo pedido")} ${escapeHtml(d.code)}</h1>
<p style="margin:0;color:#555">${escapeHtml(STORE_NAME)} · ${escapeHtml(status)}</p>
${section("Pedido", details)}
${section("Comprador", buyer)}
${section("Entrega", delivery)}
<h2 style="font-size:16px;margin:24px 0 8px">Productos</h2>
<table style="border-collapse:collapse;width:100%;font-size:14px"><thead><tr>${head("Artista")}${head("Título")}${head("Formato")}${head("Cantidad", true)}${head("Precio unitario", true)}${head("Total", true)}</tr></thead><tbody>${productRows}</tbody></table>
<table role="presentation" style="border-collapse:collapse;margin:12px 0 0 auto;font-size:14px">${totals
    .map(
      ([k, v], i) =>
        `<tr><td style="padding:4px 10px;text-align:right;${i === 2 ? "font-weight:700" : "color:#555"}">${escapeHtml(k)}</td><td style="padding:4px 10px;text-align:right;white-space:nowrap;${i === 2 ? "font-weight:700" : ""}">${escapeHtml(v)}</td></tr>`,
    )
    .join("")}</table>
<p style="margin:28px 0 8px"><a href="${escapeHtml(d.adminUrl)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:12px 18px;border-radius:4px">Abrir el panel de pedidos</a></p>
<p style="margin:16px 0 0;color:#777;font-size:12px">Responde a este correo para escribirle directamente al comprador.</p>
</div></body></html>`;
  return { subject, text, html };
}

/**
 * Sends the owner notification. Never throws: a missing configuration or a
 * failed send is only logged, so the order itself is never affected.
 */
export async function notifyOwner(
  env: OrderEmailEnv,
  d: OrderEmailData,
  log: Logger = console,
): Promise<"sent" | "skipped" | "failed"> {
  try {
    const owner = (env.OWNER_EMAIL || "").trim();
    const reason = !env.EMAIL
      ? "missing_email_binding"
      : !owner
        ? "missing_owner_email"
        : !EMAIL_PATTERN.test(owner)
          ? "invalid_owner_email"
          : "";
    if (reason) {
      log.warn(
        JSON.stringify({ event: "order_email_skipped", order: d.code, reason }),
      );
      return "skipped";
    }
    const { subject, text, html } = buildOrderEmail(d);
    const replyTo = EMAIL_PATTERN.test(d.email) ? d.email : undefined;
    await env.EMAIL!.send({
      from: { name: STORE_NAME, email: ORDER_EMAIL_FROM },
      to: owner,
      ...(replyTo ? { replyTo } : {}),
      subject,
      text,
      html,
    });
    log.log(JSON.stringify({ event: "order_email_sent", order: d.code }));
    return "sent";
  } catch (e) {
    log.error(
      JSON.stringify({
        event: "order_email_failed",
        order: d.code,
        error: e instanceof Error ? e.message : "unknown",
        code:
          e && typeof e === "object" && "code" in e
            ? String((e as { code: unknown }).code)
            : undefined,
      }),
    );
    return "failed";
  }
}

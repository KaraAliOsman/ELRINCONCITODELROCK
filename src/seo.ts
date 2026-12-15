// Titles and descriptions for search engines. Shared by the Worker (initial
// HTML) and the React app (document.title), so both always agree.
import { displayTitle, formatLabel, type Product } from "./types.ts";

export const STORE = "El Rinconcito del Rock";
/** Discs shown first in the home page spotlight, when they are available. */
export const SPOTLIGHT_IDS = ["ven-0509", "ves-0324", "ven-0573"];

export const PAGE_META: Record<string, { title: string; description: string }> =
  {
    "/": {
      title: "Vinilos y CDs en Concepción | El Rinconcito del Rock",
      description:
        "Tienda de vinilos y CDs en Freire 1119, Concepción: rock chileno e internacional, metal y más. Reserva en línea y retira en tienda o recibe en todo Chile.",
    },
    "/tienda": {
      title: "Catálogo de vinilos y CDs disponibles | El Rinconcito del Rock",
      description:
        "Explora el catálogo de vinilos y CDs con stock real: rock, metal, pop y música chilena. Busca por artista o álbum, reserva en línea y retira en Concepción.",
    },
    "/nosotros": {
      title:
        "Nuestra tienda en Freire 1119, Concepción | El Rinconcito del Rock",
      description:
        "Visita El Rinconcito del Rock en Freire 1119, Concepción. Abrimos de lunes a sábado, 11:00 a 13:00 y 13:40 a 18:30. Vinilos, CDs y envíos a todo Chile.",
    },
    "/ayuda": {
      title: "Ayuda: reservas, pagos, retiro y envíos | El Rinconcito del Rock",
      description:
        "Resuelve tus dudas sobre cómo reservar discos, pagar, retirar en la tienda de Concepción o recibir tu pedido con envío a todo Chile. Preguntas frecuentes.",
    },
    "/privacidad": {
      title: "Política de privacidad y uso de datos | El Rinconcito del Rock",
      description:
        "Conoce qué datos personales pide El Rinconcito del Rock al reservar o comprar discos, para qué los usamos, cuánto tiempo se guardan y cómo ejercer tus derechos.",
    },
    "/condiciones": {
      title: "Condiciones de reserva, compra y envío | El Rinconcito del Rock",
      description:
        "Condiciones para reservar y comprar vinilos y CDs en El Rinconcito del Rock: vigencia de reservas, pagos, retiro en Concepción, despachos y cancelaciones.",
    },
    "/favoritos": {
      title: "Tus discos favoritos | El Rinconcito del Rock",
      description:
        "Los vinilos y CDs que guardaste en este navegador. Revisa su disponibilidad y agrégalos a tu bolsa para reservarlos en El Rinconcito del Rock.",
    },
  };

function fit(text: string, max: number) {
  if (text.length <= max) return text;
  return text.slice(0, max - 1).replace(/[\s,.;:—-]+\S*$/, "") + "…";
}

/** About 60 characters: "Artista – Álbum (Vinilo) | El Rinconcito del Rock". */
export function productTitle(p: Pick<Product, "artist" | "title" | "content">) {
  const base = `${displayTitle(p.artist)} – ${displayTitle(p.title)} (${formatLabel(p)})`;
  const full = `${base} | ${STORE}`;
  if (full.length <= 68) return full;
  return fit(base, 62);
}

/** About 155 characters, built only from catalogue data. */
export function productDescription(
  p: Pick<Product, "artist" | "title" | "content" | "price" | "stock">,
) {
  const price = "$" + p.price.toLocaleString("es-CL");
  const state = p.stock > 0 ? "Disponible" : "Agotado por ahora";
  const tail = ` ${price}. ${state} en El Rinconcito del Rock, Concepción: retiro en tienda o envío a todo Chile.`;
  const head = fit(
    `${formatLabel(p)} ${displayTitle(p.title)} de ${displayTitle(p.artist)}`,
    Math.max(40, 159 - tail.length),
  );
  return (head.endsWith("…") ? head : head + ".") + tail;
}

// Chat assistant for the owner, in the private panel. Talks to
// /api/admin/assistant (OpenRouter free models on the server). Changes come
// back as cards and only happen when the owner presses Confirmar.
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowUp,
  Check,
  Download,
  FileSpreadsheet,
  Paperclip,
  RotateCcw,
  X,
} from "lucide-react";
import Bloub, { type BloubState } from "./Bloub";
import ExcelSync from "./ExcelSync";
import { api } from "./api";
import { downloadInventoryExcel } from "./inventoryExport";
import { displayTitle, money } from "./types";

type Product = {
  id: string;
  artist: string;
  title: string;
  format: string;
  price: number;
  stock: number;
  active: number;
};
type Action =
  | { id: string; type: "precio"; product: Product; price: number }
  | { id: string; type: "stock"; product: Product; stock: number }
  | { id: string; type: "ocultar" | "mostrar"; product: Product }
  | {
      id: string;
      type: "crear";
      nuevo: { artist: string; title: string; format: string; content: string; language: string; price: number; stock: number };
    }
  | { id: string; type: "exportar"; filtro: { formato?: "vinilo" | "cd"; solo_con_stock?: boolean } };
type Status = "pending" | "busy" | "done" | "dismissed" | "error";
type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  actions?: Action[];
  status?: Record<string, Status>;
  notes?: Record<string, string>;
  file?: File;
};

const STORE = "rdr-assistant-v1";
const SUGGESTIONS = [
  "¿Qué discos se están agotando?",
  "¿Cuánto vendí esta semana?",
  "Busca los vinilos de Los Bunkers",
  "Descárgame el inventario en Excel",
];
const uid = () => crypto.randomUUID();
/** Minimal, safe rendering of the model's text: **bold** and line breaks. */
function Rich({ text }: { text: string }) {
  return (
    <p>
      {text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
        part.startsWith("**") && part.endsWith("**") ? (
          <strong key={i}>{part.slice(2, -2)}</strong>
        ) : (
          part.replace(/`([^`]+)`/g, "$1")
        ),
      )}
    </p>
  );
}
const name = (p: { artist: string; title: string }) =>
  `${displayTitle(p.artist)} — ${displayTitle(p.title)}`;

function describe(a: Action) {
  switch (a.type) {
    case "precio":
      return { title: "Cambiar precio", detail: `${name(a.product)}: ${money(a.product.price)} → ${money(a.price)}` };
    case "stock":
      return { title: "Cambiar cantidad", detail: `${name(a.product)}: ${a.product.stock} → ${a.stock} unidades` };
    case "ocultar":
      return { title: "Quitar de la web", detail: `${name(a.product)} (se guarda su historial)` };
    case "mostrar":
      return { title: "Volver a mostrar en la web", detail: name(a.product) };
    case "crear":
      return {
        title: "Agregar disco nuevo",
        detail: `${name(a.nuevo)} · ${a.nuevo.format === "cd" ? "CD" : "Vinilo"} ${a.nuevo.content} · ${money(a.nuevo.price)} · ${a.nuevo.stock} u.`,
      };
    case "exportar":
      return {
        title: "Descargar Excel del inventario",
        detail: [
          a.filtro.formato === "vinilo" ? "Solo vinilos" : a.filtro.formato === "cd" ? "Solo CDs" : "Vinilos y CDs",
          a.filtro.solo_con_stock ? "solo con stock" : "todo el catálogo",
        ].join(", "),
      };
  }
}

export default function Assistant({ onChanged }: { onChanged: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(STORE) || "[]") as Message[];
      return saved.filter((m) => !m.file);
    } catch {
      return [];
    }
  });
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [mood, setMood] = useState<BloubState>("idle");
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const attach = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      sessionStorage.setItem(
        STORE,
        JSON.stringify(messages.filter((m) => !m.file).slice(-40)),
      );
    } catch {
      /* optional */
    }
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" });
  }, [messages]);
  useEffect(() => {
    if (open) setTimeout(() => field.current?.focus(), 60);
  }, [open]);
  useEffect(() => {
    if (mood === "idle" || mood === "thinking") return;
    const t = setTimeout(() => setMood("idle"), 1800);
    return () => clearTimeout(t);
  }, [mood]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);

  async function send(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    const next = [...messages, { id: uid(), role: "user" as const, content: q }];
    setMessages(next);
    setText("");
    setBusy(true);
    setMood("thinking");
    try {
      const r = await api<{ reply: string; actions: Action[] }>("/api/admin/assistant", {
        method: "POST",
        body: JSON.stringify({
          messages: next
            .filter((m) => !m.file)
            .slice(-16)
            .map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      setMessages((m) => [
        ...m,
        {
          id: uid(),
          role: "assistant",
          content: r.reply,
          actions: r.actions,
          status: Object.fromEntries(r.actions.map((a) => [a.id, "pending" as Status])),
          notes: {},
        },
      ]);
      setMood("notify");
    } catch (e) {
      setMessages((m) => [
        ...m,
        { id: uid(), role: "assistant", content: (e as Error).message },
      ]);
      setMood("alert");
    } finally {
      setBusy(false);
    }
  }

  function mark(messageId: string, actionId: string, status: Status, note?: string) {
    setMessages((all) =>
      all.map((m) =>
        m.id === messageId
          ? {
              ...m,
              status: { ...m.status, [actionId]: status },
              notes: note ? { ...m.notes, [actionId]: note } : m.notes,
            }
          : m,
      ),
    );
  }

  async function confirm(message: Message, a: Action) {
    mark(message.id, a.id, "busy");
    try {
      if (a.type === "exportar") {
        const n = await downloadInventoryExcel(a.filtro);
        mark(message.id, a.id, "done", `Descargado: ${n.toLocaleString("es-CL")} discos.`);
      } else {
        const r = await api<{ message: string }>("/api/admin/assistant/apply", {
          method: "POST",
          body: JSON.stringify({
            action: {
              type: a.type,
              productId: "product" in a ? a.product.id : undefined,
              price: a.type === "precio" ? a.price : undefined,
              stock: a.type === "stock" ? a.stock : undefined,
              nuevo: a.type === "crear" ? a.nuevo : undefined,
            },
          }),
        });
        mark(message.id, a.id, "done", r.message);
        onChanged(r.message);
      }
      setMood("wink");
    } catch (e) {
      mark(message.id, a.id, "error", (e as Error).message);
      setMood("alert");
    }
  }

  async function confirmAll(message: Message) {
    for (const a of message.actions || [])
      if (message.status?.[a.id] === "pending") await confirm(message, a);
  }

  function attachExcel(file?: File) {
    if (!file) return;
    setMessages((m) => [
      ...m,
      { id: uid(), role: "user", content: `Excel adjunto: ${file.name}` },
      { id: uid(), role: "assistant", content: "Revisé tu Excel. Esto es lo que cambiaría:", file },
    ]);
    if (attach.current) attach.current.value = "";
    setMood("notify");
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void send(text);
  }

  return (
    <>
      <button
        className={`assistant-launcher ${open ? "hidden" : ""}`}
        onClick={() => setOpen(true)}
        aria-label="Abrir el asistente Bloub"
      >
        <Bloub state={busy ? "thinking" : mood} size={46} />
        <span>Pregúntale a Bloub</span>
      </button>
      {open && (
        <section className="assistant-panel" aria-label="Asistente Bloub" role="dialog">
          <header>
            <Bloub state={busy ? "thinking" : mood} size={42} />
            <div>
              <strong>Bloub</strong>
              <small>{busy ? "Pensando…" : "Tu asistente de inventario"}</small>
            </div>
            <button
              className="icon-button"
              title="Nueva conversación"
              aria-label="Nueva conversación"
              onClick={() => setMessages([])}
              disabled={busy}
            >
              <RotateCcw size={17} />
            </button>
            <button className="icon-button" aria-label="Cerrar asistente" onClick={() => setOpen(false)}>
              <X size={19} />
            </button>
          </header>
          <div className="assistant-messages" ref={list} aria-live="polite">
            {!messages.length && (
              <div className="assistant-welcome">
                <p>
                  ¡Hola! Soy Bloub. Puedo buscar discos, decirte qué se está
                  agotando, cambiar precios y cantidades, agregar o quitar discos
                  y trabajar con tu Excel. Pídemelo como se lo dirías a una
                  persona.
                </p>
                <p className="muted">
                  Nada cambia sin que tú lo confirmes.
                </p>
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`bubble ${m.role}`}>
                {m.content && <Rich text={m.content} />}
                {m.file && (
                  <div className="assistant-excel">
                    <ExcelSync
                      initialFile={m.file}
                      onDone={(msg) => {
                        onChanged(msg);
                        setMood("wink");
                      }}
                    />
                  </div>
                )}
                {!!m.actions?.length && (
                  <div className="assistant-actions">
                    {m.actions.map((a) => {
                      const d = describe(a);
                      const st = m.status?.[a.id] || "pending";
                      return (
                        <div key={a.id} className={`action-card ${st}`}>
                          <div>
                            <strong>
                              {a.type === "exportar" ? <FileSpreadsheet size={15} /> : null} {d.title}
                            </strong>
                            <span>{d.detail}</span>
                            {m.notes?.[a.id] && <em>{m.notes[a.id]}</em>}
                          </div>
                          {st === "pending" || st === "error" ? (
                            <div className="action-buttons">
                              <button className="button small red" onClick={() => void confirm(m, a)}>
                                {a.type === "exportar" ? (
                                  <>
                                    <Download size={15} /> Descargar
                                  </>
                                ) : (
                                  <>
                                    <Check size={15} /> {st === "error" ? "Reintentar" : "Confirmar"}
                                  </>
                                )}
                              </button>
                              {st === "pending" && (
                                <button
                                  className="text-link"
                                  onClick={() => mark(m.id, a.id, "dismissed")}
                                >
                                  Descartar
                                </button>
                              )}
                            </div>
                          ) : (
                            <span className="action-state">
                              {st === "busy" ? "Aplicando…" : st === "done" ? "Hecho" : "Descartado"}
                            </span>
                          )}
                        </div>
                      );
                    })}
                    {m.actions.filter((a) => a.type !== "exportar" && m.status?.[a.id] === "pending").length > 1 && (
                      <button className="button small outline" onClick={() => void confirmAll(m)}>
                        <Check size={15} /> Confirmar todos
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
            {busy && (
              <div className="bubble assistant typing" aria-label="Bloub está escribiendo">
                <i />
                <i />
                <i />
              </div>
            )}
          </div>
          {!messages.length && (
            <div className="assistant-suggestions">
              {SUGGESTIONS.map((s) => (
                <button key={s} onClick={() => void send(s)} disabled={busy}>
                  {s}
                </button>
              ))}
            </div>
          )}
          <form className="assistant-input" onSubmit={submit}>
            <button
              type="button"
              className="icon-button"
              aria-label="Adjuntar Excel de stock"
              title="Adjuntar tu Excel de stock (.xlsx)"
              onClick={() => attach.current?.click()}
            >
              <Paperclip size={19} />
            </button>
            <input
              ref={attach}
              type="file"
              accept=".xlsx"
              hidden
              onChange={(e) => attachExcel(e.target.files?.[0])}
            />
            <textarea
              ref={field}
              rows={1}
              value={text}
              maxLength={2000}
              placeholder="Escribe aquí… (ej: sube a $15.990 el CD de Soda Stereo)"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(text);
                }
              }}
            />
            <button className="send" disabled={busy || !text.trim()} aria-label="Enviar">
              <ArrowUp size={19} />
            </button>
          </form>
        </section>
      )}
    </>
  );
}

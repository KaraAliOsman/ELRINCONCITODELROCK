// "Drop your Excel" for the owner: read the workbook in the browser, show what
// will change, apply it in small batches. Only stock sheets are read; nothing
// else from the file leaves the computer.
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  AlertTriangle,
  Check,
  FileSpreadsheet,
  RefreshCw,
  Upload,
} from "lucide-react";
import { api } from "./api";
import {
  parseWorkbook,
  planSync,
  type ExcelIssue,
  type ExcelItem,
  type SiteProduct,
} from "./stockSync";
import { IMPORT_BATCH_SIZE, displayTitle, money } from "./types";

type Loaded = {
  file: string;
  items: ExcelItem[];
  issues: ExcelIssue[];
  used: string[];
  ignored: string[];
  products: SiteProduct[];
};
type Result = { updated: number; skipped: number; created: number };
const CREATE_BATCH = 15;

export default function ExcelSync({
  onDone,
  initialFile,
}: {
  onDone: (message: string) => void;
  /** A file attached elsewhere (the assistant chat): read it right away. */
  initialFile?: File;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null),
    [markMissing, setMarkMissing] = useState(true),
    [reading, setReading] = useState(false),
    [over, setOver] = useState(false),
    [error, setError] = useState(""),
    [progress, setProgress] = useState<{ done: number; total: number } | null>(null),
    [result, setResult] = useState<Result | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (initialFile) void read(initialFile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile]);
  const plan = useMemo(
    () => (loaded ? planSync(loaded.items, loaded.products, { markMissing }) : null),
    [loaded, markMissing],
  );
  const groups = useMemo(() => {
    if (!plan) return null;
    return {
      price: plan.updates.filter((u) => u.item && u.price !== u.product.price),
      stock: plan.updates.filter((u) => u.item && u.stock !== u.product.stock),
      missing: plan.updates.filter((u) => !u.item),
    };
  }, [plan]);

  async function read(file?: File) {
    if (!file) return;
    setError("");
    setResult(null);
    setLoaded(null);
    if (!/\.xlsx$/i.test(file.name)) {
      setError(
        /\.xls$/i.test(file.name)
          ? "Ese archivo es del Excel antiguo (.xls). En Excel: Archivo → Guardar como → Libro de Excel (.xlsx), y súbelo de nuevo."
          : "Sube el archivo de Excel del stock (.xlsx).",
      );
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError("El archivo es demasiado grande (máximo 15 MB).");
      return;
    }
    setReading(true);
    try {
      const [{ default: readExcel }, snapshot] = await Promise.all([
        import("read-excel-file/browser"),
        api<{ products: SiteProduct[] }>("/api/admin/inventory/snapshot"),
      ]);
      const sheets = (await readExcel(file)) as {
        sheet: string;
        data: unknown[][];
      }[];
      const parsed = parseWorkbook(sheets);
      if (!parsed.used.length)
        throw new Error(
          "No encontramos hojas de stock. Los nombres deben decir VINILOS o CDS (por ejemplo «VINILOS EN ESPAÑOL»).",
        );
      setLoaded({ file: file.name, ...parsed, products: snapshot.products });
    } catch (e) {
      setError((e as Error).message || "No pudimos leer el archivo.");
    } finally {
      setReading(false);
      if (input.current) input.current.value = "";
    }
  }

  async function apply() {
    if (!plan || !loaded) return;
    const updates = plan.updates;
    const creates = plan.creates;
    const total = updates.length + creates.length;
    let done = 0,
      updated = 0,
      skipped = 0,
      created = 0;
    setProgress({ done, total });
    setError("");
    try {
      for (let i = 0; i < updates.length; i += IMPORT_BATCH_SIZE) {
        const rows = updates.slice(i, i + IMPORT_BATCH_SIZE).map((u) => ({
          id: u.product.id,
          price: u.price,
          stock: u.stock,
          version: u.product.version,
        }));
        const r = await api<{ updated: number; total: number }>(
          "/api/admin/import",
          { method: "POST", body: JSON.stringify({ rows, reason: "excel" }) },
        );
        updated += r.updated;
        skipped += r.total - r.updated;
        done += rows.length;
        setProgress({ done, total });
      }
      for (let i = 0; i < creates.length; i += CREATE_BATCH) {
        const products = creates.slice(i, i + CREATE_BATCH);
        await api("/api/admin/products/batch", {
          method: "POST",
          body: JSON.stringify({ products }),
        });
        created += products.length;
        done += products.length;
        setProgress({ done, total });
      }
      setResult({ updated, skipped, created });
      onDone(
        `Inventario actualizado desde ${loaded.file}: ${updated} discos cambiados, ${created} nuevos.`,
      );
    } catch (e) {
      setError(
        `Se aplicaron ${done} de ${total} cambios y luego hubo un error: ${(e as Error).message} Vuelve a subir el Excel para terminar; lo ya aplicado no se repite.`,
      );
      setResult({ updated, skipped, created });
    } finally {
      setProgress(null);
    }
  }

  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void read(e.dataTransfer.files[0]);
  };
  const changes = plan ? plan.updates.length + plan.creates.length : 0;

  return (
    <section className="excel-sync" aria-labelledby="excel-sync-title">
      {!loaded || result ? (
        <div
          className={`excel-drop ${over ? "over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={drop}
        >
          <FileSpreadsheet size={34} strokeWidth={1.4} />
          <div>
            <h2 id="excel-sync-title">Actualizar con tu Excel de stock</h2>
            <p>
              Arrastra aquí el archivo <b>.xlsx</b> o elígelo. Revisas los
              cambios antes de aplicarlos: precios, cantidades, discos nuevos y
              los que ya no están.
            </p>
            {result && (
              <p className="excel-result" role="status">
                <Check size={16} /> Listo: {result.updated} discos actualizados
                {result.created ? `, ${result.created} nuevos` : ""}.
                {result.skipped
                  ? ` ${result.skipped} cambiaron mientras tanto (por una venta o reserva); vuelve a subir el Excel para revisarlos.`
                  : ""}
              </p>
            )}
          </div>
          <button
            className="button red"
            disabled={reading}
            onClick={() => input.current?.click()}
          >
            {reading ? (
              <>
                Leyendo… <RefreshCw className="spin" size={17} />
              </>
            ) : (
              <>
                <Upload size={17} /> Elegir Excel
              </>
            )}
          </button>
          <input
            ref={input}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            hidden
            onChange={(e) => void read(e.target.files?.[0])}
          />
        </div>
      ) : (
        plan &&
        groups && (
          <div className="excel-preview">
            <div className="excel-preview-head">
              <div>
                <p className="eyebrow">Vista previa · {loaded.file}</p>
                <h2 id="excel-sync-title">
                  {changes
                    ? `${changes.toLocaleString("es-CL")} cambios para aplicar`
                    : "La tienda ya coincide con tu Excel"}
                </h2>
                <small>
                  Hojas leídas: {loaded.used.join(" · ")}
                  {loaded.ignored.length
                    ? ` — ignoradas (no se suben): ${loaded.ignored.join(", ")}`
                    : ""}
                </small>
              </div>
              <button
                className="text-link"
                onClick={() => setLoaded(null)}
                disabled={!!progress}
              >
                Elegir otro archivo
              </button>
            </div>
            <div className="excel-stats">
              <Stat n={groups.price.length} label="precios cambian" />
              <Stat n={groups.stock.length} label="cantidades cambian" />
              <Stat n={plan.creates.length} label="discos nuevos" />
              <Stat n={groups.missing.length} label="pasan a agotados" />
              <Stat n={plan.unchanged} label="sin cambios" muted />
            </div>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={markMissing}
                onChange={(e) => setMarkMissing(e.target.checked)}
                disabled={!!progress}
              />{" "}
              Marcar como agotados los discos que ya no están en el Excel (no
              se borran; los creados desde el panel no se tocan)
            </label>
            <Detail title="Precios" rows={groups.price.map((u) => [u.product, `${money(u.product.price)} → ${money(u.price)}`])} />
            <Detail title="Cantidades a la venta" rows={groups.stock.map((u) => [u.product, `${u.product.stock} → ${u.stock}${u.product.reserved ? ` (${u.product.reserved} apartado en pedidos web)` : ""}`])} />
            <Detail title="Discos nuevos" rows={plan.creates.map((c) => [c, `${money(c.price)} · ${c.stock} u.`])} />
            <Detail title="Pasan a agotados" rows={groups.missing.map((u) => [u.product, `${u.product.stock} → 0`])} />
            {!!loaded.issues.length && (
              <details className="excel-detail warn">
                <summary>
                  <AlertTriangle size={15} /> {loaded.issues.length} filas del
                  Excel no se usarán
                </summary>
                <ul>
                  {loaded.issues.slice(0, 200).map((i, n) => (
                    <li key={n}>
                      {i.sheet}, fila {i.row}: {i.text || "(vacía)"} —{" "}
                      {i.reason}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}
            {progress ? (
              <div className="excel-progress" role="status">
                <span>
                  Aplicando {progress.done} de {progress.total}…
                </span>
                <progress value={progress.done} max={progress.total} />
              </div>
            ) : (
              <div className="excel-actions">
                <button
                  className="button red"
                  disabled={!changes}
                  onClick={() => void apply()}
                >
                  <Check size={17} /> Aplicar {changes || ""} cambios
                </button>
                <span>
                  Las cantidades del Excel se toman como unidades en la tienda;
                  lo apartado en pedidos web se descuenta solo.
                </span>
              </div>
            )}
          </div>
        )
      )}
      {error && (!loaded || result) && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}

function Stat({ n, label, muted }: { n: number; label: string; muted?: boolean }) {
  return (
    <div className={`excel-stat ${muted ? "muted" : ""} ${n ? "" : "zero"}`}>
      <strong>{n.toLocaleString("es-CL")}</strong>
      <span>{label}</span>
    </div>
  );
}

function Detail({
  title,
  rows,
}: {
  title: string;
  rows: [{ artist: string; title: string; format: string }, string][];
}) {
  if (!rows.length) return null;
  return (
    <details className="excel-detail">
      <summary>
        {title} ({rows.length.toLocaleString("es-CL")})
      </summary>
      <ul>
        {rows.slice(0, 300).map(([p, change], i) => (
          <li key={i}>
            <span>
              <b>{displayTitle(p.artist)}</b> — {displayTitle(p.title)}{" "}
              <small>{p.format === "cd" ? "CD" : "Vinilo"}</small>
            </span>
            <em>{change}</em>
          </li>
        ))}
        {rows.length > 300 && <li>… y {rows.length - 300} más</li>}
      </ul>
    </details>
  );
}

// Barcode input for the private panel, made to be simple at the counter:
//
// 1. USB/Bluetooth readers in keyboard mode work anywhere in the panel: a fast
//    burst of keys ending in Enter is a scan, even if no field is focused.
// 2. Any phone or laptop camera works as a reader (native BarcodeDetector when
//    the browser has it, otherwise ZXing, loaded only when the camera opens).
import { useEffect, useRef, useState } from "react";
import { Camera, X } from "lucide-react";

export const SCAN_FORMATS = [
  "code_128",
  "ean_13",
  "ean_8",
  "upc_a",
  "upc_e",
] as const;

/**
 * Normalises what a reader typed. Readers configured for a US keyboard on a
 * Spanish layout often turn "-" into "'" or "?" and may change case; internal
 * labels only use A–Z, 0–9 and "-".
 */
export function cleanScan(raw: string) {
  const code = raw.trim().replace(/[\r\n\t]/g, "");
  if (/^rdr/i.test(code))
    return code
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "-")
      .replace(/^RDR-?/, "RDR-");
  return code;
}

const editable = (el: Element | null) =>
  !!el &&
  (el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement ||
    (el as HTMLElement).isContentEditable);

/**
 * Listens for keyboard-wedge scans while focus is NOT in a text field (fields
 * keep their normal behaviour). Readers type ~5–30 ms per key; people type far
 * slower, so bursts under 60 ms per key with 4+ characters count as a scan.
 */
export function useScannerKeys(
  onScan: (code: string) => void,
  enabled = true,
) {
  const handler = useRef(onScan);
  handler.current = onScan;
  useEffect(() => {
    if (!enabled) return;
    let buffer = "",
      last = 0;
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (editable(document.activeElement)) {
        buffer = "";
        return;
      }
      if (document.querySelector("dialog[open]")) return;
      const now = performance.now();
      if (now - last > 60) buffer = "";
      last = now;
      if (e.key === "Enter") {
        if (buffer.length >= 4) {
          e.preventDefault();
          handler.current(cleanScan(buffer));
        }
        buffer = "";
        return;
      }
      if (e.key.length === 1) buffer += e.key;
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [enabled]);
}

let audio: AudioContext | null = null;
/** Short confirmation beep and vibration, like a counter scanner. */
export function scanFeedback(ok = true) {
  try {
    audio ??= new AudioContext();
    const o = audio.createOscillator(),
      g = audio.createGain();
    o.frequency.value = ok ? 1650 : 320;
    g.gain.value = 0.06;
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + (ok ? 0.08 : 0.25));
  } catch {
    /* Sound is optional. */
  }
  navigator.vibrate?.(ok ? 40 : [60, 40, 60]);
}

type Detector = { detect(v: HTMLVideoElement): Promise<{ rawValue: string }[]> };

/**
 * Camera reader. Stays open for repeated scans (`continuous`) or closes after
 * the first code. The same code is ignored for 2 s to avoid double counting.
 */
export function CameraScanner({
  onScan,
  onClose,
  continuous = false,
  title = "Escanear con la cámara",
  beep = true,
}: {
  onScan: (code: string) => void;
  onClose: () => void;
  continuous?: boolean;
  title?: string;
  /** Off when the caller gives its own success/error sound. */
  beep?: boolean;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const handler = useRef(onScan);
  handler.current = onScan;
  const close = useRef(onClose);
  close.current = onClose;
  const [error, setError] = useState("");
  const [last, setLast] = useState("");
  const [starting, setStarting] = useState(true);
  useEffect(() => {
    let stream: MediaStream | null = null,
      stopped = false,
      timer = 0,
      controls: { stop(): void } | null = null;
    const seen = new Map<string, number>();
    const found = (raw: string) => {
      const code = raw.trim();
      if (!code) return;
      const now = Date.now();
      if (now - (seen.get(code) || 0) < 2000) return;
      seen.set(code, now);
      setLast(code);
      if (beep) scanFeedback(true);
      handler.current(code);
      if (!continuous) close.current();
    };
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia)
          throw new Error(
            "Este navegador no permite usar la cámara. Abre el panel con https en Chrome, Safari o Edge.",
          );
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        if (stopped) return;
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        setStarting(false);
        const Native = (
          window as unknown as {
            BarcodeDetector?: {
              new (o: { formats: readonly string[] }): Detector;
              getSupportedFormats?(): Promise<string[]>;
            };
          }
        ).BarcodeDetector;
        const supported = Native
          ? await Native.getSupportedFormats?.().catch(() => [])
          : [];
        if (Native && supported?.includes("code_128")) {
          const detector = new Native({
            formats: SCAN_FORMATS.filter((f) => supported.includes(f)),
          });
          const tick = async () => {
            if (stopped) return;
            try {
              const codes = await detector.detect(v);
              if (codes[0]) found(codes[0].rawValue);
            } catch {
              /* Next frame. */
            }
            timer = window.setTimeout(tick, 120);
          };
          tick();
          return;
        }
        // Fallback: ZXing decodes the same <video> element.
        const [{ BrowserMultiFormatReader }, lib] = await Promise.all([
          import("@zxing/browser"),
          import("@zxing/library"),
        ]);
        if (stopped) return;
        const hints = new Map();
        hints.set(lib.DecodeHintType.POSSIBLE_FORMATS, [
          lib.BarcodeFormat.CODE_128,
          lib.BarcodeFormat.EAN_13,
          lib.BarcodeFormat.EAN_8,
          lib.BarcodeFormat.UPC_A,
          lib.BarcodeFormat.UPC_E,
        ]);
        hints.set(lib.DecodeHintType.TRY_HARDER, true);
        const reader = new BrowserMultiFormatReader(hints, {
          delayBetweenScanAttempts: 120,
        });
        controls = await reader.decodeFromVideoElement(v, (result) => {
          if (result) found(result.getText());
        });
      } catch (e) {
        const name = (e as { name?: string }).name;
        setStarting(false);
        setError(
          name === "NotAllowedError"
            ? "Permite el acceso a la cámara en el navegador para escanear."
            : name === "NotFoundError"
              ? "No encontramos una cámara en este equipo."
              : (e as Error).message || "No se pudo abrir la cámara.",
        );
      }
    })();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controls?.stop();
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [continuous]);
  return (
    <div
      className="camera-scanner"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="camera-top">
        <strong>
          <Camera size={18} /> {title}
        </strong>
        <button
          className="icon-button"
          onClick={onClose}
          aria-label="Cerrar cámara"
          autoFocus
        >
          <X size={20} />
        </button>
      </div>
      <div className="camera-view">
        <video ref={video} playsInline muted />
        {!error && <div className="camera-frame" aria-hidden="true" />}
        {starting && !error && <p className="camera-hint">Abriendo cámara…</p>}
        {error && <p className="camera-error">{error}</p>}
      </div>
      <p className="camera-hint">
        {last
          ? `Leído: ${last}${continuous ? " · Sigue escaneando o cierra para terminar." : ""}`
          : "Centra el código de barras en el recuadro, con buena luz."}
      </p>
    </div>
  );
}

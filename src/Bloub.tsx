// React port of bloub's <BloubBot> (https://github.com/NorbertBodziony/bloub,
// MIT). The engine in ./bloub is copied unmodified; this file only draws each
// frame the same way the original component does: a body masked by the eyes,
// optional dots and arcs, and the notification dot.
import { useEffect, useId, useRef, useState } from "react";
import { BotEngine, type BotFrame } from "./bloub/engine";
import { DEMI_VIEWBOX, RAYON } from "./bloub/repere";
import { NOTIF_BLUE } from "./bloub/decor";
import type { StateId } from "./bloub/states";

export type BloubState = StateId;

function mixHex(a: string, b: string, t: number) {
  const pa = parseInt(a.slice(1), 16),
    pb = parseInt(b.slice(1), 16);
  const ch = (p: number, s: number) => (p >> s) & 255;
  const mix = (s: number) =>
    Math.round(ch(pa, s) + (ch(pb, s) - ch(pa, s)) * t)
      .toString(16)
      .padStart(2, "0");
  return "#" + mix(16) + mix(8) + mix(0);
}

export default function Bloub({
  state = "idle",
  size = 56,
  ink = "#141414",
  paper = "#f3f1e8",
  label = "Asistente",
}: {
  state?: BloubState;
  size?: number;
  ink?: string;
  paper?: string;
  label?: string;
}) {
  const engine = useRef<BotEngine | null>(null);
  engine.current ??= new BotEngine(RAYON, state);
  const start = useRef(performance.now());
  const [frame, setFrame] = useState<BotFrame>(() => engine.current!.sample(0));
  const uid = useId().replace(/:/g, "");

  useEffect(() => {
    engine.current!.setState(state, (performance.now() - start.current) / 1000);
  }, [state]);

  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0,
      last = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      // ~30 fps is plenty for a 56 px avatar; idle when the tab is hidden.
      if (now - last < 33 || document.hidden) return;
      last = now;
      setFrame(engine.current!.sample((now - start.current) / 1000));
    };
    if (reduce) {
      setFrame(engine.current!.sample(0.5));
      return;
    }
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const mask = `bloub-mask-${uid}`;
  const dotFill = (d: BotFrame["dots"][number]) =>
    d.color ?? (d.depth === undefined ? ink : mixHex(paper, ink, d.depth));
  const dots = frame.dots.map((d, i) =>
    d.d ? (
      <path
        key={i}
        d={d.d}
        fill={dotFill(d)}
        opacity={d.opacity}
        transform={`translate(${d.x} ${d.y}) rotate(${d.rot ?? 0}) scale(${RAYON})`}
      />
    ) : (
      <circle key={i} cx={d.x} cy={d.y} r={d.r} fill={dotFill(d)} opacity={d.opacity} />
    ),
  );
  const v = DEMI_VIEWBOX;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`${-v} ${-v} ${v * 2} ${v * 2}`}
      role="img"
      aria-label={label}
      className="bloub"
    >
      <defs>
        <mask id={mask} maskUnits="userSpaceOnUse" x={-v} y={-v} width={v * 2} height={v * 2}>
          <path d={frame.bodyPath} fill="#fff" />
          {frame.eyes.map((e, i) => (
            <path key={i} d={e.d} transform={e.matrix} opacity={e.alpha} fill="#000" />
          ))}
          {frame.notch && (
            <circle cx={frame.notch.x} cy={frame.notch.y} r={frame.notch.r} fill="#000" />
          )}
        </mask>
        {frame.arcs.map((a) => (
          <linearGradient
            key={a.id}
            id={`${uid}-${a.id}`}
            gradientUnits="userSpaceOnUse"
            x1={a.grad.x1}
            y1={a.grad.y1}
            x2={a.grad.x2}
            y2={a.grad.y2}
          >
            {a.grad.stops.map((c, i) => (
              <stop key={i} offset={i / (a.grad.stops.length - 1)} stopColor={c} />
            ))}
          </linearGradient>
        ))}
      </defs>
      <g fill="none" strokeLinecap="round">
        {frame.arcs.map((a) => (
          <path key={a.id} d={a.back} stroke={`url(#${uid}-${a.id})`} strokeWidth={a.width} opacity={a.opacity} />
        ))}
      </g>
      {frame.dotsBehind && <g>{dots}</g>}
      <g opacity={frame.bodyAlpha}>
        <path d={frame.bodyPath} fill={paper} />
        <g mask={`url(#${mask})`}>
          <rect x={-v} y={-v} width={v * 2} height={v * 2} fill={ink} />
        </g>
      </g>
      {!frame.dotsBehind && <g>{dots}</g>}
      {frame.notif && (
        <circle cx={frame.notif.x} cy={frame.notif.y} r={frame.notif.r} fill={NOTIF_BLUE} />
      )}
      <g fill="none" strokeLinecap="round">
        {frame.arcs.map((a) => (
          <path key={a.id} d={a.front} stroke={`url(#${uid}-${a.id})`} strokeWidth={a.width} opacity={a.opacity} />
        ))}
      </g>
    </svg>
  );
}

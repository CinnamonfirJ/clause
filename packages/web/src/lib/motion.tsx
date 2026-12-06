import { useEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react';

/** Motion helpers modelled on Conduit's Framer setup: tween fade-ups on ease [0.22, 1, 0.36, 1], a marquee ticker,
 *  count-up numbers. Every effect degrades to the static final state under prefers-reduced-motion. */

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** True once the element has scrolled into view (latches; never flips back). */
export function useInView<T extends Element>(rootMargin = '0px 0px -12% 0px') {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || inView) return;
    if (typeof IntersectionObserver === 'undefined' || prefersReducedMotion()) {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          io.disconnect();
        }
      },
      { rootMargin, threshold: 0.08 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [inView, rootMargin]);
  return [ref, inView] as const;
}

/** Fade-up on scroll. `delay` in seconds, `y` in px (Conduit uses 12 / 16 / 40). */
export function Reveal({
  children,
  delay = 0,
  y = 24,
  className = '',
  as: Tag = 'div',
  ...rest
}: {
  children: ReactNode;
  delay?: number;
  y?: number;
  className?: string;
  as?: 'div' | 'section' | 'li' | 'p';
} & Omit<HTMLAttributes<HTMLElement>, 'children' | 'className'>) {
  const [ref, inView] = useInView<HTMLElement>();
  const style = { '--d': `${delay}s`, '--y': `${y}px`, ...(rest.style ?? {}) } as CSSProperties;
  return (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    <Tag ref={ref as any} {...rest} className={`rv${inView ? ' in' : ''}${className ? ` ${className}` : ''}`} style={style}>
      {children}
    </Tag>
  );
}

/** Animates from the previously shown value to `value` once in view. `final` overrides the resting text (exact formatting). */
export function CountUp({ value, format, final, duration = 1200 }: { value: number; format: (n: number) => string; final?: string; duration?: number }) {
  const [ref, inView] = useInView<HTMLSpanElement>('0px');
  const [shown, setShown] = useState(0);
  const [done, setDone] = useState(false);
  const from = useRef(0);
  useEffect(() => {
    if (!inView) return;
    if (prefersReducedMotion()) {
      setShown(value);
      setDone(true);
      return;
    }
    const a = from.current;
    setDone(false);
    let raf = 0;
    let start = -1;
    const step = (t: number) => {
      if (start < 0) start = t;
      const p = Math.min(1, Math.max(0, (t - start) / duration));
      const e = 1 - Math.pow(1 - p, 3);
      const v = a + (value - a) * e;
      setShown(v);
      from.current = v;
      if (p < 1) raf = requestAnimationFrame(step);
      else setDone(true);
    };
    raf = requestAnimationFrame(step);
    // Failsafe: rAF is paused in background tabs / some headless renderers — never leave a wrong number on screen.
    const failsafe = setTimeout(() => {
      cancelAnimationFrame(raf);
      from.current = value;
      setShown(value);
      setDone(true);
    }, duration + 250);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(failsafe);
    };
  }, [value, inView, duration]);
  return <span ref={ref}>{done && final !== undefined ? final : format(shown)}</span>;
}

/** Infinite horizontal marquee; the second copy is aria-hidden. Pauses on hover. */
export function Ticker({ items, speed = 40 }: { items: string[]; speed?: number }) {
  const list = (hidden: boolean) => (
    <ul className="ticker-track" aria-hidden={hidden || undefined}>
      {items.map((it) => (
        <li key={it}>
          <span className="tk-dot" aria-hidden />
          {it}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="ticker" style={{ '--tk-dur': `${speed}s` } as CSSProperties}>
      <div className="ticker-move">
        {list(false)}
        {list(true)}
      </div>
    </div>
  );
}

/** Re-runs its children's CSS animations every `ms` by remounting them (paused while the tab is hidden). */
export function useCycle(ms: number) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const t = setInterval(() => {
      if (!document.hidden) setN((x) => x + 1);
    }, ms);
    return () => clearInterval(t);
  }, [ms]);
  return n;
}

/* ════════ PennyHound motion primitives (charles-ux-animation rules) ════════
   Timing and curves come from the CSS tokens in styles.css (--ease-out, --ease-in-out, --t-*); the JS copies below
   must match them. */
export const EASE_OUT = 'cubic-bezier(0.32, 0.72, 0, 1)';
export const EASE_ROLL = 'cubic-bezier(0.33, 1, 0.68, 1)';
export const T_ROLL = 340;

/**
 * Ambient loop for a hero object: a sine-wave drift (±10px) plus a 1–2% breathe, out of phase, layered with half- and
 * quarter-rate harmonics so it never shows a seam. Paused off screen; frozen on its resting frame under reduced motion.
 */
export function useSineLoop<T extends HTMLElement>({ rate = 0.18, drift = 10, breathe = 0.015 } = {}) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || prefersReducedMotion()) return;
    let raf = 0;
    let visible = true;
    const t0 = performance.now();
    const wave = (s: number, r: number, o = 0) => Math.sin(2 * Math.PI * (r * s + o));
    const tick = (now: number) => {
      const s = (now - t0) / 1000;
      const y = ((wave(s, rate) + wave(s, rate * 2) / 2 + wave(s, rate * 4) / 4) / 1.75) * drift;
      const k = 1 + wave(s, rate, 0.25) * breathe;
      el.style.transform = `translate3d(0, ${y.toFixed(2)}px, 0) scale(${k.toFixed(4)})`;
      if (visible) raf = requestAnimationFrame(tick);
    };
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      cancelAnimationFrame(raf);
      if (visible) raf = requestAnimationFrame(tick);
    });
    io.observe(el);
    raf = requestAnimationFrame(tick);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [rate, drift, breathe]);
  return ref;
}

/** One character cell of a rolling number: the old glyph leaves, the new one arrives, in the value's direction. */
function RollCell({ ch, dir }: { ch: string; dir: number }) {
  const [prev, setPrev] = useState<{ ch: string; n: number; dir: number } | null>(null);
  const last = useRef(ch);
  const n = useRef(0);
  const inRef = useRef<HTMLSpanElement>(null);
  const outRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (last.current === ch) return;
    const old = last.current;
    last.current = ch;
    n.current += 1;
    setPrev({ ch: old, n: n.current, dir });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch]);
  useEffect(() => {
    if (!prev) return;
    const dir = prev.dir; // the direction of this change, fixed when it happened
    const reduce = prefersReducedMotion();
    const inn = inRef.current;
    const out = outRef.current;
    if (reduce) {
      inn?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150 });
      const a = out?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, fill: 'forwards' });
      if (a) a.onfinish = () => setPrev((p) => (p?.n === prev.n ? null : p));
      return;
    }
    inn?.animate(
      [
        { transform: `translateY(${0.6 * dir}em)`, opacity: 0, filter: 'blur(0.1em)' },
        { transform: 'none', opacity: 1, filter: 'blur(0)' },
      ],
      { duration: T_ROLL, easing: EASE_ROLL },
    );
    const a = out?.animate(
      [
        { transform: 'none', opacity: 1, filter: 'blur(0)' },
        { opacity: 0, offset: 0.7 },
        { transform: `translateY(${-0.6 * dir}em)`, opacity: 0, filter: 'blur(0.1em)' },
      ],
      { duration: T_ROLL, easing: EASE_ROLL, fill: 'forwards' },
    );
    if (a) a.onfinish = () => setPrev((p) => (p?.n === prev.n ? null : p));
  }, [prev]);
  return (
    <span className="cell">
      {prev && (
        <span ref={outRef} className="glyph out" key={`o${prev.n}`}>
          {prev.ch}
        </span>
      )}
      <span ref={inRef} className="glyph" key={`i${n.current}`}>
        {ch}
      </span>
    </span>
  );
}

/**
 * Per-digit blur roll. Only changed characters move; the value (not the digit) sets the direction; cells are keyed from
 * the right so ones always replace ones. Screen readers get the whole text once.
 */
export function Rolling({ value, text, className = '' }: { value: number; text: string; className?: string }) {
  const lastVal = useRef(value);
  const dir = value >= lastVal.current ? 1 : -1;
  useEffect(() => {
    lastVal.current = value;
  }, [value]);
  const chars = text.split('');
  return (
    <span className={`rolling ${className}`}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true">
        {chars.map((c, i) => (
          <RollCell key={`r${chars.length - 1 - i}`} ch={c} dir={dir} />
        ))}
      </span>
    </span>
  );
}

/** Async button state: the pending label shows only after 300ms, and once shown it holds for at least 500ms. */
export function usePending(busy: boolean) {
  const [show, setShow] = useState(false);
  const shownAt = useRef(0);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    if (busy) {
      t = setTimeout(() => {
        shownAt.current = Date.now();
        setShow(true);
      }, 300);
    } else if (show) {
      t = setTimeout(() => setShow(false), Math.max(0, 500 - (Date.now() - shownAt.current)));
    }
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);
  return show;
}

/** Error shake (exaggeration — only for a failed submit): 0, −10, 10, −6, 6, −3, 0px over 360ms, then focus. */
export function shake(el: HTMLElement | null | undefined) {
  if (!el) return;
  el.focus?.();
  if (prefersReducedMotion()) return;
  el.animate(
    [0, -10, 10, -6, 6, -3, 0].map((x) => ({ transform: `translateX(${x}px)` })),
    { duration: 360, easing: 'cubic-bezier(0.77, 0, 0.175, 1)' },
  );
}

/** A group whose children arrive in order (heading → copy → actions, 90ms apart; cards 60ms apart) once scrolled into view. */
export function Arrive({
  children,
  className = '',
  step = 90,
  as: Tag = 'div',
}: {
  children: ReactNode;
  className?: string;
  step?: number;
  as?: 'div' | 'section';
}) {
  const [ref, inView] = useInView<HTMLElement>('0px 0px -10% 0px');
  return (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    <Tag ref={ref as any} className={`arrive${inView ? ' in' : ''}${className ? ` ${className}` : ''}`} style={{ '--step': `${step}ms` } as CSSProperties}>
      {children}
    </Tag>
  );
}

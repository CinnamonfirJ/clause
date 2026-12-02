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

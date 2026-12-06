/** The PennyHound lockup: the apricot hound mark + the wordmark set in the display face. */
export function Brand({ href = '#/', size = 30 }: { href?: string; size?: number }) {
  return (
    <a className="brand" href={href} aria-label="PennyHound home">
      <img className="brand-mark-img" src="/brand/mark.webp" alt="" width={size} height={Math.round(size * 0.78)} />
      <span className="brand-name">
        Penny<span>Hound</span>
      </span>
    </a>
  );
}

/** Mascot states — each one stands for one moment in the product. */
export type HoundPose = 'leap' | 'alert' | 'laptop' | 'monitor' | 'warning' | 'refund' | 'paid' | 'shield' | 'sleep';
export function Hound({ pose, size = 160, className = '' }: { pose: HoundPose; size?: number; className?: string }) {
  return <img className={`hound ${className}`} src={`/brand/hound-${pose}.webp`} alt="" width={size} height={size} loading="lazy" draggable={false} />;
}

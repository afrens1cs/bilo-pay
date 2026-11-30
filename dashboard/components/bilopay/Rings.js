// Faint concentric lime rings used as decoration on dark forest surfaces.
export default function Rings({ className = '' }) {
  return (
    <svg viewBox="0 0 320 320" aria-hidden="true" focusable="false"
      className={`pointer-events-none absolute ${className}`}>
      {[40, 80, 120, 160].map((r, i) => (
        <circle key={r} cx="160" cy="160" r={r} fill="none" stroke="#C8F169"
          strokeWidth="1.5" opacity={0.22 - i * 0.04} />
      ))}
    </svg>
  );
}

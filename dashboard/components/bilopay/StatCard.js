// "n / total" stat with a segmented bar: forest = n, sand = remainder.
export default function StatCard({ label, value, total = 20 }) {
  const filled = Math.max(0, Math.min(total, value));
  return (
    <section aria-label={label}
      className="rounded-[24px] bg-card border border-line p-7 flex-[1_1_240px] min-w-0 flex flex-col justify-between gap-6">
      <p className="text-xs font-bold uppercase tracking-[0.14em] text-muted">{label}</p>
      <p className="font-display font-extrabold leading-none text-ink">
        <span className="text-[64px]">{value}</span>
        <span className="text-2xl text-muted"> / {total}</span>
      </p>
      <div className="flex gap-1" role="img" aria-label={`${filled} of ${total}`}>
        {Array.from({ length: total }, (_, i) => (
          <span key={i} className={`h-3 flex-1 rounded-full ${i < filled ? 'bg-forest' : 'bg-sand'}`} />
        ))}
      </div>
    </section>
  );
}

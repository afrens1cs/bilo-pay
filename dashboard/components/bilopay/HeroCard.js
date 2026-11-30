import Rings from './Rings';

export default function HeroCard({ amount, count }) {
  return (
    <section aria-label="Total collected"
      className="relative overflow-hidden rounded-[28px] bg-forest text-white p-7 sm:p-9 flex-[2_1_380px] min-w-0">
      <Rings className="-top-28 -right-28 w-[320px] h-[320px]" />
      <p className="relative text-xs font-bold uppercase tracking-[0.14em] text-white/80">Total collected</p>
      <p className="relative mt-4 flex items-baseline gap-3 font-display font-extrabold leading-none">
        <span className="text-xl sm:text-2xl text-white">KES</span>
        <span className="text-lime text-[clamp(52px,11vw,96px)] tracking-tight break-all">
          {amount.toLocaleString()}
        </span>
      </p>
      <p className="relative mt-5 text-sm text-white/80">
        From {count} payment{count === 1 ? '' : 's'} in your last 20 transactions
      </p>
    </section>
  );
}

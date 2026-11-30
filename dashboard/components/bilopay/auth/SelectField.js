import { ChevronDownIcon } from '../Icons';

// Native <select> styled like TextField (54px, radius 16, lime focus ring).
export default function SelectField({ id, label, icon: Icon, children, ...selectProps }) {
  return (
    <div>
      <label htmlFor={id} className="mb-2 block text-sm font-bold text-ink">{label}</label>
      <div className="relative">
        {Icon && <Icon className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-muted" />}
        <select id={id} {...selectProps}
          className={`w-full h-[54px] appearance-none rounded-[16px] bg-card border-[1.5px] border-field ${Icon ? 'pl-12' : 'pl-4'} pr-11
            font-sans text-base text-ink transition-colors cursor-pointer
            focus:outline focus:outline-[3px] focus:outline-lime focus:outline-offset-0 focus:border-forest`}>
          {children}
        </select>
        <ChevronDownIcon className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 w-5 h-5 text-muted" />
      </div>
    </div>
  );
}

'use client';
import { useState } from 'react';
import TextField from './TextField';
import { LockIcon } from '../Icons';

// Password input with a Show/Hide toggle (44px touch target, aria-pressed,
// aria-controls). The visible text is the accessible name.
export default function PasswordField({ id, ...props }) {
  const [visible, setVisible] = useState(false);
  return (
    <TextField id={id} icon={LockIcon} type={visible ? 'text' : 'password'} {...props}
      trailing={
        <button type="button" onClick={() => setVisible((v) => !v)}
          aria-pressed={visible} aria-controls={id}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 h-11 min-w-[60px] px-3 rounded-[12px] text-sm font-bold text-forest hover:bg-cream transition-colors">
          {visible ? 'Hide' : 'Show'}
        </button>
      } />
  );
}

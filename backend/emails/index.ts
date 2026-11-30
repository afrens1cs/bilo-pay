// Entry point compiled by scripts/build-emails.js → emails/dist/index.cjs,
// which the (CommonJS) backend requires. Each render returns HTML + plain text.
import * as React from 'react';
import { render } from '@react-email/render';
import { ReceiptEmail } from './ReceiptEmail';
import { InvoiceEmail } from './InvoiceEmail';
import { ReminderEmail } from './ReminderEmail';
import { CreditNoteEmail } from './CreditNoteEmail';

export async function renderEmail<P extends object>(Component: React.ComponentType<P>, props: P) {
  const element = React.createElement(Component, props);
  const [html, text] = await Promise.all([render(element), render(element, { plainText: true })]);
  return { html, text };
}

// Templates by name, for the dev preview route (each has PreviewProps sample data).
export const templates = {
  invoice: InvoiceEmail,
  receipt: ReceiptEmail,
  reminder: ReminderEmail,
  creditNote: CreditNoteEmail,
};

export { InvoiceEmail, ReceiptEmail, ReminderEmail, CreditNoteEmail };
export * from './format';

import { LegalPage } from '../legal-layout';
import { LEGAL } from '@/lib/legal';

export const metadata = {
  title: 'Terms of Service · BiloPay',
  description: 'The terms for schools using BiloPay.',
};

export default function TermsPage() {
  const { operator, operatorShort: B, contactEmail } = LEGAL;
  return (
    <LegalPage title="Terms of Service" current="terms">
      <section>
        <p>
          These terms are an agreement between {operator} (&quot;{B}&quot;, &quot;we&quot;) and the school or
          organisation that signs up (&quot;the School&quot;, &quot;you&quot;). By creating an account or using {B}{' '}
          you accept them. Parents and guardians who pay an invoice are not party to these terms; their
          relationship is with the School.
        </p>
      </section>

      <section>
        <h2>1. The service</h2>
        <p>
          {B} lets the School create and send invoices, collect payments by M-Pesa and, where enabled, by
          card or bank transfer through Pesapal, send receipts and reminders, and connect accounting and
          school-management systems such as QuickBooks and Acuemevo.
        </p>
      </section>

      <section>
        <h2>2. Money goes straight to the School</h2>
        <p>
          Payments are made to the School&apos;s own M-Pesa Paybill or Till, or its own Pesapal merchant account.
          {' '}{B} never holds, receives or moves the School&apos;s funds. Settlement, reversals, refunds and
          disputes with payers are between the School, the payer and the payment provider, under that
          provider&apos;s terms.
        </p>
      </section>

      <section>
        <h2>3. Your account and responsibilities</h2>
        <ul>
          <li>Keep sign-in details, API keys and signing secrets confidential, and tell us promptly about any unauthorised use.</li>
          <li>Make sure invoice details (amounts, payers, students) are accurate.</li>
          <li>Have the right to share parent and student data with us and a lawful basis to use it for billing. You are the controller of that data; see our <a href="/privacy">Privacy Policy</a>.</li>
          <li>Hold valid accounts and agreements with Safaricom, Pesapal, Intuit and other providers you connect, and follow their terms.</li>
          <li>Do not use {B} for anything unlawful, to send unsolicited messages, or to try to access other schools&apos; data or disrupt the service.</li>
        </ul>
      </section>

      <section>
        <h2>4. Fees</h2>
        <p>
          Fees for {B} are as agreed in writing with the School. Payment providers charge their own fees
          (for example M-Pesa or Pesapal transaction charges), which are separate from ours.
        </p>
      </section>

      <section>
        <h2>5. Connected services</h2>
        <p>
          When you connect QuickBooks, Acuemevo or another service, you authorise us to exchange the data
          needed to keep it in sync. Those services are provided by third parties under their own terms;
          we are not responsible for their availability or for changes they make.
        </p>
      </section>

      <section>
        <h2>6. Availability and changes</h2>
        <p>
          We work to keep {B} available and accurate, including daily reconciliation checks and backups, but
          we do not guarantee uninterrupted service. Payment networks and third-party services can be
          unavailable. We may improve or change features, and will give reasonable notice of changes that
          materially reduce the service.
        </p>
      </section>

      <section>
        <h2>7. Your data</h2>
        <p>
          The School owns its data. We use it only to provide the service, as described in our Privacy
          Policy. When the School closes its account we will, on request, provide an export of its invoice
          and payment records, then delete them except where the law requires us to keep them.
        </p>
      </section>

      <section>
        <h2>8. Liability</h2>
        <p>
          To the extent the law allows, {B} is not liable for indirect or consequential losses, or for losses
          caused by payment providers, connected services, or inaccurate data entered by the School. Our total
          liability for any claim is limited to the fees the School paid us in the 12 months before the claim.
          Nothing in these terms limits liability that cannot be limited by law.
        </p>
      </section>

      <section>
        <h2>9. Suspension and ending the agreement</h2>
        <p>
          The School may stop using {B} at any time. We may suspend or end access if these terms are seriously
          breached, if required by law, or to protect the service or other users, with notice where practical.
        </p>
      </section>

      <section>
        <h2>10. Law and contact</h2>
        <p>
          These terms are governed by the laws of Kenya, and disputes go to the courts of Kenya.
          Questions: <span className="font-medium">{contactEmail}</span>.
        </p>
      </section>
    </LegalPage>
  );
}

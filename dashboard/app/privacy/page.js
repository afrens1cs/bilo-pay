import { LegalPage } from '../legal-layout';
import { LEGAL } from '@/lib/legal';

export const metadata = {
  title: 'Privacy Policy · BiloPay',
  description: 'How BiloPay collects, uses and protects personal data.',
};

export default function PrivacyPage() {
  const { operator, operatorShort: B, contactEmail, address } = LEGAL;
  return (
    <LegalPage title="Privacy Policy" current="privacy">
      <section>
        <p>
          {B} helps schools and training centres in Kenya send invoices and collect fees by M-Pesa
          and other payment methods. This policy explains what personal data we handle, why, who we
          share it with, and your rights under the Kenya Data Protection Act, 2019.
        </p>
      </section>

      <section>
        <h2>1. Who is responsible</h2>
        <ul>
          <li><strong>Schools are the controllers</strong> of the data about parents, guardians and students that they put into {B}. We process that data on their instructions, as their processor.</li>
          <li><strong>{operator}</strong> is the controller for the accounts of school staff who sign in to {B}, and for our own business records.</li>
        </ul>
        <p className="mt-2">If you are a parent or guardian, the school that invoiced you decides how your data is used. You can contact the school, or us, about your rights.</p>
      </section>

      <section>
        <h2>2. Data we handle</h2>
        <ul>
          <li><strong>School accounts:</strong> staff name, email address and password (stored by Google Firebase Authentication, never by us in readable form); the school&apos;s name, address, phone, KRA PIN, logo, and M-Pesa Paybill or Till details.</li>
          <li><strong>Parents and guardians:</strong> name, email address, phone number, and the invoices issued to them.</li>
          <li><strong>Students:</strong> names and the classes or fees on an invoice, as provided by the school.</li>
          <li><strong>Payments:</strong> amounts, dates, M-Pesa receipt numbers, a masked phone number (last four digits), and card or bank payment references from Pesapal. We never see or store full card numbers.</li>
          <li><strong>Technical data:</strong> server logs (such as IP address and time of request) kept to run and secure the service.</li>
        </ul>
      </section>

      <section>
        <h2>3. Why we use it</h2>
        <ul>
          <li>To create and send invoices, payment links, receipts and reminders for the school.</li>
          <li>To process payments and record them against the right invoice.</li>
          <li>To keep the school&apos;s accounting system (such as QuickBooks) and school-management system (such as Acuemevo) in step, when the school connects them.</li>
          <li>To secure the service, prevent fraud, and check that payment records reconcile.</li>
          <li>To meet legal and tax record-keeping obligations.</li>
        </ul>
        <p className="mt-2">Our legal bases are performing our contract with the school, the school&apos;s legitimate interest in collecting fees, and compliance with the law. We do not sell personal data or use it for advertising.</p>
      </section>

      <section>
        <h2>4. Who we share it with</h2>
        <p>Only the service providers needed to run {B}, each bound to protect the data:</p>
        <ul>
          <li><strong>Safaricom (M-Pesa)</strong>: to send payment prompts and confirm M-Pesa payments.</li>
          <li><strong>Pesapal</strong>: card and bank payments, when the school enables them.</li>
          <li><strong>Google Cloud / Firebase</strong>: database, sign-in and file storage.</li>
          <li><strong>Railway</strong> and <strong>Vercel</strong>: hosting for our servers and dashboard.</li>
          <li><strong>Brevo</strong>: delivery of invoice, receipt and reminder emails.</li>
          <li><strong>Intuit QuickBooks</strong> and <strong>Acuemevo</strong>: only when the school connects them.</li>
        </ul>
        <p className="mt-2">We may also disclose data when the law requires it.</p>
      </section>

      <section>
        <h2>5. Where it is stored</h2>
        <p>
          Our main database is hosted by Google in the European Union. School logos are stored in the
          United States. Some of the providers above may process data outside Kenya. We transfer data
          only with the safeguards the Data Protection Act requires, such as contractual protections
          from providers with appropriate security.
        </p>
      </section>

      <section>
        <h2>6. How long we keep it</h2>
        <p>
          Invoice and payment records are kept for as long as the school uses {B} and afterwards for as
          long as tax and accounting law requires (at least five years in Kenya). Other data is deleted or
          anonymised when it is no longer needed. Database backups are kept for up to 14 days.
        </p>
      </section>

      <section>
        <h2>7. How we protect it</h2>
        <ul>
          <li>Encryption in transit (HTTPS) and at rest.</li>
          <li>Each school can only see its own data; payment records cannot be edited from the dashboard.</li>
          <li>Payment confirmations are authenticated, and each payment is recorded exactly once.</li>
          <li>Secrets such as API keys are stored only in protected server settings, and integration keys are stored only in hashed form.</li>
          <li>Daily checks that payment records reconcile, plus daily backups.</li>
        </ul>
      </section>

      <section>
        <h2>8. Your rights</h2>
        <p>
          You may ask to access, correct or delete your personal data, object to its use, or ask for a copy
          in a portable format. Parents and guardians should usually start with their school; we will help
          the school respond. You can also contact us at <span className="font-medium">{contactEmail}</span>.
          If you are not satisfied, you can complain to the Office of the Data Protection Commissioner
          (<a href="https://www.odpc.go.ke" target="_blank" rel="noopener noreferrer">odpc.go.ke</a>).
        </p>
      </section>

      <section>
        <h2>9. Children</h2>
        <p>
          {B} is used by schools and parents, not by children directly. Student details are entered by the
          school and used only to invoice the parent or guardian.
        </p>
      </section>

      <section>
        <h2>10. Changes and contact</h2>
        <p>
          We will post changes to this policy here and tell schools about significant ones.
          Contact: {operator}, {address}, <span className="font-medium">{contactEmail}</span>.
        </p>
      </section>
    </LegalPage>
  );
}

// app/terms/page.tsx
//
// Public Terms & Conditions. Twilio's toll-free verification (Dec 2026 form) requires a
// "Terms & Conditions URL", and carriers' reviewers look for the SMS program terms here: program
// name, what is sent, frequency, "Msg & data rates may apply", HELP, STOP, a carrier disclaimer and
// a link to the privacy policy.
//
// ── EVERY TEXTING CLAIM HERE IS CHECKED AGAINST THE CODE ────────────────────────────────────────
//
//   • Kinds of texts sent              → lib/sms/customer-texts.ts (`decide`), lib/sms/job-updates.ts
//   • STOP / START / HELP keywords     → `classifyReply` in lib/sms/customer-texts.ts (and Twilio's
//                                        own carrier-level STOP handling on US numbers)
//   • Job updates need a YES / opt-in  → `decide` (job-* kinds require consent)
//   • No texts 8 PM – 8 AM Central     → `quietUntil` in lib/sms/customer-texts.ts
//   • Web-form consent checkbox        → app/contact/page.tsx (`smsConsent`)
//
// If any of those change, this page is wrong and must change with it.

import type { Metadata } from 'next';
import Link from 'next/link';
import { pageMetadata } from '@/lib/seo/page-metadata';

import '../styles/Privacy.css';

export const metadata: Metadata = pageMetadata({
  title: 'Terms & Conditions',
  description:
    'Terms for using the Starr Surveying website and our text message program, including how to opt in, get help, and opt out.',
  path: '/terms',
});

/** Shown in the header and in the "Changes" section, so it is stated once. */
const EFFECTIVE_DATE = 'December 13, 2026';

interface Section {
  id: string;
  title: string;
}

const SECTIONS: Section[] = [
  { id: 'sms', title: 'Text Message (SMS) Terms' },
  { id: 'website', title: 'Using This Website' },
  { id: 'quotes', title: 'Quotes, Work and Payment' },
  { id: 'liability', title: 'Disclaimers and Limits' },
  { id: 'law', title: 'Governing Law' },
  { id: 'changes', title: 'Changes to These Terms' },
  { id: 'contact', title: 'Contact Us' },
];

export default function TermsPage(): React.ReactElement {
  return (
    <main className="privacy">
      <section className="privacy-hero">
        <div className="privacy-hero__container">
          <div className="privacy-hero__card">
            <h1 className="privacy-hero__title">Terms &amp; Conditions</h1>
            <p className="privacy-hero__subtitle">
              The terms for our website and our text message program.
            </p>
            <p className="privacy-hero__date">Effective {EFFECTIVE_DATE}</p>
          </div>
        </div>
      </section>

      <div className="privacy-body">
        <div className="privacy-body__container">
          <nav className="privacy-toc" aria-label="Contents">
            <h2 className="privacy-toc__heading">Contents</h2>
            <ol className="privacy-toc__list">
              {SECTIONS.map((s) => (
                <li key={s.id}>
                  <a href={`#${s.id}`} className="privacy-toc__link">{s.title}</a>
                </li>
              ))}
            </ol>
          </nav>

          {/* ── 1. SMS terms ──────────────────────────────────────────────────────────────── */}
          <section id="sms" className="privacy-section">
            <h2 className="privacy-section__title">Text Message (SMS) Terms</h2>
            <p>
              <strong>Program name:</strong> Starr Surveying Customer Updates, operated by Starr
              Technical Services Inc. (doing business as Starr Surveying) from (833) 842-6971.
            </p>
            <p>
              <strong>What we text:</strong> messages about your own survey request or job, such as:
            </p>
            <ul className="privacy-list">
              <li>A reply when we miss your call, asking what you need</li>
              <li>A link you asked for during a call, such as our quote request form</li>
              <li>
                If you opt in to job updates: when field work starts and finishes, when the office work
                is done, and when your survey and invoice are ready, with a link to your customer portal
              </li>
              <li>Answers to messages you send us</li>
            </ul>
            <p>
              We do not send marketing or promotional texts, and we never sell or share your phone
              number or your consent with anyone for their marketing.
            </p>
            <p>
              <strong>How you opt in:</strong> by checking the text-message box on our{' '}
              <Link href="/contact" className="privacy-link">quote request form</Link>, by replying YES
              when we ask whether you would like job updates, or by texting us first. Opting in is never
              a condition of hiring us.
            </p>
            <p>
              <strong>Message frequency</strong> varies with your job, typically a few messages per
              project. We do not text between 8 PM and 8 AM Central time.{' '}
              <strong>Message and data rates may apply.</strong>
            </p>
            <div className="privacy-callout privacy-callout--strong">
              <p>
                <strong>To stop texts, reply STOP</strong> (or CANCEL, END, QUIT, UNSUBSCRIBE) to any
                message. We will confirm and send nothing more unless you reply START.{' '}
                <strong>For help, reply HELP</strong>, call (833) 842-6971, or email{' '}
                <a href="mailto:info@starr-surveying.com" className="privacy-link">
                  info@starr-surveying.com
                </a>
                .
              </p>
            </div>
            <p>
              Carriers are not liable for delayed or undelivered messages. Texting works on the major
              U.S. carriers; delivery is not guaranteed.
            </p>
            <p>
              How we handle your phone number and messages is described in our{' '}
              <Link href="/privacy" className="privacy-link">Privacy Policy</Link>.
            </p>
          </section>

          {/* ── 2. Website ────────────────────────────────────────────────────────────────── */}
          <section id="website" className="privacy-section">
            <h2 className="privacy-section__title">Using This Website</h2>
            <p>
              You may use this website to learn about our services, request a quote, view your project
              portal and pay invoices. Please give us accurate information, and do not misuse the site,
              for example by attempting to access other customers&apos; information or sending spam
              through our forms. The site&apos;s content, logos and photos belong to Starr Technical
              Services Inc. and may not be copied for commercial use without permission.
            </p>
          </section>

          {/* ── 3. Quotes ─────────────────────────────────────────────────────────────────── */}
          <section id="quotes" className="privacy-section">
            <h2 className="privacy-section__title">Quotes, Work and Payment</h2>
            <p>
              Estimates and prices on this website are general information. A quote becomes an agreement
              only when you accept our written proposal, and the proposal&apos;s own terms govern the
              work. Card payments are processed by Stripe; we never see or store your full card number.
            </p>
          </section>

          {/* ── 4. Liability ──────────────────────────────────────────────────────────────── */}
          <section id="liability" className="privacy-section">
            <h2 className="privacy-section__title">Disclaimers and Limits</h2>
            <p>
              Information on this website, including maps and general explanations of surveying, is
              provided for convenience and is not a survey or professional advice for your property.
              Only a signed and sealed survey from a licensed surveyor is. To the extent the law allows,
              the website is provided &quot;as is&quot;, and we are not liable for indirect or
              consequential losses from using it.
            </p>
          </section>

          {/* ── 5. Law ────────────────────────────────────────────────────────────────────── */}
          <section id="law" className="privacy-section">
            <h2 className="privacy-section__title">Governing Law</h2>
            <p>These terms are governed by the laws of the State of Texas.</p>
          </section>

          {/* ── 6. Changes ────────────────────────────────────────────────────────────────── */}
          <section id="changes" className="privacy-section">
            <h2 className="privacy-section__title">Changes to These Terms</h2>
            <p>
              If we change these terms, we will update this page and the effective date at the top.
              This version is effective {EFFECTIVE_DATE}.
            </p>
          </section>

          {/* ── 7. Contact ────────────────────────────────────────────────────────────────── */}
          <section id="contact" className="privacy-section">
            <h2 className="privacy-section__title">Contact Us</h2>
            <address className="privacy-contact">
              <span className="privacy-contact__name">Starr Surveying</span>
              <span>Starr Technical Services Inc.</span>
              <span>3779 W FM 436, Belton, TX 76513</span>
              <span>
                <a href="tel:8338426971" className="privacy-link">(833) 842-6971</a>
              </span>
              <span>
                <a href="mailto:info@starr-surveying.com" className="privacy-link">
                  info@starr-surveying.com
                </a>
              </span>
            </address>
            <div className="privacy-cta">
              <Link href="/contact" className="privacy-cta__button">
                Request a Free Quote
              </Link>
              <Link href="/" className="privacy-cta__link">
                Return to home
              </Link>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}

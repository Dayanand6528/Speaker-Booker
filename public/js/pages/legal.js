import { escapeHtml } from '../ui.js';

const LEGAL_DOCS = {
  privacy: {
    title: 'Privacy Policy',
    updated: 'Policy Version 2026-01 • India (DPDP Act, 2023)',
    sections: [
      ['Information We Collect', 'We collect account details (name, email, organization, phone), event booking briefs, consent records, and payment status metadata required to operate our curated booking service. Complete card numbers and UPI PINs are never stored by Speaker Booker.'],
      ['How We Use Your Data', 'Your data is used strictly to review booking requests, verify speaker availability, issue payment requests, generate invoices, prevent abuse/fraud, and provide customer support.'],
      ['Private Speaker Information', 'Speaker personal phone numbers, direct emails, and internal pricing notes are stored strictly for Admin coordination and are never exposed through public profiles or APIs.'],
      ['Third-Party Services', 'Payments are processed via Razorpay (or server-verified sandbox in local testing). Authentication, cloud hosting, and transactional email providers operate under their respective privacy terms when configured in production.'],
      ['Your Rights (DPDP Act 2023)', 'You may review, update, export, or request deletion/deactivation of your personal data from My Bookings → Profile & Settings or by contacting our Grievance Officer.'],
      ['Security & Retention', 'We apply password hashing, HTTP-only sessions, rate limiting, audit logs, and least-privilege access controls. Records required for tax/financial reconciliation are retained per applicable Indian law.'],
    ],
  },
  terms: {
    title: 'Terms & Conditions',
    updated: 'Policy Version 2026-01 • Governed by Indian Law',
    sections: [
      ['Platform Model & Central Authority', 'Speaker Booker operates strictly as a curated, administrator-controlled booking bureau. Submitting a request does NOT book, reserve, allocate, or confirm any speaker. Only the Admin may approve, allocate, price, and confirm a booking.'],
      ['Booking & Payment Obligations', 'Final charges, session terms, and applicable GST are set by the Admin after verifying speaker availability. Bookings are confirmed only after server-side payment verification and final Admin approval.'],
      ['Availability Disclaimer', 'Unverified or public calendar windows do not guarantee speaker availability until personally confirmed by the speaker and administrator.'],
      ['Cancellations, Refunds & Force Majeure', 'Cancellations made after payment are subject to a 10% cancellation and processing fee deduction (90% eligible for refund upon Admin review). See our Cancellation & Refund Policy for full terms. Neither party is liable for delays caused by force majeure events beyond reasonable control.'],
      ['Prohibited Conduct & IP', 'Users must not bypass platform approval, scrape private data, misrepresent event details, or attempt unauthorized access. All site content and trademarks remain the property of their respective owners.'],
      ['Governing Law & Disputes', 'These terms are governed by the laws of India, including the Information Technology Act, 2000 and DPDP Act, 2023. Disputes are subject to the exclusive jurisdiction of competent Indian courts.'],
    ],
  },
  refunds: {
    title: 'Cancellation & Refund Policy',
    updated: 'Policy Version 2026-02 • 10% Post-Payment Deduction',
    sections: [
      ['Before Payment', 'Pending booking requests cancelled before payment is made carry no cancellation fee. You may cancel directly from My Bookings.'],
      ['After Payment (10% Cancellation Fee Deduction)', 'If a customer cancels a speaker booking after payment has been made/verified, a 10% cancellation and processing fee is automatically deducted from the paid amount. The remaining 90% of the paid amount is eligible for refund after Admin review.'],
      ['Refund Breakdown Example', 'For example, on a paid booking of ₹1,00,000, a 10% cancellation fee of ₹10,000 is deducted and ₹90,000 is the net refundable amount.'],
      ['Refund Processing', 'Approved refunds record gross paid amount, 10% cancellation fee, and net refund transparently in the ledger and void the corresponding invoice upon completion. Bank/UPI settlement timelines typically range from 5–7 business days.'],
      ['Speaker Post-Approval Cancellation (10% Fine)', 'If a speaker cancels an engagement after approving/accepting it, the speaker is fined 10% of the agreed amount they were willing to charge. Penalties are tracked in the Speaker & Admin Penalty Ledger.'],
    ],
  },
  'speaker-agreement': {
    title: 'Speaker Participation Agreement',
    updated: 'Policy Version 2026-01',
    sections: [
      ['Profile Verification & Visibility', 'Only the Admin may verify and publish speaker profiles. Profile updates submitted by speakers require administrator review before going live.'],
      ['Booking Invitations', 'Speakers only view invitations explicitly assigned to them and never access the customer database or marketplace directly.'],
      ['No Automatic Confirmation', 'A speaker’s availability response does not automatically confirm a booking; final confirmation remains under Admin authority.'],
      ['Cancellation Fine After Approval (10%)', 'Once a speaker approves/confirms an allocated engagement, cancelling it incurs a 10% fine based on the agreed amount the speaker was willing to charge.'],
      ['Payment Details & Payout Privacy', 'Speakers may opt in to publish their hourly rate and general payment terms on their public profile. Private bank account, IFSC, and UPI payout credentials are encrypted at rest (AES-256-GCM) and accessible strictly to the speaker and Admin.'],
    ],
  },
  'code-of-conduct': {
    title: 'Code of Conduct',
    updated: 'Policy Version 2026-01',
    sections: [
      ['Professional Respect', 'Event organizers, attendees, and speakers must maintain respectful, inclusive, and harassment-free communication across every engagement.'],
      ['Accurate Representations', 'Organizations must accurately describe audience size, event purpose, commercial intent, and recording/streaming rights prior to allocation.'],
    ],
  },
  cookies: {
    title: 'Cookie Policy',
    updated: 'Policy Version 2026-01',
    sections: [
      ['Essential Cookies', 'We use an HTTP-only session cookie strictly to keep you securely signed in. Local storage is used only for theme preference, shortlist bookmarks, and speaker comparison selection.'],
      ['No Invasive Trackers', 'No third-party advertising trackers are loaded by default.'],
    ],
  },
  guidelines: {
    title: 'Community Guidelines',
    updated: 'Policy Version 2026-01',
    sections: [
      ['Testimonials & Reviews', 'Testimonials are published only with explicit speaker/customer consent and administrator moderation.'],
      ['Fair Usage', 'Automated scraping, spam submissions, and abusive requests are blocked via rate limiting and monitored in our Security Center.'],
    ],
  },
  disclaimer: {
    title: 'Disclaimer & TEDx Non-Affiliation Notice',
    updated: 'Policy Version 2026-01',
    sections: [
      ['TED / TEDx Independence', 'Speaker Booker is an independent curated speaker bureau. We are NOT affiliated with, sponsored by, or endorsed by TED or TEDx. Any reference to TEDx speaking experience applies solely to an individual speaker’s independently verified speaking history.'],
      ['Legal Notice', 'Legal templates provided in this application are designed for Indian operations (DPDP Act 2023, IT Act 2000) and should be reviewed by qualified legal counsel before commercial production launch.'],
    ],
  },
  'data-deletion': {
    title: 'Data Deletion Policy',
    updated: 'Policy Version 2026-01',
    sections: [
      ['Self-Service Deactivation', 'Authenticated customers and speakers can deactivate their account directly from My Bookings → Profile & Settings.'],
      ['Deletion Requests', 'Full personal data erasure requests (excluding legally mandated tax/invoice audit records) may be sent to curator@speakerbooker.com and are processed within 30 days.'],
    ],
  },
  contact: {
    title: 'Contact & Grievance Redressal',
    updated: 'DPDP Act 2023 & IT Act 2000 Contact',
    sections: [
      ['Bureau & Curator Desk', 'Email: curator@speakerbooker.com • Operating Hours: Mon–Fri, 10:00 AM – 6:30 PM IST.'],
      ['Grievance Officer', 'For privacy, data access, or takedown inquiries, submit a Support Ticket via your dashboard or email grievance@speakerbooker.com. Initial acknowledgement within 48 hours.'],
    ],
  },
};

export function renderLegalPage(container, { params }) {
  const slug = params.slug || 'privacy';
  const doc = LEGAL_DOCS[slug] || LEGAL_DOCS.privacy;

  container.innerHTML = `
    <div class="container reveal" style="max-width:980px">
      <div class="grid-2" style="grid-template-columns:250px 1fr;align-items:start">
        <aside class="card" style="padding:0.9rem">
          <strong class="text-sm" style="display:block;padding:0.35rem 0.6rem;color:var(--text-subtle);text-transform:uppercase;letter-spacing:0.04em">Legal Center</strong>
          <nav style="display:flex;flex-direction:column;gap:0.2rem;margin-top:0.35rem">
            ${Object.entries(LEGAL_DOCS)
              .map(
                ([k, d]) =>
                  `<a href="/legal/${k}" data-link style="padding:0.45rem 0.65rem;border-radius:8px;font-size:0.85rem;font-weight:${k === slug ? '700' : '500'};background:${k === slug ? 'var(--accent-soft)' : 'transparent'};color:${k === slug ? 'var(--accent)' : 'var(--text-muted)'}">${escapeHtml(d.title)}</a>`
              )
              .join('')}
          </nav>
        </aside>

        <article class="card" style="padding:2rem">
          <span class="badge badge-neutral mb-1">${escapeHtml(doc.updated)}</span>
          <h1 style="font-family:var(--font-display);margin:0.35rem 0 1.25rem">${escapeHtml(doc.title)}</h1>
          <div class="alert alert-info text-sm">
            Drafted for Indian operations (DPDP Act 2023 &amp; IT Act 2000). Have final documents reviewed by qualified legal counsel before public launch.
          </div>
          ${doc.sections
            .map(
              ([heading, body]) => `
            <section style="margin-top:1.35rem">
              <h3 style="margin:0 0 0.35rem;font-size:1.05rem">${escapeHtml(heading)}</h3>
              <p class="text-muted text-sm" style="margin:0;line-height:1.65">${escapeHtml(body)}</p>
            </section>
          `
            )
            .join('')}
        </article>
      </div>
    </div>
  `;
}

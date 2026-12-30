import { api } from '../api.js';
import { escapeHtml } from '../ui.js';

export async function renderAbout(container) {
  const res = await api.get('/api/contact-info').catch(() => ({ contact: {} }));
  const c = res?.contact || {};
  container.innerHTML = `
    <div class="container reveal" style="max-width:860px">
      <div class="page-header">
        <div>
          <h1>About <span>${escapeHtml(c.organizationName || 'Speaker Booker')}</span></h1>
          <p>Human-coordinated speaker discovery, custom quotation preparation, and verified booking management across India.</p>
        </div>
        <a href="/speakers" class="btn btn-primary btn-sm" data-link>Browse Speakers</a>
      </div>

      <div class="card mb-2">
        <h3 style="margin:0 0 0.5rem">Our Booking Model</h3>
        <p class="text-muted">Speaker Booker connects colleges, universities, corporates, and event organizers with verified keynote speakers, educators, founders, and industry practitioners. Commercial fees are never published openly — every request receives a private, itemized quotation prepared and reviewed by our team.</p>
        <p class="text-muted" style="margin-bottom:0">Once you accept a quotation, our customer-care desk coordinates payment directly and manually verifies proof before final confirmation. Complete booking, quotation, payment, and refund records remain accessible in your dashboard.</p>
      </div>

      <div class="support-strip">
        <div class="support-item"><span>Customer Care</span><strong>${escapeHtml(c.customerCareEmail || 'support@speakerbooker.in')}</strong></div>
        <div class="support-item"><span>Phone Desk</span><strong>${escapeHtml(c.customerCarePhone || '+91 98200 10001')}</strong></div>
        <div class="support-item"><span>Base Office</span><strong>${escapeHtml(c.officeCity || 'New Delhi, India')}</strong></div>
      </div>
    </div>
  `;
}

export async function renderContact(container) {
  const res = await api.get('/api/contact-info').catch(() => ({ contact: {} }));
  const c = res?.contact || {};
  container.innerHTML = `
    <div class="container reveal" style="max-width:860px">
      <div class="page-header">
        <div>
          <h1>Contact &amp; <span>Customer Care</span></h1>
          <p>Reach our coordination team for quotation enquiries, payment instructions, rescheduling, or refund support.</p>
        </div>
        <a href="/request" class="btn btn-primary btn-sm" data-link>Request a Quotation</a>
      </div>

      <div class="support-strip mb-2">
        <div class="support-item">
          <span>Email</span>
          <strong><a href="mailto:${escapeHtml(c.customerCareEmail || 'support@speakerbooker.in')}" class="btn-link">${escapeHtml(c.customerCareEmail || 'support@speakerbooker.in')}</a></strong>
        </div>
        <div class="support-item">
          <span>Phone</span>
          <strong>${escapeHtml(c.customerCarePhone || '+91 98200 10001')}</strong>
        </div>
        <div class="support-item">
          <span>Working Hours</span>
          <strong>${escapeHtml(c.supportHours || 'Mon–Sat, 9:30 AM – 6:30 PM IST')}</strong>
        </div>
      </div>

      <div class="card">
        <h3 style="margin:0 0 0.5rem">Manual Payment Coordination</h3>
        <p class="text-muted text-sm">${escapeHtml(c.acceptedPaymentMethods || 'NEFT / RTGS / IMPS Bank Transfer, UPI, Cheque (coordinated via Customer Care)')}</p>
        <p class="text-subtle text-sm" style="margin:0">Office: ${escapeHtml(c.officeCity || 'New Delhi, India')}. To receive payment instructions for an accepted quotation, open your quotation in <strong>My Dashboard</strong> and click <strong>Request Payment Instructions</strong>.</p>
      </div>
    </div>
  `;
}

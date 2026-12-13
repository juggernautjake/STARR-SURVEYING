import { NextRequest, NextResponse } from 'next/server';
import { validateQuoteAttachments, formatBytes } from '@/lib/quote-attachments';
import { normaliseHeicOrKeep } from '@/lib/media/heic-server';
// mobile-and-customer-query-gap Slice Q1 — every public intake form
// (contact, home page, /contact, pricing calculator) posts here and
// historically only fired Resend emails. Now we also INSERT a row
// into `leads` so the /admin/leads page actually surfaces queries
// the moment they land. Helper kept in `lib/leads/intake.ts` so the
// mapping is unit-testable without spinning up the route.
import {
  insertLeadFromForm,
  notifyIntakeRecipients,
  updateLeadAttachments,
  uploadLeadAttachments,
  type LeadIntakeInput,
} from '@/lib/leads/intake';
import { supabaseAdmin } from '@/lib/supabase';
import { setPreference, toE164 } from '@/lib/sms/customer-texts';
import { enforceRateLimit } from '@/lib/rate-limit';
import { checkHoneypot } from '@/lib/leads/honeypot';
import crypto from 'node:crypto';
import { CLICK_ID_FIELDS, hasAttribution, type Attribution } from '@/lib/leads/attribution';

/** The attribution fields the client posts, pulled straight off the raw body.
 *
 *  Listed explicitly rather than copied wholesale, because this is a PUBLIC endpoint: spreading whatever
 *  the client sent into a database row is how an unexpected key ends up in an insert. */
const ATTRIBUTION_FIELDS = [
  ...CLICK_ID_FIELDS,
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'landing_page', 'referrer', 'first_seen_at',
] as const;

function attributionFromBody(body: object): Attribution | null {
  const bag = body as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const key of ATTRIBUTION_FIELDS) {
    const v = bag[key];
    if (typeof v === 'string' && v.trim()) out[key] = v.trim().slice(0, 1024);
  }
  const attribution = out as Attribution;
  return hasAttribution(attribution) ? attribution : null;
}

/** The caller's address, as the proxy reports it. Shared by the throttle and the (hashed) audit trail so
 *  the two can never disagree about who a request came from. */
function clientIpOf(request: NextRequest): string {
  return (request.headers.get('x-forwarded-for') || '').split(',')[0].trim()
    || request.headers.get('x-real-ip')
    || '';
}

/**
 * A salted hash of the submitting IP — never the address itself.
 *
 * An IP is personal data under GDPR/CCPA and Enhanced Conversions has no use for it; the only thing we
 * would ever ask is "is this the same submitter as that one", which a hash answers. The salt is the
 * session secret because it already exists and is already required to be set; without one, hashing an
 * IPv4 address is decorative — the whole space is enumerable in seconds.
 */
function hashClientIp(request: NextRequest): string | null {
  const raw = clientIpOf(request);
  if (!raw) return null;
  const salt = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || '';
  if (!salt) return null; // no salt, no pretence of anonymity — record nothing
  return crypto.createHmac('sha256', salt).update(raw).digest('hex').slice(0, 32);
}

interface ResendAttachment {
  filename: string;
  content: string; // base64
}

// =============================================================================
// CONFIGURATION
// =============================================================================

// Email recipients - business notifications go to all of these.
// info-group-2026-10-23 — info@ is now a Google Workspace group
// ("Customer Inquiries") that delivers to every company inbox, so the form
// sends one copy there and the group fans it out. Sending to the members
// directly as well gave each of them two or three copies of every inquiry.
const EMAIL_RECIPIENTS = [
  'info@starr-surveying.com',
];

// Company information
const COMPANY = {
  name: 'Starr Surveying',
  address: '3779 W FM 436, Belton, TX 76513',
  website: 'https://starr-surveying.com',
  logoUrl: 'https://starr-surveying.com/logos/starr_surveying_logo_aug_2024_alt.png',
  // One public number for the whole firm (owner, 2026-09-11: "We should just have the new company
  // number listed"). It rings Hank first; the receptionist covers when he cannot answer.
  team: [
    { name: 'Henry "Hank" Maddux', title: 'RPLS #6706', phone: '(833) 842-6971', email: 'hankmaddux@starr-surveying.com' },
    { name: 'Jacob Maddux', title: 'Party Chief / Survey Technician', phone: '(833) 842-6971', email: 'jacobmaddux@starr-surveying.com' },
  ],
  proverb: '"Remove not the ancient landmark, which thy fathers have set." — Proverbs 22:28',
};

// Brand colors
const COLORS = {
  red: '#BD1218',
  blue: '#1D3095',
  darkBlue: '#152050',
  white: '#FFFFFF',
  lightGray: '#F8F9FA',
  gray: '#6B7280',
  darkGray: '#4B5563',
};

// =============================================================================
// TYPES
// =============================================================================

interface IncomingFormData {
  // Standard naming
  name?: string;
  email?: string;
  phone?: string;
  company?: string;
  propertyStreet?: string;
  propertyCity?: string;
  propertyCounty?: string;
  propertyNumber?: string;
  propertyAddress?: string;
  serviceType?: string;
  projectDetails?: string;
  preferredContact?: string;
  howHeard?: string;
  /** "Text me updates" checkbox. JSON sends a boolean; multipart sends "true"/"on". */
  smsConsent?: boolean | string;

  // Alternative naming (from ContactForm component)
  full_name?: string;
  company_name?: string;
  service_type?: string;
  property_street?: string;
  property_city?: string;
  property_county?: string;
  property_number?: string;
  property_address?: string;
  project_description?: string;
  preferred_contact_method?: string;
  how_heard?: string;

  // Calculator-specific fields
  subject?: string;
  message?: string;
  source?: string;
}

interface NormalizedData {
  name: string;
  email: string;
  phone: string;
  company: string;
  propertyAddress: string;
  propertyCounty: string;
  propertyNumber: string;
  serviceType: string;
  projectDetails: string;
  preferredContact: string;
  howHeard: string;
  /** The customer ticked "Text me updates". Recorded on the lead so a text to them is defensible. */
  smsConsent: boolean;
  source: string;
  subject: string;
  message: string;
  attachments: Array<{ name: string; size: number }>;
}

interface ParsedCalculatorData {
  surveyType: string;
  estimateRange: string;
  isRush: boolean;
  projectDetails: Array<{ label: string; value: string }>;
  userNotes: string;
}

// =============================================================================
// UNIQUE REFERENCE NUMBER GENERATOR
// =============================================================================

function generateReferenceNumber(): string {
  const now = new Date();
  const centralTime = new Date(now.toLocaleString('en-US', { timeZone: 'America/Chicago' }));
  
  const year = centralTime.getFullYear().toString().slice(-2);
  const month = (centralTime.getMonth() + 1).toString().padStart(2, '0');
  const day = centralTime.getDate().toString().padStart(2, '0');
  const hours = centralTime.getHours().toString().padStart(2, '0');
  const minutes = centralTime.getMinutes().toString().padStart(2, '0');
  const seconds = centralTime.getSeconds().toString().padStart(2, '0');
  
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let randomSuffix = '';
  for (let i = 0; i < 3; i++) {
    randomSuffix += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  
  return `SS-${year}${month}${day}-${hours}${minutes}${seconds}-${randomSuffix}`;
}

// =============================================================================
// CALCULATOR MESSAGE PARSER
// =============================================================================

function parseCalculatorMessage(message: string): ParsedCalculatorData {
  // Extract survey type
  const surveyTypeMatch = message.match(/Survey Type: ([^\n]+)/);
  const surveyType = surveyTypeMatch ? surveyTypeMatch[1].trim() : 'Survey';
  
  // Extract estimate range
  const estimateMatch = message.match(/Estimated Range: (\$[\d,]+ - \$[\d,]+)/);
  const estimateRange = estimateMatch ? estimateMatch[1] : 'See details';
  
  // Check for rush job
  const isRush = message.includes('Rush Job: Yes');
  
  // Extract user notes - these come right after "ADDITIONAL NOTES:" and before "SURVEY ESTIMATE REQUEST"
  let userNotes = '';
  const notesMatch = message.match(/ADDITIONAL NOTES:\n([\s\S]*?)(?=\n\nSURVEY ESTIMATE REQUEST|\n\n[A-Z])/);
  if (notesMatch && notesMatch[1]) {
    userNotes = notesMatch[1].trim();
    if (userNotes.toLowerCase() === 'none' || userNotes === '') {
      userNotes = '';
    }
  }
  
  // Extract project details from the PROJECT DETAILS section
  const projectDetails: Array<{ label: string; value: string }> = [];
  const detailsMatch = message.match(/PROJECT DETAILS:[\s-]*\n([\s\S]*?)(?=\n\nSubmitted:|$)/);
  
  if (detailsMatch && detailsMatch[1]) {
    const lines = detailsMatch[1].split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed && trimmed.includes(':') && !trimmed.startsWith('-')) {
        const colonIndex = trimmed.indexOf(':');
        const label = trimmed.substring(0, colonIndex).trim();
        const value = trimmed.substring(colonIndex + 1).trim();
        if (label && value && !label.includes('---')) {
          projectDetails.push({ label, value });
        }
      }
    }
  }
  
  return {
    surveyType,
    estimateRange,
    isRush,
    projectDetails,
    userNotes,
  };
}

// =============================================================================
// HTML EMAIL STYLES
// =============================================================================

function getEmailStyles(): string {
  return `
    body { 
      margin: 0; 
      padding: 0; 
      font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; 
      background-color: ${COLORS.lightGray}; 
      color: #333;
    }
    .email-wrapper {
      max-width: 650px;
      margin: 0 auto;
      background-color: ${COLORS.white};
    }
    .header {
      background: linear-gradient(135deg, ${COLORS.red} 0%, ${COLORS.blue} 100%);
      padding: 30px 20px;
      text-align: center;
    }
    .header img {
      max-height: 80px;
      width: auto;
    }
    .header-title {
      color: ${COLORS.white};
      font-size: 24px;
      font-weight: bold;
      margin: 15px 0 5px 0;
      text-shadow: 0 1px 2px rgba(0,0,0,0.2);
    }
    .header-subtitle {
      color: rgba(255,255,255,0.9);
      font-size: 14px;
      margin: 0;
    }
    .reference-bar {
      background-color: ${COLORS.darkBlue};
      padding: 12px 20px;
      text-align: center;
    }
    .reference-label {
      color: rgba(255,255,255,0.7);
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 1px;
      margin: 0;
    }
    .reference-number {
      color: ${COLORS.white};
      font-size: 18px;
      font-weight: bold;
      font-family: 'Courier New', monospace;
      letter-spacing: 1px;
      margin: 5px 0 0 0;
    }
    .content {
      padding: 30px;
    }
    .greeting {
      font-size: 18px;
      color: ${COLORS.darkBlue};
      margin-bottom: 20px;
    }
    .section {
      background-color: ${COLORS.lightGray};
      border-radius: 8px;
      padding: 20px;
      margin-bottom: 20px;
      border-left: 4px solid ${COLORS.blue};
    }
    .section--red {
      border-left-color: ${COLORS.red};
    }
    .section-title {
      font-size: 14px;
      font-weight: bold;
      color: ${COLORS.blue};
      text-transform: uppercase;
      letter-spacing: 0.5px;
      margin: 0 0 15px 0;
      padding-bottom: 8px;
      border-bottom: 2px solid ${COLORS.red};
    }
    .section-title--red {
      color: ${COLORS.red};
      border-bottom-color: ${COLORS.blue};
    }
    .field {
      margin-bottom: 12px;
    }
    .field:last-child {
      margin-bottom: 0;
    }
    .field-label {
      font-size: 11px;
      font-weight: bold;
      color: ${COLORS.gray};
      text-transform: uppercase;
      letter-spacing: 0.5px;
      margin-bottom: 3px;
    }
    .field-value {
      font-size: 15px;
      color: #333;
      word-break: break-word;
    }
    .field-value a {
      color: ${COLORS.blue};
      text-decoration: none;
    }
    .field-value a:hover {
      text-decoration: underline;
    }
    .estimate-box {
      background: linear-gradient(135deg, #ECFDF5 0%, #D1FAE5 100%);
      border: 2px solid #10B981;
      border-radius: 10px;
      padding: 20px;
      text-align: center;
      margin-bottom: 20px;
    }
    .estimate-label {
      font-size: 12px;
      color: #065F46;
      text-transform: uppercase;
      letter-spacing: 1px;
      margin: 0 0 8px 0;
    }
    .estimate-range {
      font-size: 28px;
      font-weight: bold;
      color: #065F46;
      margin: 0;
    }
    .rush-badge {
      display: inline-block;
      background-color: #FEF3C7;
      color: #92400E;
      font-size: 12px;
      font-weight: bold;
      padding: 5px 12px;
      border-radius: 20px;
      margin-top: 10px;
      border: 1px solid #F59E0B;
    }
    .details-list {
      list-style: none;
      padding: 0;
      margin: 0;
    }
    .details-list li {
      padding: 8px 0;
      border-bottom: 1px solid #E5E7EB;
      font-size: 14px;
    }
    .details-list li:last-child {
      border-bottom: none;
    }
    .details-list strong {
      color: ${COLORS.darkBlue};
    }
    .notes-box {
      background-color: #FFF;
      border: 1px solid #E5E7EB;
      border-radius: 6px;
      padding: 15px;
      font-size: 14px;
      line-height: 1.6;
      white-space: pre-wrap;
      color: ${COLORS.darkGray};
    }
    .cta-section {
      text-align: center;
      padding: 20px 0;
    }
    .cta-button {
      display: inline-block;
      background: linear-gradient(135deg, ${COLORS.red} 0%, ${COLORS.blue} 100%);
      color: #FFFFFF;
      font-size: 14px;
      font-weight: bold;
      padding: 12px 30px;
      border-radius: 6px;
      text-decoration: none;
    }
    .divider {
      height: 1px;
      background: linear-gradient(90deg, transparent, ${COLORS.blue}, ${COLORS.red}, transparent);
      margin: 25px 0;
    }
    .footer {
      background-color: ${COLORS.darkBlue};
      padding: 30px;
      text-align: center;
    }
    .footer-company {
      color: ${COLORS.white};
      font-size: 16px;
      font-weight: bold;
      margin: 0 0 5px 0;
    }
    .footer-address {
      color: rgba(255,255,255,0.7);
      font-size: 13px;
      margin: 0 0 20px 0;
    }
    .footer-team {
      margin-bottom: 20px;
    }
    .footer-person {
      display: inline-block;
      margin: 10px 20px;
      text-align: left;
    }
    .footer-person-name {
      color: ${COLORS.white};
      font-size: 14px;
      font-weight: bold;
      margin: 0;
    }
    .footer-person-title {
      color: rgba(255,255,255,0.6);
      font-size: 11px;
      margin: 2px 0;
    }
    .footer-person-contact {
      color: rgba(255,255,255,0.8);
      font-size: 12px;
      margin: 2px 0;
    }
    .footer-person-contact a {
      color: rgba(255,255,255,0.8);
      text-decoration: none;
    }
    .footer-proverb {
      color: rgba(255,255,255,0.6);
      font-size: 12px;
      font-style: italic;
      margin: 20px 0 0 0;
      padding-top: 15px;
      border-top: 1px solid rgba(255,255,255,0.2);
    }
    .footer-copyright {
      color: rgba(255,255,255,0.4);
      font-size: 11px;
      margin: 15px 0 0 0;
    }
    .timestamp {
      text-align: center;
      font-size: 12px;
      color: ${COLORS.gray};
      margin-top: 20px;
    }
  `;
}

function getEmailHeader(title: string, subtitle: string): string {
  return `
    <div class="header">
      <img src="${COMPANY.logoUrl}" alt="Starr Surveying" style="max-height: 80px; width: auto;">
      <p class="header-title">${title}</p>
      <p class="header-subtitle">${subtitle}</p>
    </div>
  `;
}

function getEmailFooter(): string {
  return `
    <div class="footer">
      <p class="footer-company">${COMPANY.name}</p>
      <p class="footer-address">${COMPANY.address}</p>
      
      <div class="footer-team">
        ${COMPANY.team.map(person => `
          <div class="footer-person">
            <p class="footer-person-name">${person.name}</p>
            <p class="footer-person-title">${person.title}</p>
            <p class="footer-person-contact">
              <a href="tel:${person.phone.replace(/\D/g, '')}">${person.phone}</a>
            </p>
            <p class="footer-person-contact">
              <a href="mailto:${person.email}">${person.email}</a>
            </p>
          </div>
        `).join('')}
      </div>
      
      <p class="footer-proverb">${COMPANY.proverb}</p>
      <p class="footer-copyright">© ${new Date().getFullYear()} ${COMPANY.name}. All rights reserved.</p>
    </div>
  `;
}

function getReferenceBar(referenceNumber: string): string {
  return `
    <div class="reference-bar">
      <p class="reference-label">Reference Number</p>
      <p class="reference-number">${referenceNumber}</p>
    </div>
  `;
}

// =============================================================================
// BUSINESS EMAIL TEMPLATE (Calculator)
// =============================================================================

function buildCalculatorEmailHtml(data: NormalizedData, referenceNumber: string): string {
  const parsed = parseCalculatorMessage(data.message);
  
  const timestamp = new Date().toLocaleString('en-US', { 
    timeZone: 'America/Chicago',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  });

  // Build project details list HTML
  const detailsListHtml = parsed.projectDetails
    .map(d => `<li><strong>${d.label}:</strong> ${d.value}</li>`)
    .join('');

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>${getEmailStyles()}</style>
</head>
<body>
  <div class="email-wrapper">
    ${getEmailHeader('New Estimate Request', `${parsed.surveyType} - Website Calculator`)}
    ${getReferenceBar(referenceNumber)}
    
    <div class="content">
      <!-- Estimate Box -->
      <div class="estimate-box">
        <p class="estimate-label">Estimated Price Range</p>
        <p class="estimate-range">${parsed.estimateRange}</p>
        ${parsed.isRush ? '<span class="rush-badge">RUSH JOB REQUESTED</span>' : ''}
      </div>
      
      <!-- Contact Information -->
      <div class="section">
        <h2 class="section-title">Contact Information</h2>
        <div class="field">
          <div class="field-label">Name</div>
          <div class="field-value">${data.name}</div>
        </div>
        <div class="field">
          <div class="field-label">Email</div>
          <div class="field-value"><a href="mailto:${data.email}">${data.email}</a></div>
        </div>
        <div class="field">
          <div class="field-label">Phone</div>
          <div class="field-value"><a href="tel:${data.phone.replace(/\D/g, '')}">${data.phone}</a></div>
        </div>
      </div>
      
      <!-- Project Details -->
      <div class="section section--red">
        <h2 class="section-title section-title--red">Project Details</h2>
        <ul class="details-list">
          <li><strong>Survey Type:</strong> ${parsed.surveyType}</li>
          ${detailsListHtml}
        </ul>
      </div>
      
      ${parsed.userNotes ? `
      <!-- Additional Notes from Customer -->
      <div class="section">
        <h2 class="section-title">Additional Notes from Customer</h2>
        <div class="notes-box">${parsed.userNotes}</div>
      </div>
      ` : ''}
      
      <div class="divider"></div>
      
      <p class="timestamp">Submitted on ${timestamp} via Website Calculator</p>
    </div>
    
    ${getEmailFooter()}
  </div>
</body>
</html>
  `.trim();
}

// =============================================================================
// BUSINESS EMAIL TEMPLATE (Contact Form)
// =============================================================================

function buildContactFormEmailHtml(data: NormalizedData, referenceNumber: string): string {
  const timestamp = new Date().toLocaleString('en-US', { 
    timeZone: 'America/Chicago',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  });

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>${getEmailStyles()}</style>
</head>
<body>
  <div class="email-wrapper">
    ${getEmailHeader('New Contact Form Submission', 'Website Inquiry')}
    ${getReferenceBar(referenceNumber)}
    
    <div class="content">
      <!-- Contact Information -->
      <div class="section">
        <h2 class="section-title">Contact Information</h2>
        <div class="field">
          <div class="field-label">Name</div>
          <div class="field-value">${data.name}</div>
        </div>
        <div class="field">
          <div class="field-label">Email</div>
          <div class="field-value"><a href="mailto:${data.email}">${data.email}</a></div>
        </div>
        <div class="field">
          <div class="field-label">Phone</div>
          <div class="field-value"><a href="tel:${data.phone.replace(/\D/g, '')}">${data.phone}</a></div>
        </div>
        ${data.company ? `
        <div class="field">
          <div class="field-label">Company</div>
          <div class="field-value">${data.company}</div>
        </div>
        ` : ''}
        <div class="field">
          <div class="field-label">Preferred Contact Method</div>
          <div class="field-value">${data.preferredContact || 'Email'}</div>
        </div>
      </div>
      
      <!-- Property & Service -->
      <div class="section section--red">
        <h2 class="section-title section-title--red">Property & Service Information</h2>
        ${data.propertyAddress ? `
        <div class="field">
          <div class="field-label">Property Address</div>
          <div class="field-value">${data.propertyAddress}</div>
        </div>
        ` : ''}
        ${data.propertyCounty ? `
        <div class="field">
          <div class="field-label">County</div>
          <div class="field-value">${data.propertyCounty}</div>
        </div>
        ` : ''}
        ${data.propertyNumber ? `
        <div class="field">
          <div class="field-label">Property ID</div>
          <div class="field-value">${data.propertyNumber}</div>
        </div>
        ` : ''}
        ${data.serviceType ? `
        <div class="field">
          <div class="field-label">Service Requested</div>
          <div class="field-value">${data.serviceType}</div>
        </div>
        ` : ''}
        ${data.howHeard ? `
        <div class="field">
          <div class="field-label">How They Found Us</div>
          <div class="field-value">${data.howHeard}</div>
        </div>
        ` : ''}
      </div>
      
      ${data.projectDetails ? `
      <!-- Project Details -->
      <div class="section">
        <h2 class="section-title">Project Details</h2>
        <div class="notes-box">${data.projectDetails}</div>
      </div>
      ` : ''}

      ${data.attachments.length > 0 ? `
      <!-- Attachments -->
      <div class="section">
        <h2 class="section-title">Attachments (${data.attachments.length})</h2>
        <ul class="details-list">
          ${data.attachments.map(a => `<li><strong>${a.name}</strong> &nbsp;<span style="color:${COLORS.gray};">${formatBytes(a.size)}</span></li>`).join('')}
        </ul>
        <p style="font-size: 12px; color: ${COLORS.gray}; margin: 12px 0 0 0;">Files are attached to this email.</p>
      </div>
      ` : ''}

      <div class="divider"></div>

      <p class="timestamp">Submitted on ${timestamp} via Contact Form</p>
    </div>

    ${getEmailFooter()}
  </div>
</body>
</html>
  `.trim();
}

// =============================================================================
// CUSTOMER CONFIRMATION EMAIL TEMPLATE
// =============================================================================

function buildCustomerConfirmationHtml(data: NormalizedData, referenceNumber: string, isCalculator: boolean): string {
  const timestamp = new Date().toLocaleString('en-US', { 
    timeZone: 'America/Chicago',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  });

  // For calculator submissions, include full estimate details
  let estimateSection = '';
  let projectDetailsSection = '';
  
  if (isCalculator && data.message) {
    const parsed = parseCalculatorMessage(data.message);
    
    estimateSection = `
      <div class="estimate-box">
        <p class="estimate-label">Your Estimated Price Range</p>
        <p class="estimate-range">${parsed.estimateRange}</p>
        <p style="color: #065F46; font-size: 14px; margin-top: 10px;">${parsed.surveyType}</p>
        ${parsed.isRush ? '<span class="rush-badge">RUSH JOB REQUESTED</span>' : ''}
      </div>
    `;
    
    // Build project details for customer email
    const detailsListHtml = parsed.projectDetails
      .map(d => `<li><strong>${d.label}:</strong> ${d.value}</li>`)
      .join('');
    
    projectDetailsSection = `
      <div class="section section--red">
        <h2 class="section-title section-title--red">Your Project Details</h2>
        <ul class="details-list">
          <li><strong>Survey Type:</strong> ${parsed.surveyType}</li>
          ${detailsListHtml}
        </ul>
      </div>
      ${parsed.userNotes ? `
      <div class="section">
        <h2 class="section-title">Your Additional Notes</h2>
        <div class="notes-box">${parsed.userNotes}</div>
      </div>
      ` : ''}
    `;
  }

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>${getEmailStyles()}</style>
</head>
<body>
  <div class="email-wrapper">
    ${getEmailHeader('Request Received!', 'Thank you for contacting Starr Surveying')}
    ${getReferenceBar(referenceNumber)}
    
    <div class="content">
      <p class="greeting">Hello ${data.name.split(' ')[0]},</p>
      
      <p style="font-size: 15px; color: ${COLORS.darkGray}; line-height: 1.7;">
        Thank you for reaching out to Starr Surveying! We have received your ${isCalculator ? 'estimate request' : 'inquiry'} 
        and will review it promptly. You can expect to hear back from us within <strong>24 business hours</strong>.
      </p>
      
      ${estimateSection}
      
      <!-- Your Contact Information -->
      <div class="section">
        <h2 class="section-title">Your Contact Information</h2>
        <div class="field">
          <div class="field-label">Reference Number</div>
          <div class="field-value" style="font-family: 'Courier New', monospace; font-weight: bold; color: ${COLORS.blue};">${referenceNumber}</div>
        </div>
        <div class="field">
          <div class="field-label">Name</div>
          <div class="field-value">${data.name}</div>
        </div>
        <div class="field">
          <div class="field-label">Email</div>
          <div class="field-value">${data.email}</div>
        </div>
        <div class="field">
          <div class="field-label">Phone</div>
          <div class="field-value">${data.phone}</div>
        </div>
      </div>
      
      ${projectDetailsSection}
      
      ${!isCalculator && data.propertyAddress ? `
      <div class="section">
        <h2 class="section-title">Property Information</h2>
        <div class="field">
          <div class="field-label">Property Address</div>
          <div class="field-value">${data.propertyAddress}</div>
        </div>
        ${data.propertyCounty ? `
        <div class="field">
          <div class="field-label">County</div>
          <div class="field-value">${data.propertyCounty}</div>
        </div>
        ` : ''}
        ${data.propertyNumber ? `
        <div class="field">
          <div class="field-label">Property ID</div>
          <div class="field-value">${data.propertyNumber}</div>
        </div>
        ` : ''}
        ${data.serviceType ? `
        <div class="field">
          <div class="field-label">Service Requested</div>
          <div class="field-value">${data.serviceType}</div>
        </div>
        ` : ''}
      </div>
      ` : ''}
      
      ${!isCalculator && data.projectDetails ? `
      <div class="section">
        <h2 class="section-title">Your Message</h2>
        <div class="notes-box">${data.projectDetails}</div>
      </div>
      ` : ''}

      ${data.attachments.length > 0 ? `
      <div class="section">
        <h2 class="section-title">Files You Sent (${data.attachments.length})</h2>
        <ul class="details-list">
          ${data.attachments.map(a => `<li><strong>${a.name}</strong> &nbsp;<span style="color:${COLORS.gray};">${formatBytes(a.size)}</span></li>`).join('')}
        </ul>
      </div>
      ` : ''}

      <!-- What's Next -->
      <div class="section section--red">
        <h2 class="section-title section-title--red">What Happens Next?</h2>
        <ul style="margin: 0; padding-left: 20px; color: ${COLORS.darkGray}; line-height: 1.8;">
          <li>Our team will review your request</li>
          <li>We may reach out if we need additional information</li>
          <li>You'll receive a detailed quote or response within 24 business hours</li>
          <li>Feel free to call us anytime if you have urgent questions</li>
        </ul>
      </div>
      
      <div class="divider"></div>
      
      <div class="cta-section">
        <p style="margin-bottom: 15px; color: ${COLORS.gray};">Questions? Give us a call!</p>
        <a href="tel:8338426971" class="cta-button" style="color: #FFFFFF;">Call (833) 842-6971</a>
      </div>
      
      <p class="timestamp">Submitted on ${timestamp}</p>
    </div>
    
    ${getEmailFooter()}
  </div>
</body>
</html>
  `.trim();
}

// =============================================================================
// PLAIN TEXT EMAIL BUILDERS
// =============================================================================

function buildPlainTextEmail(data: NormalizedData, referenceNumber: string, isCalculator: boolean): string {
  const timestamp = new Date().toLocaleString('en-US', { 
    timeZone: 'America/Chicago',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  });

  if (isCalculator) {
    const parsed = parseCalculatorMessage(data.message);
    
    let text = `STARR SURVEYING - NEW ESTIMATE REQUEST\n`;
    text += `========================================\n`;
    text += `Reference: ${referenceNumber}\n\n`;
    text += `ESTIMATE: ${parsed.estimateRange}\n`;
    text += `Survey Type: ${parsed.surveyType}\n`;
    if (parsed.isRush) text += `** RUSH JOB REQUESTED **\n`;
    text += `\nCONTACT INFORMATION\n`;
    text += `-------------------\n`;
    text += `Name: ${data.name}\n`;
    text += `Email: ${data.email}\n`;
    text += `Phone: ${data.phone}\n`;
    text += `\nPROJECT DETAILS\n`;
    text += `---------------\n`;
    for (const detail of parsed.projectDetails) {
      text += `${detail.label}: ${detail.value}\n`;
    }
    if (parsed.userNotes) {
      text += `\nADDITIONAL NOTES\n`;
      text += `----------------\n`;
      text += `${parsed.userNotes}\n`;
    }
    text += `\n----------------------------------------\n`;
    text += `Submitted: ${timestamp}\n`;
    text += `Source: Website Calculator`;
    
    return text;
  }

  return `
STARR SURVEYING - NEW CONTACT FORM SUBMISSION
=============================================
Reference: ${referenceNumber}

CONTACT INFORMATION
-------------------
Name: ${data.name}
Email: ${data.email}
Phone: ${data.phone}
Company: ${data.company || 'Not provided'}
Preferred Contact: ${data.preferredContact || 'Email'}

PROPERTY & SERVICE
------------------
Property Address: ${data.propertyAddress || 'Not provided'}
County: ${data.propertyCounty || 'Not provided'}
Property ID: ${data.propertyNumber || 'Not provided'}
Service Type: ${data.serviceType || 'Not specified'}
How They Found Us: ${data.howHeard || 'Not specified'}

PROJECT DETAILS
---------------
${data.projectDetails || 'No details provided'}
${data.attachments.length > 0 ? `
ATTACHMENTS (${data.attachments.length})
----------------------------------------
${data.attachments.map(a => `- ${a.name} (${formatBytes(a.size)})`).join('\n')}
` : ''}
----------------------------------------
Submitted: ${timestamp}
Source: Website Contact Form
  `.trim();
}

function buildCustomerPlainText(data: NormalizedData, referenceNumber: string, isCalculator: boolean): string {
  let text = `Thank you for contacting Starr Surveying!\n\n`;
  text += `Reference Number: ${referenceNumber}\n\n`;
  text += `We have received your request and will respond within 24 business hours.\n\n`;
  
  if (isCalculator && data.message) {
    const parsed = parseCalculatorMessage(data.message);
    text += `YOUR ESTIMATE REQUEST\n`;
    text += `---------------------\n`;
    text += `Estimated Range: ${parsed.estimateRange}\n`;
    text += `Survey Type: ${parsed.surveyType}\n`;
    if (parsed.isRush) text += `Rush Job: Yes\n`;
    text += `\n`;
    for (const detail of parsed.projectDetails) {
      text += `${detail.label}: ${detail.value}\n`;
    }
    if (parsed.userNotes) {
      text += `\nYour Notes: ${parsed.userNotes}\n`;
    }
    text += `\n`;
  }
  
  text += `YOUR CONTACT INFORMATION\n`;
  text += `------------------------\n`;
  text += `Name: ${data.name}\n`;
  text += `Email: ${data.email}\n`;
  text += `Phone: ${data.phone}\n`;
  
  if (!isCalculator) {
    if (data.propertyAddress) text += `Property: ${data.propertyAddress}\n`;
    if (data.propertyCounty) text += `County: ${data.propertyCounty}\n`;
    if (data.propertyNumber) text += `Property ID: ${data.propertyNumber}\n`;
    if (data.serviceType) text += `Service: ${data.serviceType}\n`;
    if (data.projectDetails) text += `\nYour Message:\n${data.projectDetails}\n`;
  }

  if (data.attachments.length > 0) {
    text += `\nFiles You Sent (${data.attachments.length}):\n`;
    for (const a of data.attachments) text += `- ${a.name} (${formatBytes(a.size)})\n`;
  }

  text += `\nIf you have any urgent questions, please call us at (833) 842-6971.\n\n`;
  text += `---\n`;
  text += `Starr Surveying\n`;
  text += `${COMPANY.address}\n`;
  text += `${COMPANY.proverb}`;
  
  return text;
}

// =============================================================================
// EMAIL SENDING FUNCTION (Resend)
// =============================================================================

async function sendEmail(
  apiKey: string,
  to: string[],
  replyTo: string,
  subject: string,
  text: string,
  html: string,
  attachments?: ResendAttachment[]
): Promise<boolean> {
  try {
    const payload: Record<string, unknown> = {
      from: 'Starr Surveying <noreply@starr-surveying.com>',
      to,
      reply_to: replyTo,
      subject,
      text,
      html,
    };
    if (attachments && attachments.length > 0) {
      payload.attachments = attachments;
    }
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const error = await response.json();
      console.error('Resend API error:', error);
      return false;
    }

    return true;
  } catch (error) {
    console.error('Email send error:', error);
    return false;
  }
}

// =============================================================================
// MAIN API HANDLER
// =============================================================================

// lead-attachments-storage-2026-06-18 — carry the raw file bytes
// alongside the Resend-friendly base64 + the metadata summary so the
// contact-route handler can upload the bytes to Supabase Storage after
// the lead row lands.
interface UploadableFile {
  name: string;
  size: number;
  bytes: Buffer;
  contentType: string;
}

async function parseRequest(
  request: NextRequest
): Promise<{
  body: IncomingFormData;
  files: ResendAttachment[];
  fileSummaries: Array<{ name: string; size: number }>;
  uploadable: UploadableFile[];
}> {
  const contentType = request.headers.get('content-type') || '';

  // JSON path — the calculator + the previous form-pre-attachments path
  if (contentType.includes('application/json')) {
    const body = (await request.json()) as IncomingFormData;
    return { body, files: [], fileSummaries: [], uploadable: [] };
  }

  // Multipart path — the new quote-form-with-attachments path.
  // Form fields come back as strings; "attachments" is repeated per file.
  const form = await request.formData();
  const body: IncomingFormData = {};
  const files: ResendAttachment[] = [];
  const fileSummaries: Array<{ name: string; size: number }> = [];
  const uploadable: UploadableFile[] = [];

  for (const [key, value] of form.entries()) {
    if (key === 'attachments' && value instanceof File) {
      // A customer's iPhone photo arrives as HEIC; the office opens it on Windows. The quote form
      // converts in the browser — this is the net for anything that did not (2026-09-27). If it
      // cannot be converted, the original is kept: a customer's file is never dropped.
      const norm = await normaliseHeicOrKeep({
        bytes: Buffer.from(await value.arrayBuffer()),
        name: value.name,
        type: value.type || 'application/octet-stream',
      });
      const buf = norm.bytes;
      fileSummaries.push({ name: norm.name, size: buf.length });
      files.push({ filename: norm.name, content: buf.toString('base64') });
      uploadable.push({
        name: norm.name,
        size: buf.length,
        bytes: buf,
        contentType: norm.contentType,
      });
    } else if (typeof value === 'string') {
      (body as Record<string, string>)[key] = value;
    }
  }
  return { body, files, fileSummaries, uploadable };
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    // ── A1-2: THE THROTTLE, and it goes FIRST ───────────────────────────────────────────────────────
    //
    // Before this, one submission cost three outbound emails, an attachment upload, and a database write,
    // with nothing limiting how many a single caller could make. The dangerous part is not the volume —
    // it is that exhausting the Resend quota stops REAL customer enquiries being emailed to anyone, and
    // that failure is silent. It looks precisely like a quiet week.
    //
    // Two buckets, both per IP because there is no user here. `contact-form` (5 / 10 min) stops a burst;
    // `contact-form-daily` (20 / day) stops the slow grind that never trips the burst limit. Checked in
    // that order so a person who simply resubmitted gets the actionable message, not the 24-hour one.
    //
    // Placed above `parseRequest` deliberately: parsing a multipart body means READING THE UPLOADED FILES
    // into memory. Throttling after that point would still let an abuser make us do the expensive part.
    const ip = clientIpOf(request);
    const limited = (await enforceRateLimit('contact-form', null, { ip }))
      ?? (await enforceRateLimit('contact-form-daily', null, { ip }));
    if (limited) return limited;

    const { body, files, fileSummaries, uploadable } = await parseRequest(request);
    const referenceNumber = generateReferenceNumber();

    // ── A1-3: THE HONEYPOT ──────────────────────────────────────────────────────────────────────────
    //
    // A trapped submission is told it SUCCEEDED and nothing is sent, stored or emailed. That is
    // deliberate: a bot that gets an error retries, mutates, and eventually finds the shape that works —
    // and reports the form as protected. A bot that gets a 200 goes away satisfied and learns nothing.
    //
    // The cost of that choice is that a FALSE POSITIVE IS INVISIBLE to the customer: they believe they
    // have contacted us and nobody has. So the checks are loose by design (see `lib/leads/honeypot.ts`),
    // and every trip is logged — a false positive should be findable in the log rather than in a customer
    // who never heard back.
    const verdict = checkHoneypot(body as Record<string, unknown>);
    if (verdict.trapped) {
      console.warn(`[${referenceNumber}] Intake rejected by honeypot: ${verdict.reason}`);
      return NextResponse.json({ success: true, reference: referenceNumber });
    }

    // Server-side re-validation of attachments (client already checked,
    // but treat the client as untrusted).
    if (fileSummaries.length > 0) {
      const err = validateQuoteAttachments(fileSummaries);
      if (err) {
        return NextResponse.json(
          { success: false, message: 'Attachment validation failed', error: err.message },
          { status: 400 }
        );
      }

      // ── A1-5 · the storage this address has consumed today ──────────────────────────────────────
      //
      // `validateQuoteAttachments` caps ONE submission at 25 MB. A1-2 allows 20 submissions per address
      // per day, so the uncapped total was **500 MB from one connection** — and the only thing that would
      // have noticed is a storage bill or a quota wall.
      //
      // Charged in MEGABYTES, rounded up: the counter stores integers, so a thousand 0.4 MB uploads would
      // otherwise cost nothing at all.
      //
      // NECESSARILY AFTER `parseRequest`, unlike the burst limit above — the sizes are the thing being
      // limited and they do not exist until the body is read. That is acceptable precisely because the
      // burst limit is already above it: an abuser gets five parses per ten minutes to reach this wall.
      const megabytes = fileSummaries.reduce((sum, f) => sum + (f.size || 0), 0) / (1024 * 1024);
      const overStorage = await enforceRateLimit('contact-storage-daily', null, { ip, cost: megabytes });
      if (overStorage) return overStorage;
    }

    // Normalize field names
    const propertyStreet = body.propertyStreet || body.property_street || '';
    const propertyCity = body.propertyCity || body.property_city || '';
    const legacyAddress = body.propertyAddress || body.property_address || '';
    const combinedAddress = propertyStreet && propertyCity
      ? `${propertyStreet}, ${propertyCity}`
      : propertyStreet || propertyCity || legacyAddress;

    const data: NormalizedData = {
      name: body.name || body.full_name || '',
      email: body.email || '',
      phone: body.phone || '',
      company: body.company || body.company_name || '',
      propertyAddress: combinedAddress,
      propertyCounty: body.propertyCounty || body.property_county || '',
      propertyNumber: body.propertyNumber || body.property_number || '',
      serviceType: body.serviceType || body.service_type || '',
      projectDetails: body.projectDetails || body.project_description || '',
      preferredContact: body.preferredContact || body.preferred_contact_method || 'email',
      howHeard: body.howHeard || body.how_heard || '',
      smsConsent: body.smsConsent === true || body.smsConsent === 'true' || body.smsConsent === 'on',
      source: body.source || 'contact-form',
      subject: body.subject || '',
      message: body.message || '',
      attachments: fileSummaries,
    };

    const isCalculator = data.source === 'pricing-calculator';

    // The form's "Text me updates about this request" box is job-update consent: record it where the
    // texting rules read it (lib/sms/customer-texts.ts), not only as a sentence in the lead's notes.
    // It never undoes a STOP — only the customer texting START does that.
    if (data.smsConsent && toE164(data.phone)) {
      const at = new Date().toISOString();
      await setPreference(supabaseAdmin, toE164(data.phone)!, { job_updates: true, job_updates_at: at, job_updates_source: 'web-form', updates_offered_at: at }).catch(() => {});
    }

    // Slice Q1 — build the `leads` row payload up front so both the
    // dev-mode short-circuit AND the production return path can fire
    // the same INSERT. Calculator submissions stash structured
    // details inside `data.message`; reuse the existing parser so we
    // don't duplicate the survey-type / rush-flag / acreage extraction.
    function buildLeadIntake(): LeadIntakeInput {
      let estimatedAcreage: number | undefined;
      let serviceType: string | undefined = data.serviceType || undefined;
      let projectDetailsForLead: string = data.projectDetails || '';
      let isRush = false;
      if (isCalculator && data.message) {
        const parsed = parseCalculatorMessage(data.message);
        serviceType = parsed.surveyType || serviceType;
        isRush = parsed.isRush;
        // Pull acreage out of the structured details if present.
        const acreageEntry = parsed.projectDetails.find((e) =>
          /acreage|acres/i.test(e.label),
        );
        if (acreageEntry) {
          const num = parseFloat(acreageEntry.value.replace(/[^0-9.]/g, ''));
          if (Number.isFinite(num) && num > 0) estimatedAcreage = num;
        }
        // Calculator details + user notes become the lead's notes so
        // the bookkeeper sees what the customer actually said.
        const detailLines = parsed.projectDetails
          .map((e) => `${e.label}: ${e.value}`)
          .join('\n');
        projectDetailsForLead = [parsed.userNotes, detailLines]
          .filter((s) => s && s.trim() !== '')
          .join('\n\n');
      }
      const propertyJoined = [data.propertyAddress, data.propertyCounty]
        .filter((s) => s && s.trim() !== '')
        .join(', ');
      return {
        name: data.name,
        email: data.email,
        phone: data.phone,
        company: data.company,
        propertyAddress: propertyJoined || data.propertyAddress,
        // `body.propertyCity` isn't normalized into `data` today;
        // pass `undefined` rather than guessing. State stays at the
        // schema default 'TX'.
        city: undefined,
        state: undefined,
        serviceType,
        projectDetails: [projectDetailsForLead, data.smsConsent ? 'Customer consented to SMS updates (web form).' : '']
          .filter(Boolean)
          .join('\n'),
        estimatedAcreage,
        referenceNumber,
        source: isCalculator ? 'Pricing Calculator' : 'Website',
        // A13 — the form has asked "How Did You Hear About Us?" since launch and the answer went into
        // the notification email and nowhere else. For a phone or referral lead it is the ONLY
        // attribution signal there is, and it was being deleted on arrival.
        howHeard: data.howHeard || undefined,
        isRush,
        // lead-attachments-2026-06-18 — persist the file summaries so
        // the admin lead-detail page can list what the customer sent.
        // Byte storage in Supabase is a follow-up; for now we keep the
        // names + sizes alongside the Resend email path.
        attachments: data.attachments.map((a) => ({ name: a.name, size: a.size })),
        // G1-2 — attribution rides along with the form. Read from the raw body rather than from
        // `NormalizedData`, because these are pass-through values with no normalization to do and adding
        // thirteen fields to that interface would imply they are part of the email path, which they are
        // not: nothing about the customer's email changes because they arrived from an ad.
        attribution: attributionFromBody(body),
        clientIpHash: hashClientIp(request),
        clientUserAgent: (request.headers.get('user-agent') || '').slice(0, 512) || null,
      };
    }

    // Validate required fields. Quote / contact-form submissions also
    // require property address, county, and ID; the pricing calculator
    // has its own internal validation and skips these here.
    if (!data.name || !data.email || !data.phone) {
      return NextResponse.json(
        {
          success: false,
          message: 'Missing required fields',
          error: 'Please fill in all required fields (name, email, phone).',
        },
        { status: 400 }
      );
    }
    // ── PROPERTY ID IS OPTIONAL (2026-08-25) ──────────────────────────────────────────────────────
    //
    // It was required alongside the address and county, and it is the only field on this form a
    // prospective customer usually CANNOT answer from where they are standing: it is the county
    // appraisal district's parcel number, which means leaving the page, finding the CAD site,
    // searching their own address, and coming back.
    //
    // Required, that turns an enquiry into an errand — and this form is where paid search traffic
    // lands at $1.91 a click. A surveyor can look a parcel up from an address in seconds; a stranger
    // who has just clicked an ad will more often close the tab.
    //
    // Address and county stay required: without them the enquiry cannot be quoted or routed at all,
    // and both are things the customer already knows.
    if (!isCalculator && (!data.propertyAddress || !data.propertyCounty)) {
      return NextResponse.json(
        {
          success: false,
          message: 'Missing required fields',
          error: 'Please include the property address and county.',
        },
        { status: 400 }
      );
    }
    
    // Build email content
    const businessSubject = isCalculator
      ? `${data.subject || 'Survey Estimate Request'} [${referenceNumber}]`
      : `New Inquiry - ${data.name} [${referenceNumber}]`;
    
    const customerSubject = `Your Starr Surveying Request [${referenceNumber}]`;
    
    const businessHtml = isCalculator
      ? buildCalculatorEmailHtml(data, referenceNumber)
      : buildContactFormEmailHtml(data, referenceNumber);
    
    const businessText = buildPlainTextEmail(data, referenceNumber, isCalculator);
    const customerHtml = buildCustomerConfirmationHtml(data, referenceNumber, isCalculator);
    const customerText = buildCustomerPlainText(data, referenceNumber, isCalculator);

    // Get API key
    const RESEND_API_KEY = process.env.RESEND_API_KEY;

    // Check if Resend is configured
    if (!RESEND_API_KEY || RESEND_API_KEY === 'your_resend_api_key') {
      // Development mode - log summary only
      if (process.env.NODE_ENV === 'development') {
        console.log(`[DEV] Contact form received (ref: ${referenceNumber}) from ${data.email}`);
      }

      // ── IN PRODUCTION THIS BRANCH IS A FAULT, AND IT USED TO BE COMPLETELY SILENT ─────────────
      //
      // Found 2026-08-29 while sweeping every direct Resend caller after the same bug turned up in
      // `lib/saas/notifications/{sms,email}.ts`.
      //
      // THE GOOD NEWS FIRST, because it is the part that matters: THE LEAD IS NOT LOST. The block
      // below still inserts into `leads` and still notifies the intake staff, on purpose (Slice
      // Q1/Q2). So even with Resend unconfigured, an enquiry reaches /admin/leads and lights the
      // bell. That was a good decision and this change does not touch it.
      //
      // What was wrong is that nothing SAID so. The only log here is gated on
      // `NODE_ENV === 'development'`, so in production this path was entirely silent — the one
      // environment where it means the notification emails to the firm AND the confirmation to the
      // customer both silently did not send.
      if (process.env.NODE_ENV === 'production') {
        console.error(
          `[contact] EMAILS NOT SENT (ref: ${referenceNumber}) — `
          + `${RESEND_API_KEY ? 'RESEND_API_KEY is still the placeholder value' : 'RESEND_API_KEY is missing'}. `
          + 'The lead WAS saved and intake staff WERE notified in-app; only the emails were dropped.',
        );
      }
      // Slice Q1 — STILL insert into `leads` in dev mode so local UI
      // work against /admin/leads has real rows without needing
      // Resend wired. Failure here is silent on purpose.
      // Slice Q2 — also notify the intake-role employees so the bell
      // icon lights up in dev exactly like it will in production.
      {
        const intake = buildLeadIntake();
        const dev = await insertLeadFromForm(supabaseAdmin, intake);
        if (dev) {
          // lead-attachments-storage-2026-06-18 — upload bytes (dev mode
          // path runs against real Supabase too) and backfill the
          // storage_path. Silent fall-through on failure.
          if (uploadable.length > 0) {
            const uploaded = await uploadLeadAttachments(
              supabaseAdmin.storage,
              dev.id,
              uploadable,
            );
            await updateLeadAttachments(supabaseAdmin, dev.id, uploaded);
          }
          await notifyIntakeRecipients(supabaseAdmin, {
            leadId: dev.id,
            input: intake,
          });
        }
      }

      return NextResponse.json(
        {
          success: true,
          // NOT "dev mode - check server logs". A customer who submits an enquiry on the live site
          // must never be shown a developer's note, and "check server logs" is an instruction they
          // cannot follow for a system they do not have. The claim also has to stay TRUE: the lead
          // really was received and the firm really was notified in-app, so `success: true` is
          // honest — what did not happen is the confirmation email, and promising one that will
          // never arrive is the part worth avoiding.
          message: process.env.NODE_ENV === 'production'
            ? 'Request received. Our team has been notified and will be in touch.'
            : 'Form received (dev mode - check server logs)',
          reference: referenceNumber,
        },
        { status: 200 }
      );
    }

    // Send emails. Attachments go to the business notification only —
    // the customer confirmation already has a summary of what they
    // sent + their own copies of the files locally, so we skip
    // duplicating the payload there.
    const emailResults = await Promise.allSettled([
      // 1. Business notification email (with attachments if any)
      sendEmail(
        RESEND_API_KEY,
        EMAIL_RECIPIENTS,
        data.email,
        businessSubject,
        businessText,
        businessHtml,
        files
      ),

      // 2. Customer confirmation email
      sendEmail(
        RESEND_API_KEY,
        [data.email],
        'info@starr-surveying.com',
        customerSubject,
        customerText,
        customerHtml
      ),
    ]);

    // Check results
    const [businessEmail, customerEmail] = emailResults;
    
    // ── E1-2 · a silent mail failure becomes visible WORK ─────────────────────────────────────────
    //
    // The analysis asks two things: is the lead still captured if the email fails, and does anyone know
    // the email did not send. The first was already yes — the lead row is written regardless, a few
    // lines below. The second was a `console.error`, which on a serverless host is a line in a log
    // nobody reads, about a customer nobody replied to.
    //
    // So the failure is stamped ON THE LEAD, and the lead is given a follow-up date of TODAY — which
    // puts it straight into the queue D1-2 built. A failure that becomes a task in a list somebody
    // already works is worth more than an alert to an inbox nobody has configured.
    const emailFailed = businessEmail.status === 'rejected' || customerEmail.status === 'rejected';
    if (emailFailed) {
      console.error(`[${referenceNumber}] Email send failure:`, {
        business: businessEmail.status,
        customer: customerEmail.status,
      });
    }

    // Slice Q1 — write the lead row regardless of email outcome. The
    // email IS the legal record of the query; the lead row is a UI
    // convenience that surfaces inquiries on /admin/leads + drives
    // the Q2 notification. If the email send AND the INSERT both
    // fail, the customer still sees the 500 fallback below.
    // Slice Q2 — fan out the "new query" in-app notification to every
    // employee whose role is in INTAKE_ROUTING_ROLES so the bell-icon
    // count goes up the moment the customer hits Submit.
    {
      const intake = buildLeadIntake();
      const insertedLead = await insertLeadFromForm(supabaseAdmin, intake);
      if (insertedLead) {
        console.log(`[${referenceNumber}] Lead inserted as ${insertedLead.id}`);

        // E1-2 — if the mail did not go, say so ON THE LEAD and put it in today's queue. The office
        // then sees a row that needs a human, on a screen they already open, instead of a log line.
        //
        // Fire-and-forget and last: the customer has already been told their enquiry was received, and
        // it HAS been — the lead row above is the capture. Failing this update must not turn a captured
        // lead into a 500 for someone who did nothing wrong.
        if (emailFailed) {
          const today = new Date();
          const stamp = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
          // The existing notes are READ rather than reconstructed. `insertLeadFromForm` puts the
          // reference number at the head of `notes`, and rebuilding them from the intake input would
          // silently drop it — the one line that lets the office match an inbox email to a row.
          void (async () => {
            const { data: row } = await supabaseAdmin
              .from('leads').select('notes').eq('id', insertedLead.id).maybeSingle();
            const existing = (row as { notes?: string | null } | null)?.notes ?? '';
            const warning = `⚠ ${stamp}: the confirmation email FAILED to send for ${referenceNumber}. `
              + 'This customer has not heard from us — contact them directly.';
            await supabaseAdmin
              .from('leads')
              .update({
                follow_up_date: stamp,
                // The warning goes FIRST. A note appended below a long enquiry is a note nobody scrolls
                // to, and this one is the reason the row is in the queue at all.
                notes: [warning, existing].filter(Boolean).join('\n\n'),
              })
              .eq('id', insertedLead.id);
          })().catch(() => {});
        }
        // lead-attachments-storage-2026-06-18 — once the lead.id
        // exists, upload the customer's files to the private
        // `lead-attachments` bucket under `{leadId}/{uuid}-{name}`
        // and backfill the storage_path into the row so the admin
        // lead-detail page can sign + render download links. Failure
        // here drops back to the metadata-only attachments (the
        // bytes still went via Resend) — never blocks the customer's
        // success response.
        if (uploadable.length > 0) {
          const uploaded = await uploadLeadAttachments(
            supabaseAdmin.storage,
            insertedLead.id,
            uploadable,
          );
          const updated = await updateLeadAttachments(
            supabaseAdmin,
            insertedLead.id,
            uploaded,
          );
          const successfulUploads = uploaded.filter((a) => a.storage_path).length;
          console.log(
            `[${referenceNumber}] Attachments: ${successfulUploads}/${uploaded.length} uploaded; row updated: ${updated}`,
          );
        }
        const { recipientCount } = await notifyIntakeRecipients(supabaseAdmin, {
          leadId: insertedLead.id,
          input: intake,
        });
        console.log(`[${referenceNumber}] Notified ${recipientCount} intake recipient(s)`);
      }
    }

    // Return success if at least business email sent
    if (businessEmail.status === 'fulfilled' && businessEmail.value) {
      return NextResponse.json(
        {
          success: true,
          message: 'Thank you for your submission! We will contact you within 24 business hours.',
          reference: referenceNumber,
        },
        { status: 200 }
      );
    }

    // All failed
    return NextResponse.json(
      {
        success: false,
        message: 'Failed to send your request. Please try again or call us directly at (833) 842-6971.',
        error: 'Email service error',
      },
      { status: 500 }
    );

  } catch (error) {
    console.error('Contact form error:', error);
    return NextResponse.json(
      {
        success: false,
        message: 'An error occurred processing your request. Please try again or call us directly.',
        error: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    );
  }
}

export async function GET(): Promise<NextResponse> {
  return NextResponse.json(
    { 
      status: 'ok',
      message: 'Contact API is running',
      features: [
        'Multiple email recipients',
        'Customer confirmation emails',
        'Styled HTML emails with branding',
        'Unique reference numbers',
      ],
      timestamp: new Date().toISOString(),
    }, 
    { status: 200 }
  );
}
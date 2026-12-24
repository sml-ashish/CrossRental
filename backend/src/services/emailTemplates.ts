/**
 * Default transactional email bodies. These are seeded into the
 * `email_templates` table so they can be edited without a code deploy
 * (brief section 8); the database copy wins once it exists.
 *
 * Placeholders use {{name}} and are substituted at send time. Unknown
 * placeholders are left as-is rather than blanked, so a typo in a customised
 * template is visible instead of silently swallowing content.
 *
 * Bodies are plain text. No cards, buttons, coloured headers or footers —
 * the recipient gets the message and the link, nothing else. The stored column
 * is still called `bodyHtml` for compatibility with the existing table; it now
 * holds text only.
 */

export interface EmailTemplateSeed {
  key: string;
  subject: string;
  bodyHtml: string;
}

const plain = (...lines: string[]): string => lines.join("\n").trim();

const link = (label: string, url: string): string[] => ["", `${label}:`, url];

export const DEFAULT_EMAIL_TEMPLATES: EmailTemplateSeed[] = [
  {
    key: "vendor_invitation",
    subject: "SML Crane Portal — vendor registration",
    bodyHtml: plain(
      "Vendor registration",
      "",
      "Dear Sir,",
      "",
      "Greetings from Sanghvi Movers Ltd.",
      "",
      "We are registering vendors for our crane sourcing platform. Please activate your",
      "account with the details below, then complete the online registration form and",
      "upload the documents listed. This replaces the scanned paper form.",
      "",
      "Vendor code (your username): {{vendorCode}}",
      "Temporary password: {{temporaryPassword}}",
      "",
      "Open the link below, enter the temporary password and choose your own password.",
      "The link works until {{linkExpiresOn}}.",
      ...link("Activate your account", "{{activationUrl}}"),
      "",
      "Documents required:",
      "- Cancelled cheque copy",
      "- GST certificate",
      "- PAN card copy",
      "",
      "Your response will be appreciated to proceed further.",
    ),
  },
  {
    key: "onboarding_submitted",
    subject: "New vendor registration submitted — {{vendorName}}",
    bodyHtml: plain(
      "New vendor registration",
      "",
      "{{vendorName}} ({{vendorCode}}) has submitted a vendor registration.",
      "",
      "Email: {{vendorEmail}}",
      "Primary contact: {{primaryContact}}",
      "Secondary contact: {{secondaryContact}}",
      "PAN: {{pan}}",
      "GSTIN: {{gstn}}",
      "Registered address: {{registeredAddress}}",
      ...link("Review registration", "{{reviewUrl}}"),
    ),
  },
  {
    key: "onboarding_approved",
    subject: "Your SML vendor registration is approved",
    bodyHtml: plain(
      "Registration approved",
      "",
      "Dear {{vendorName}},",
      "",
      "Your vendor registration has been approved. Please set a password to activate your",
      "portal account. The link below can be used once and expires in",
      "{{activationTtlHours}} hours.",
      ...link("Activate your account", "{{activationUrl}}"),
    ),
  },
  {
    key: "vendor_approved",
    subject: "Your SML vendor registration is approved",
    bodyHtml: plain(
      "Registration approved",
      "",
      "Dear {{vendorName}},",
      "",
      "Your vendor registration has been approved, and the full portal is now open to you.",
      "Sign in with your vendor code {{vendorCode}} and your password.",
      ...link("Sign in", "{{loginUrl}}"),
    ),
  },
  {
    key: "onboarding_rejected",
    subject: "SML vendor registration — not approved",
    bodyHtml: plain(
      "Registration not approved",
      "",
      "Dear {{vendorName}},",
      "",
      "We are unable to approve your registration. The reason is below.",
      "",
      "{{adminRemarks}}",
      "",
      "This registration is now closed. If you would like to be considered again,",
      "please contact the SML user who invited you.",
    ),
  },
  {
    key: "onboarding_correction_requested",
    subject: "SML vendor registration — corrections needed",
    bodyHtml: plain(
      "Corrections needed",
      "",
      "Dear {{vendorName}},",
      "",
      "Thank you for your registration. Before we can approve it, please correct the",
      "following:",
      "",
      "{{correctionFields}}",
      "",
      "{{adminRemarks}}",
      "",
      "Sign in with your vendor code {{vendorCode}} and your password to open your",
      "registration form, make the changes and submit it again.",
      ...link("Sign in", "{{loginUrl}}"),
    ),
  },
  {
    key: "thread_counter_accepted",
    subject: "[{{rfqNumber}}] {{vendorName}} accepted your counter",
    bodyHtml: plain(
      "Counter accepted",
      "",
      "Hello {{requesterName}},",
      "",
      "{{vendorName}} has accepted SML's counter on {{rfqNumber}} ({{craneLabel}}).",
      "",
      "Accepted total: {{totalText}}",
      "{{reasonText}}",
      "",
      "It is ready for your award decision.",
      ...link("Open the crane quote", "{{threadUrl}}"),
    ),
  },
  {
    key: "onboarding_withdrawn",
    subject: "Vendor registration withdrawn for changes — {{vendorName}}",
    bodyHtml: plain(
      "Registration withdrawn",
      "",
      "{{vendorName}} ({{vendorCode}}) has taken back their submitted registration to make changes.",
      "",
      "It has left the review queue. You will get the usual email when they submit it again.",
      ...link("View vendor", "{{reviewUrl}}"),
    ),
  },
  {
    key: "onboarding_correction_submitted",
    subject: "Corrections submitted — {{vendorName}}",
    bodyHtml: plain(
      "Corrections submitted",
      "",
      "Hello {{requesterName}},",
      "",
      "{{vendorName}} has made the changes you asked for and submitted the registration again.",
      "",
      "What you asked them to correct:",
      "{{correctionFields}}",
      "",
      "Your notes:",
      "{{adminRemarks}}",
      ...link("Review registration", "{{reviewUrl}}"),
    ),
  },
  {
    key: "password_reset",
    subject: "Your SML Crane Portal password reset code",
    bodyHtml: plain(
      "Reset your password",
      "",
      "Hello,",
      "",
      "Enter this code on the reset page, then choose a new password.",
      "",
      "{{otpCode}}",
      "",
      "This code expires in {{otpTtlMinutes}} minutes and can be used once.",
      "",
      "If you did not ask to reset your password, you can ignore this email. Your password is unchanged.",
    ),
  },
  {
    key: "login_otp",
    subject: "Your SML Crane Portal sign-in code",
    bodyHtml: plain(
      "Your sign-in code",
      "",
      "Hello{{fullName}},",
      "",
      "{{otpCode}}",
      "",
      "This code expires in {{otpTtlMinutes}} minutes and can be used once.",
      "",
      "If you did not try to sign in, tell your administrator.",
    ),
  },
  {
    key: "fleet_update_reminder",
    subject: "Please confirm your crane details are up to date",
    bodyHtml: plain(
      "Confirm your fleet data",
      "",
      "Dear {{vendorName}},",
      "",
      "We have not received a status or location update for the crane below since",
      "{{lastUpdatedAt}}. SML ranks cranes by location and availability, so stale data",
      "affects which enquiries reach you.",
      "",
      "{{craneLabel}}",
      "Last confirmed: {{lastUpdatedAt}}",
      "",
      "If nothing has changed, use Confirm current status — it takes one tap.",
      ...link("Update crane", "{{craneUrl}}"),
    ),
  },
  {
    key: "fleet_updated_on_behalf",
    subject: "Your crane details were updated on your behalf",
    bodyHtml: plain(
      "Fleet updated on your behalf",
      "",
      "Dear {{vendorName}},",
      "",
      "An SML user updated your crane details for you. The change is recorded against",
      "your crane and is shown in the portal.",
      "",
      `{{craneLabel}}\nUpdated by {{actorName}}`,
      "",
      'If anything looks wrong, open the crane in the portal and edit it — that clears the "updated on your behalf" mark.',
      ...link("View crane", "{{craneUrl}}"),
    ),
  },
  {
    key: "rfq_invitation",
    subject: "[{{rfqNumber}}] Crane enquiry — please quote",
    bodyHtml: plain(
      "Crane enquiry",
      "",
      "Dear Sir,",
      "",
      "Greetings from Sanghvi Movers Ltd. We are interested in hiring a crane from your",
      "fleet. Please find the enquiry details below and share your best commercial quote",
      "through the portal, or by replying to this email.",
      "",
      "{{requirementLines}}",
      "",
      "Please submit your quotation through the portal along with the load chart for the",
      "crane, as we need to verify its suitability.",
      "",
      "In case of any queries, kindly connect with:",
      "{{contactLines}}",
      "",
      "If this crane is not available with you, you can still respond by declining and",
      "mention:",
      "",
      "1. Your available fleet details with make, model, capacity, YOM, type and current location.",
      "2. Contacts of other agencies or persons who have this equipment in their fleet.",
      ...link("View enquiry and quote", "{{rfqUrl}}"),
    ),
  },
  {
    key: "rfq_expired",
    subject: "[{{rfqNumber}}] RFQ expired — start date has passed",
    bodyHtml: plain(
      "RFQ expired",
      "",
      "Dear {{vendorName}},",
      "",
      "This is to inform you that {{rfqNumber}} has expired. The tentative start date",
      "for the crane requirement has passed, so the RFQ is no longer open and quotes",
      "can no longer be submitted for it.",
      "",
      "If SML still needs this crane, a new RFQ will be raised with revised dates.",
      "No action is needed from you.",
      ...link("View RFQ", "{{rfqUrl}}"),
    ),
  },
  {
    key: "rfq_quote_reminder",
    subject: "[{{rfqNumber}}] Reminder — quote awaited",
    bodyHtml: plain(
      "Quote reminder",
      "",
      "Dear {{vendorName}},",
      "",
      "This is a reminder that SML is still waiting for your quote on {{rfqNumber}}",
      "for the following crane(s):",
      "",
      "{{craneList}}",
      "",
      `Site: {{siteLocation}}, {{siteState}}
Crane requirement: {{craneType}}, {{capacityT}}, quantity {{quantity}}
Tentative deployment: {{requiredStartDate}}
Hiring duration: {{durationText}}`,
      "",
      "Please submit your quotation through the portal, or decline if the crane is not",
      "available.",
      "",
      "In case of any queries, kindly connect with:",
      "{{contactLines}}",
      ...link("View enquiry and quote", "{{rfqUrl}}"),
    ),
  },
  {
    key: "quotation_receipt",
    subject: "[{{rfqNumber}}] Quotation received — {{action}}",
    bodyHtml: plain(
      "Quotation {{action}}",
      "",
      "Dear {{vendorName}},",
      "",
      "Your quotation for {{rfqNumber}} has been {{action}} and received by SML. This is",
      "your receipt.",
      "",
      `Crane: {{craneLabel}}
Version: {{version}}
Rate: {{rentalRate}} per {{rateBasis}}
Mobilisation: {{mobilisationCharges}}
Demobilisation: {{demobilisationCharges}}
Tax basis: {{taxBasis}}
Total quoted value: {{totalQuotedValue}}`,
      "",
      "{{calculationNote}}",
      "",
      "You can send a revised offer or withdraw while the crane quote is open. All versions are kept.",
      ...link("View crane quote", "{{threadUrl}}"),
    ),
  },
  {
    key: "quotation_received",
    subject: "[{{rfqNumber}}] Quotation received from {{vendorName}}",
    bodyHtml: plain(
      "Quotation received",
      "",
      "{{vendorName}} has submitted a quotation for {{rfqNumber}}.",
      "",
      `Crane: {{craneLabel}}
Total quoted value: {{totalQuotedValue}}
Distance to site: {{distanceText}}
Version: {{version}}`,
      "",
      "{{warningsBlock}}",
      ...link("View RFQ", "{{rfqUrl}}"),
    ),
  },
  {
    key: "reservation_released",
    subject: "Your crane {{craneLabel}} has been released",
    bodyHtml: plain(
      "Reservation released",
      "",
      "Dear {{vendorName}},",
      "",
      "The reservation on the crane below has been released, so it is available again.",
      "",
      `Crane: {{craneLabel}}
Period: {{periodText}}
Released by: {{releasedBy}}`,
      "",
      "{{reasonBlock}}",
      "",
      "You can update this crane's status in the portal from your fleet list.",
    ),
  },
  {
    key: "internal_user_created",
    subject: "Your SML Crane Portal account",
    bodyHtml: plain(
      "Your portal account is ready",
      "",
      "Hello{{fullName}},",
      "",
      "An SML Crane Portal account has been created for you with the role {{roleLabel}}.",
      "",
      "Sign in with this email address and the one-time code we send you — there is no",
      "password to remember.",
      ...link("Sign in", "{{loginUrl}}"),
    ),
  },
  {
    key: "internal_alert_digest",
    subject: "SML Crane Portal — {{alertCount}} item{{alertCount}} need attention",
    bodyHtml: plain(
      "Alerts needing attention",
      "",
      "Hello,",
      "",
      "{{alertCount}} item{{alertCount}} on the portal need attention today.",
      "",
      "{{alertItems}}",
      ...link("Open the portal", "{{portalUrl}}"),
    ),
  },
];

// Quote-thread messages. There are no rounds and no reply-by times: the thread
// status says whose turn it is, and the link opens the live offer history.
const THREAD_EMAIL_TEMPLATES: EmailTemplateSeed[] = [
  {
    key: "thread_counter_to_vendor",
    subject: "[{{rfqNumber}}] SML sent a revised offer for {{craneLabel}}",
    bodyHtml: plain(
      "Revised offer received",
      "",
      "Dear {{vendorName}},",
      "",
      "SML has sent a revised offer for {{rfqNumber}} ({{craneLabel}}).",
      "",
      `Total quoted value: {{totalQuotedValue}}`,
      "",
      "{{messageBlock}}",
      "",
      "Sign in to accept, counter or decline this offer. Every version stays on this crane quote.",
      ...link("Open crane quote", "{{threadUrl}}"),
    ),
  },
  {
    key: "thread_rejected",
    subject: "[{{rfqNumber}}] Update on your offer for {{craneLabel}}",
    bodyHtml: plain(
      "Offer not taken forward",
      "",
      "Dear {{vendorName}},",
      "",
      "Thank you for quoting for {{rfqNumber}}. The offer for {{craneLabel}} has not been",
      "taken forward on this occasion.",
      "",
      "{{reasonBlock}}",
      "",
      "We value your continued association and will include your fleet in future enquiries.",
      ...link("View crane quote", "{{threadUrl}}"),
    ),
  },
  {
    key: "thread_vendor_closed",
    subject: "[{{rfqNumber}}] {{vendorName}} {{actionWord}} the quote for {{craneLabel}}",
    bodyHtml: plain(
      "Crane quote closed by the vendor",
      "",
      "Dear SML,",
      "",
      "{{vendorName}} has {{actionWord}} the crane quote for {{craneLabel}} on {{rfqNumber}}.",
      "The crane is no longer awaiting a quote from them.",
      "",
      "{{reasonBlock}}",
      ...link("View crane quote", "{{threadUrl}}"),
    ),
  },
  {
    key: "thread_awarded",
    subject: "[{{rfqNumber}}] Your offer has been awarded",
    bodyHtml: plain(
      "Offer awarded",
      "",
      "Dear {{vendorName}},",
      "",
      "Your offer for {{rfqNumber}} has been selected. The crane below is now booked.",
      "",
      `Crane: {{craneLabel}}
Booked for: {{periodText}}
Total quoted value: {{totalQuotedValue}}`,
      "",
      "{{reasonBlock}}",
      "",
      "Our team will contact you regarding mobilisation. Commercial terms remain as quoted.",
      ...link("View crane quote", "{{threadUrl}}"),
    ),
  },
  {
    key: "thread_closed",
    subject: "[{{rfqNumber}}] Crane quote closed for {{craneLabel}}",
    bodyHtml: plain(
      "Crane quote closed",
      "",
      "Dear {{vendorName}},",
      "",
      "The crane quote for {{rfqNumber}} ({{craneLabel}}) is now closed.",
      "",
      "{{reasonBlock}}",
      "",
      "The full offer history remains available in the portal.",
      ...link("View crane quote", "{{threadUrl}}"),
    ),
  },
];

DEFAULT_EMAIL_TEMPLATES.push(...THREAD_EMAIL_TEMPLATES);

export const EMAIL_TEMPLATE_KEYS = DEFAULT_EMAIL_TEMPLATES.map((t) => t.key);

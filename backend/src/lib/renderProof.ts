/**
 * Render all 19 email templates with sample data and check for leftover
 * {{ }} placeholders. Run with: npx ts-node src/lib/renderProof.ts
 */
import { DEFAULT_EMAIL_TEMPLATES } from "../services/emailTemplates";
import { render, Raw, type TemplateVars } from "../services/email.service";

const sampleVars: TemplateVars = {
  vendorName: "Shree Ganesh Cranes",
  vendorCode: "SGC-000001",
  vendorEmail: "ops@sgcranes.com",
  primaryContact: "Ramesh Patel",
  secondaryContact: "Suresh Patel",
  registeredAddress: "Plot 42, GIDC Estate, Pune, Maharashtra 411019",
  reviewUrl: "https://portal.example.com/app/vendors/abc123/review",
  loginUrl: "https://portal.example.com/auth/login",
  activationUrl: "https://portal.example.com/auth/activate#token=abc123",
  linkExpiresOn: "01 Jan 2027, 10:00 am",
  temporaryPassword: "Temp@12345",
  adminRemarks: "Please update the GST certificate copy.",
  correctionFields: "• GST registration certificate\n• PAN card copy",
  requesterName: "Portal Administrator",
  rfqNumber: "RFQ-2026-0001",
  craneLabel: "Crawler crane · 250 T — DEMAG CC 2500",
  totalText: "₹12,50,000.00",
  reasonText: "Vendor accepted the counteroffer.",
  otpCode: "123456",
  otpTtlMinutes: "10",
  fullName: " Setu",
  daysSinceLastUpdate: "45",
  lastUpdatedAt: "13 Sep 2026, 4:30 pm",
  craneUrl: "https://portal.example.com/app/fleet/xyz789/edit",
  actorName: "Portal Administrator",
  requirementLines: "Crane Type: Crawler crane\nCapacity: 250 T\nSite: Pune, Maharashtra\nStart: 01 Jan 2027",
  rfqUrl: "https://portal.example.com/app/rfqs/rfq123",
  threadUrl: "https://portal.example.com/app/rfqs/rfq123/threads/thread123",
  craneList: "1. DEMAG CC 2500 (250 T)\n2. Liebherr LR 1300 (300 T)",
  siteLocation: "Pune",
  siteState: "Maharashtra",
  craneType: "Crawler crane",
  capacityT: "250",
  quantity: "1",
  requiredStartDate: "01 Jan 2027",
  durationText: "3 months",
  contactLines: "Name: Rajesh\nPhone: +91 98765 43210",
  totalQuotedValue: "12,50,000.00",
  distanceText: "120 km",
  version: "2",
  warningsBlock: new Raw("Warning: Crane capacity is below the required tonnage."),
  roleLabel: "Sales User",
  messageBlock: new Raw("Remarks: Please revise the rate."),
  reasonBlock: new Raw("Remarks: Another vendor was awarded."),
  periodText: "01 Jan 2027 – 31 Mar 2027",
};

let failures = 0;
for (const template of DEFAULT_EMAIL_TEMPLATES) {
  const renderedSubject = render(template.subject, sampleVars);
  const renderedBody = render(template.bodyHtml, sampleVars);
  const leftoverSubject = /\{\{[^}]+\}\}/.exec(renderedSubject);
  const leftoverBody = /\{\{[^}]+\}\}/.exec(renderedBody);
  const hasMarkdown = /\*\*/.test(renderedBody);

  const issues: string[] = [];
  if (leftoverSubject) issues.push(`subject: leftover ${leftoverSubject[0]}`);
  if (leftoverBody) issues.push(`body: leftover ${leftoverBody[0]}`);
  if (hasMarkdown) issues.push("body: contains ** markdown");

  if (issues.length > 0) {
    failures += 1;
    console.log(`\n❌ ${template.key}`);
    for (const issue of issues) console.log(`   ${issue}`);
  } else {
    console.log(`✅ ${template.key}`);
  }
}

console.log(`\n${DEFAULT_EMAIL_TEMPLATES.length} templates rendered, ${failures} with issues.`);
if (failures > 0) process.exit(1);

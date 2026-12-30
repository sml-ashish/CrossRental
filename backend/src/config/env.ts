import "dotenv/config";

/**
 * Single place where environment variables are read. Everything is read once
 * at boot and frozen, so a missing or malformed value fails immediately with
 * a clear message instead of surfacing as a confusing runtime error later.
 *
 * Secrets (SMTP password, encryption key, JWT secret) live here and nowhere
 * else — they are never written to a log or an audit row.
 */

function required(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function str(name: string, fallback: string): string {
  const value = process.env[name];
  return value && value.trim() !== "" ? value : fallback;
}

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Environment variable ${name} must be a number, got "${raw}"`);
  }
  return parsed;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (!raw || raw.trim() === "") return fallback;
  return ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase());
}

function list(name: string, fallback: string[]): string[] {
  const raw = process.env[name];
  if (!raw || raw.trim() === "") return fallback;
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export type GeoProvider = "stub" | "disabled" | "google";
export type StorageDriver = "local" | "s3";
export type SsoProviderName = "disabled" | "entra";
export type WhatsAppProviderName = "disabled" | "meta";
export type WhatsAppInputMode = "auto" | "flow" | "chat";

// The mapping provider decision is no longer open: Google Maps is wired up for
// geocoding and road distance. "stub" stays the development/test default and
// "disabled" the production default, so a deployment that has not been given a
// key fails closed (unverified locations, no distances) rather than inventing
// coordinates.
const geoProviderDefault =
  str("NODE_ENV", "development") === "production" ? "disabled" : "stub";
const geoProviderRaw = str("GEO_PROVIDER", geoProviderDefault);
if (geoProviderRaw !== "stub" && geoProviderRaw !== "disabled" && geoProviderRaw !== "google") {
  throw new Error(
    `GEO_PROVIDER must be "google", "stub" or "disabled", got "${geoProviderRaw}"`,
  );
}

const googleMapsServerApiKey = process.env["GOOGLE_MAPS_SERVER_API_KEY"]?.trim() || null;
if (geoProviderRaw === "google" && !googleMapsServerApiKey) {
  throw new Error(
    'GEO_PROVIDER is "google" but GOOGLE_MAPS_SERVER_API_KEY is empty. Set the server key or change GEO_PROVIDER.',
  );
}

const ssoProviderRaw = str("SSO_PROVIDER", "disabled");
if (ssoProviderRaw !== "disabled" && ssoProviderRaw !== "entra") {
  throw new Error(`SSO_PROVIDER must be "disabled" or "entra", got "${ssoProviderRaw}"`);
}

const whatsappProviderRaw = str("WHATSAPP_PROVIDER", "disabled");
if (whatsappProviderRaw !== "disabled" && whatsappProviderRaw !== "meta") {
  throw new Error(
    `WHATSAPP_PROVIDER must be "disabled" or "meta", got "${whatsappProviderRaw}"`,
  );
}

const whatsappInputModeRaw = str("WHATSAPP_INPUT_MODE", "auto");
if (
  whatsappInputModeRaw !== "auto" &&
  whatsappInputModeRaw !== "flow" &&
  whatsappInputModeRaw !== "chat"
) {
  throw new Error(
    `WHATSAPP_INPUT_MODE must be "auto", "flow" or "chat", got "${whatsappInputModeRaw}"`,
  );
}

const storageDriverRaw = str("STORAGE_DRIVER", "local");
if (storageDriverRaw !== "local" && storageDriverRaw !== "s3") {
  throw new Error(`STORAGE_DRIVER must be "local" or "s3", got "${storageDriverRaw}"`);
}

export const env = Object.freeze({
  nodeEnv: str("NODE_ENV", "development"),
  isProduction: str("NODE_ENV", "development") === "production",
  port: num("PORT", 4000),
  appUrl: str("APP_URL", "http://localhost:5173").replace(/\/+$/, ""),

  databaseUrl: required("DATABASE_URL"),
  testDatabaseUrl: process.env["TEST_DATABASE_URL"] ?? null,
  // Email of the dedicated developer account (API/integration configuration).
  // Seeded as an internal OTP-only admin user when set; empty disables it.
  developerEmail: str("DEVELOPER_EMAIL", "").trim().toLowerCase(),

  auth: Object.freeze({
    jwtSecret: required("JWT_SECRET"),
    jwtExpiresIn: str("JWT_EXPIRES_IN", "12h"),
    activationTokenTtlHours: num("ACTIVATION_TOKEN_TTL_HOURS", 24),
    loginOtpTtlMinutes: num("LOGIN_OTP_TTL_MINUTES", 10),
    loginOtpMaxAttempts: num("LOGIN_OTP_MAX_ATTEMPTS", 5),
    // UAT only: return the code in the request response so testers do not need
    // inbox access. Never enable this in production.
    exposeOtp: bool("EXPOSE_OTP", false),
    // Testing only: return an invitation's temporary password and activation
    // link in the response even when the email went out, so a tester can read
    // them off the screen. The password is not stored in clear, so this is the
    // only moment it can be read. Never enable this in production.
    exposeInviteCredentials: bool("EXPOSE_INVITE_CREDENTIALS", false),
  }),

  rateLimits: Object.freeze({
    loginPer15Min: num("RATE_LIMIT_LOGIN_PER_15MIN", 10),
    resetPer15Min: num("RATE_LIMIT_RESET_PER_15MIN", 5),
    otpRequestPer15Min: num("RATE_LIMIT_OTP_REQUEST_PER_15MIN", 5),
    otpVerifyPer15Min: num("RATE_LIMIT_OTP_VERIFY_PER_15MIN", 10),
    apiPerMin: num("RATE_LIMIT_API_PER_MIN", 600),
  }),

  mail: Object.freeze({
    host: required("SMTP_HOST"),
    port: num("SMTP_PORT", 587),
    secure: bool("SMTP_SECURE", false),
    user: required("SMTP_USER"),
    pass: required("SMTP_PASS"),
    from: str("MAIL_FROM", "SML Crane Portal <no-reply@sanghvimovers.com>"),
    // Vendor-facing RFQ mail sets Reply-To to the mailbox the IMAP poller reads,
    // so a vendor's emailed quote lands where it is captured.
    replyTo:
      process.env["MAIL_REPLY_TO"] || process.env["IMAP_USER"] || process.env["SMTP_USER"] || null,
    // Off until the mailbox is confirmed to accept "name+tag@" (Exchange Online
    // plus addressing). When on, each vendor's RFQ mail gets its own reply address.
    replyPlusAddressing: bool("MAIL_REPLY_PLUS_ADDRESSING", false),
    internalNotifyEmail: str("INTERNAL_NOTIFY_EMAIL", required("SMTP_USER")),
  }),

  fieldEncryptionKey: required("FIELD_ENCRYPTION_KEY"),

  // P5 SSO. Open item 8's working assumption is Microsoft Entra ID with OTP
  // kept as the fallback. The provider is disabled unless all four Entra
  // values are present, so a misconfigured deploy fails closed.
  sso: Object.freeze({
    provider: ssoProviderRaw as SsoProviderName,
    tenantId: process.env["SSO_TENANT_ID"] ?? null,
    clientId: process.env["SSO_CLIENT_ID"] ?? null,
    clientSecret: process.env["SSO_CLIENT_SECRET"] ?? null,
    redirectUri: process.env["SSO_REDIRECT_URI"] ?? null,
    allowedDomains: list("SSO_ALLOWED_DOMAINS", ["sanghvimovers.com"]),
  }),

  // P6: WhatsApp Cloud API. The provider is inert until the phone number id,
  // access token and approved template are all present, so a half-configured
  // deployment cannot silently send through the wrong sender.
  whatsapp: Object.freeze({
    provider: whatsappProviderRaw as WhatsAppProviderName,
    apiVersion: str("WHATSAPP_API_VERSION", "v22.0"),
    phoneNumberId: process.env["WHATSAPP_PHONE_NUMBER_ID"] ?? null,
    accessToken: process.env["WHATSAPP_ACCESS_TOKEN"] ?? null,
    verifyToken: process.env["WHATSAPP_VERIFY_TOKEN"] ?? null,
    appSecret: process.env["WHATSAPP_APP_SECRET"] ?? null,
    templateName: process.env["WHATSAPP_TEMPLATE_NAME"] ?? null,
    templateLanguage: str("WHATSAPP_TEMPLATE_LANGUAGE", "en"),
    // Proactive vendor notifications (counter, award, rejection, reminder).
    // Each is sent as a template only outside the contact's 24h window; inside
    // the window a free-form button message is used instead. Exact approved
    // bodies live in WHATSAPP_NOTIFICATION_TEMPLATES.txt at the repo root.
    templateCounter: str("WHATSAPP_TEMPLATE_COUNTER", "counter_notification"),
    templateAward: str("WHATSAPP_TEMPLATE_AWARD", "award_notification"),
    templateRejected: str("WHATSAPP_TEMPLATE_REJECTED", "rejection_notification"),
    templateReminder: str("WHATSAPP_TEMPLATE_REMINDER", "quote_reminder_notification"),
    // Flow IDs are stubs until shared. Publish flows in Meta and fill these.
    addCraneFlowId: process.env["WHATSAPP_ADD_CRANE_FLOW_ID"] ?? null,
    quoteFlowId: process.env["WHATSAPP_QUOTE_FLOW_ID"] ?? null,
    flowPrivateKey: process.env["WHATSAPP_FLOW_PRIVATE_KEY"] ?? null,
    // Meta template button parameter names for RFQ Flow dispatch (stubs).
    quoteFlowButtonFlowTokenParam: process.env["WHATSAPP_QUOTE_FLOW_TOKEN_PARAM"] ?? "flow_token",
    quoteFlowButtonCraneListParam: process.env["WHATSAPP_QUOTE_FLOW_CRANES_PARAM"] ?? "crane_list",
    // "draft" sends interactive Flow messages in draft mode (for testing before
    // Meta business verification). "published" (default) for live Flows.
    flowMessageMode: (str("WHATSAPP_FLOW_MESSAGE_MODE", "published") === "draft" ? "draft" : "published") as "draft" | "published",
    // "auto" tries the Flow first and uses chat only if Meta refuses to send it.
    // "flow" / "chat" force a single mode for the whole task (no cross-mode steps).
    inputMode: whatsappInputModeRaw as WhatsAppInputMode,
  }),

  // Outbound-only Meta WhatsApp Cloud API client (lib/metaWhatsApp.ts). The
  // META_* names are its own; the P6 WHATSAPP_* token and phone number id are
  // used as a fallback so one set of credentials serves both.
  metaWhatsApp: Object.freeze({
    token: process.env["META_WHATSAPP_TOKEN"] || process.env["WHATSAPP_ACCESS_TOKEN"] || null,
    phoneNumberId:
      process.env["META_PHONE_NUMBER_ID"] || process.env["WHATSAPP_PHONE_NUMBER_ID"] || null,
    apiVersion: process.env["META_API_VERSION"] || process.env["WHATSAPP_API_VERSION"] || "v21.0",
    defaultCountryCode: str("META_DEFAULT_COUNTRY_CODE", "91"),
    sendRatePerSecond: num("META_SEND_RATE_PER_SECOND", 20),
  }),

  // P6: inbound email replies are polled from the shared mailbox. Polling is
  // off unless a host and credentials are present, so tests and local builds
  // never try to reach a real mailbox.
  imap: Object.freeze({
    enabled: bool("IMAP_POLL_ENABLED", false),
    host: process.env["IMAP_HOST"] ?? null,
    port: num("IMAP_PORT", 993),
    secure: bool("IMAP_SECURE", true),
    // OAuth2 is preferred; the password remains a fallback for tenants where
    // basic IMAP login is still allowed.
    user: process.env["IMAP_USER"] || process.env["SMTP_USER"] || null,
    pass: process.env["IMAP_PASS"] || process.env["SMTP_PASS"] || null,
    mailbox: str("IMAP_MAILBOX", "INBOX"),
    clientId: process.env["IMAP_CLIENT_ID"] ?? null,
    tenantId: process.env["IMAP_TENANT_ID"] ?? null,
    refreshToken: process.env["IMAP_REFRESH_TOKEN"] ?? null,
    accessToken: process.env["IMAP_ACCESS_TOKEN"] ?? null,
    tokenFile: process.env["IMAP_TOKEN_FILE"] ?? null,
  }),

  onboarding: Object.freeze({
    // How long the activation link in an invitation stays usable.
    invitationTtlDays: num("ONBOARDING_INVITATION_TTL_DAYS", 7),
  }),

  storage: Object.freeze({
    driver: storageDriverRaw as StorageDriver,
    localDir: str("STORAGE_LOCAL_DIR", "./uploads"),
    uploadMaxBytes: num("UPLOAD_MAX_MB", 10) * 1024 * 1024,
    s3Bucket: process.env["AWS_S3_BUCKET"] ?? null,
    s3Region: process.env["AWS_REGION"] ?? null,
    s3AccessKeyId: process.env["AWS_ACCESS_KEY_ID"] ?? null,
    s3SecretAccessKey: process.env["AWS_SECRET_ACCESS_KEY"] ?? null,
  }),

  // Google Maps: the Geocoding API resolves addresses and the Routes API
  // (computeRoutes) measures road distance. Only the server key lives here; the
  // browser gets its own referrer-restricted key through Vite.
  geo: Object.freeze({
    provider: geoProviderRaw as GeoProvider,
    distanceCacheDays: num("DISTANCE_CACHE_DAYS", 30),
    googleServerApiKey: googleMapsServerApiKey,
    googleRegion: str("GOOGLE_MAPS_REGION", "IN"),
    googleLanguage: str("GOOGLE_MAPS_LANGUAGE", "en"),
    googleTimeoutMs: num("GOOGLE_MAPS_TIMEOUT_MS", 8_000),
  }),

  // Draw the real mobilisation path (road route, alternatives, drive time)
  // instead of a labelled straight line. On by default: without it the Find
  // cranes map can only ever show an approximation. Set ROUTE_POLYLINE=false to
  // switch it off, because the polyline field is a billed Routes SKU.
  route: Object.freeze({
    polyline: bool("ROUTE_POLYLINE", true),
  }),

  // Outbound integration to Salesforce (CRM). When a crane is created or
  // updated, an event is pushed to Salesforce using OAuth 2.0 client
  // credentials. The integration stays disabled unless SALESFORCE_ENABLED is
  // true and the client id, secret and events URL are all present.
  salesforce: Object.freeze({
    enabled: bool("SALESFORCE_ENABLED", false),
    clientId: str("SALESFORCE_CLIENT_ID", ""),
    clientSecret: str("SALESFORCE_CLIENT_SECRET", ""),
    loginUrl: str("SALESFORCE_LOGIN_URL", "https://login.salesforce.com").replace(/\/+$/, ""),
    instanceUrl: str("SALESFORCE_INSTANCE_URL", "").replace(/\/+$/, ""),
    // The Salesforce URL that receives crane events (a custom Apex REST
    // endpoint, a Platform Event, or a REST API resource). The event payload
    // is POSTed here with the OAuth access token.
    eventsUrl: str("SALESFORCE_EVENTS_URL", "").replace(/\/+$/, ""),
  }),

  // Seeded into app_settings on first run; the DB copy is what the app reads
  // afterwards so the thresholds can be changed without a redeploy.
  defaultSettings: Object.freeze({
    STALE_DUE_DAYS: num("STALE_DUE_DAYS", 30),
    STALE_FLAG_DAYS: num("STALE_FLAG_DAYS", 60),
    STALE_REMINDER_REPEAT_DAYS: num("STALE_REMINDER_REPEAT_DAYS", 7),
    RFQ_REMINDER_LEAD_HOURS: num("RFQ_REMINDER_LEAD_HOURS", 24),
    // Brief C2: a response window shorter than this is never auto-reminded —
    // there is no room to chase, only a deadline to meet.
    RFQ_REMINDER_MIN_WINDOW_HOURS: num("RFQ_REMINDER_MIN_WINDOW_HOURS", 4),
    // Brief 6: how a quoted month converts into days for the total. The
    // calendar default keeps M5's arithmetic; working days uses each RFQ's
    // captured working_days_per_month.
    RATE_DAY_BASIS: str("RATE_DAY_BASIS", "CALENDAR_DAYS"),
    // Offer screen guard rails: the rental rate must land inside these bounds
    // for its basis, on the client and again on the server. Seeded once; the
    // database copy is authoritative afterwards (admin → Settings).
    RATE_MIN_PER_DAY: num("RATE_MIN_PER_DAY", 1000),
    RATE_MAX_PER_DAY: num("RATE_MAX_PER_DAY", 500000),
    RATE_MIN_PER_MONTH: num("RATE_MIN_PER_MONTH", 25000),
    RATE_MAX_PER_MONTH: num("RATE_MAX_PER_MONTH", 10000000),
    // P3: the comparison screen's default sort. Open item 5's working
    // assumption — total estimated cost ascending.
    QUOTE_RANK_RULE: str("QUOTE_RANK_RULE", "TOTAL_ESTIMATED_COST"),
    // P5 alert settings and the report retention window. These are
    // seeded once; the database copy is authoritative afterwards.
    ALERT_BOOKING_LEAD_DAYS: num("ALERT_BOOKING_LEAD_DAYS", 7),
    ALERT_EMAILS_ENABLED: bool("ALERT_EMAILS_ENABLED", true),
    REPORT_RETENTION_MONTHS: num("REPORT_RETENTION_MONTHS", 84),
  }),

  // India bounding box, brief 5.2. Used by the geocode/pin-drop validators and
  // mirrored as a CHECK constraint on the cranes and rfqs tables.
  indiaBounds: Object.freeze({ minLat: 6, maxLat: 38, minLng: 68, maxLng: 98 }),

  corsOrigins: list("CORS_ORIGINS", ["http://localhost:5173"]),
});
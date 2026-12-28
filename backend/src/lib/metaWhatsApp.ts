import { env } from "../config/env";
import { AppError } from "../middleware/errorHandler";

/**
 * Outbound-only client for Meta's WhatsApp Cloud API.
 *
 * Sends templates, text, media and interactive messages, uploads media, reads
 * the sender number's details and lists approved templates. It decides nothing:
 * callers pass the recipient and the content. There is no webhook, inbound
 * parsing or delivery tracking here — the older P6 adapter in
 * services/whatsapp.service.ts owns inbound and is untouched by this module.
 *
 * Built like lib/geo's Google provider: plain `fetch` (Node 20), config passed
 * to the constructor, and `fetchImpl` / `sleep` injectable so tests never reach
 * Meta. `metaWhatsApp()` returns the instance configured from the environment.
 *
 * Free-form messages (text, media, buttons, lists) only deliver within 24 hours
 * of the recipient's last message to us. Outside that window Meta answers with
 * code 131047 and an approved template has to be sent instead.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface MetaWhatsAppConfig {
  token: string | null;
  phoneNumberId: string | null;
  apiVersion?: string;
  defaultCountryCode?: string | null;
  sendRatePerSecond?: number;
  timeoutMs?: number;
  maxAttempts?: number;
  retryBaseMs?: number;
}

export interface MetaWhatsAppDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  logger?: Pick<Console, "info" | "warn">;
}

/** A link Meta can fetch, or the id of media already uploaded with `uploadMedia`. */
export type MediaSource = { link: string; mediaId?: never } | { mediaId: string; link?: never };

export type TemplateHeaderParam =
  | { type: "text"; text: string }
  | ({ type: "image" } & MediaSource)
  | ({ type: "document"; filename?: string } & MediaSource);

/** Positional values fill {{1}}, {{2}}…; a record fills named variables. */
export type TemplateBodyParams = string[] | Record<string, string>;

export type TemplateButtonParam =
  | { subType: "url"; index: number; text: string }
  | { subType: "quick_reply"; index: number; payload: string };

export interface TemplateParams {
  bodyParams?: TemplateBodyParams;
  headerParams?: TemplateHeaderParam[];
  buttonParams?: TemplateButtonParam[];
}

export interface SendTemplateInput extends TemplateParams {
  to: string;
  templateName: string;
  languageCode?: string;
}

export interface SendTextInput {
  to: string;
  body: string;
  previewUrl?: boolean;
}

export type SendDocumentInput = { to: string; filename?: string; caption?: string } & MediaSource;
export type SendImageInput = { to: string; caption?: string } & MediaSource;

export interface ReplyButton {
  id: string;
  title: string;
}

export interface SendButtonsInput {
  to: string;
  bodyText: string;
  buttons: ReplyButton[];
}

export interface ListRow {
  id: string;
  title: string;
  description?: string;
}

export interface ListSection {
  title: string;
  rows: ListRow[];
}

export interface SendListInput {
  to: string;
  bodyText: string;
  buttonText: string;
  sections: ListSection[];
}

export interface SendFlowInput {
  to: string;
  bodyText: string;
  ctaText: string;
  flowId: string;
  /** "draft" for unpublished/testing Flows, "published" for live. */
  mode?: "draft" | "published";
  flowToken?: string;
  /** Initial screen data/action payload for the Flow (flow_action_payload.data). */
  flowActionPayload?: Record<string, unknown>;
  headerText?: string;
  footerText?: string;
}

export interface SendBulkTemplateInput {
  recipients: string[];
  templateName: string;
  languageCode?: string;
  /** Per-recipient values, keyed by the recipient exactly as passed in `recipients`. */
  paramsPerRecipient?: Record<string, TemplateParams>;
}

export type BulkSendResult =
  | { to: string; messageId: string; error?: never }
  | { to: string; error: MetaWhatsAppError | WhatsAppValidationError; messageId?: never };

export interface WhatsAppNumberInfo {
  id: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  qualityRating: string | null;
}

export interface WhatsAppTemplateSummary {
  id: string;
  name: string;
  language: string;
  status: string;
  category: string;
  bodyText: string | null;
  variableCount: number;
  /** "1", "2"… for positional templates; the names for named ones. */
  variableNames: string[];
}

/** The JSON body POSTed to /{phone-number-id}/messages. Exported for tests. */
export interface MessagePayload {
  messaging_product: "whatsapp";
  recipient_type: "individual";
  to: string;
  type: "template" | "text" | "document" | "image" | "interactive";
  [key: string]: unknown;
}

interface MetaErrorBody {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
    fbtrace_id?: string;
  };
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type MetaWhatsAppErrorKind =
  | "OUTSIDE_WINDOW"
  | "RECIPIENT_NOT_ON_WHATSAPP"
  | "TEMPLATE"
  | "RATE_LIMITED"
  | "AUTH"
  | "SERVER"
  | "NETWORK"
  | "OTHER";

/**
 * An error Meta returned (or a failure to reach it). Extends the app's
 * AppError so one that escapes to Express becomes a 502 with a WHATSAPP_* code;
 * `httpStatus` keeps Meta's own status.
 */
export class MetaWhatsAppError extends AppError {
  constructor(
    message: string,
    public readonly kind: MetaWhatsAppErrorKind,
    public readonly httpStatus: number | null,
    public readonly metaCode: number | null,
    public readonly subcode: number | null,
    public readonly fbtraceId: string | null,
  ) {
    super(message, 502, `WHATSAPP_${kind}`);
    this.name = "MetaWhatsAppError";
  }

  get retryable(): boolean {
    // Network failures and timeouts are not retried: a send may have reached
    // Meta before the connection dropped, and a retry would deliver it twice.
    return this.kind === "RATE_LIMITED" || this.kind === "SERVER";
  }
}

/** Code 131047: free-form message outside the 24-hour window. Send a template. */
export class WhatsAppOutsideWindowError extends MetaWhatsAppError {}
/** Code 131026: the number cannot receive WhatsApp messages. */
export class WhatsAppRecipientError extends MetaWhatsAppError {}
/** Codes 132000–132015: parameter mismatch, missing or paused template. */
export class WhatsAppTemplateError extends MetaWhatsAppError {}
/** Codes 4, 80007, 130429, 131048, 131056, or HTTP 429. */
export class WhatsAppRateLimitError extends MetaWhatsAppError {}
/** Code 190: the access token is invalid or expired. */
export class WhatsAppAuthError extends MetaWhatsAppError {}

/** Input refused before any request was made. */
export class WhatsAppValidationError extends AppError {
  constructor(message: string) {
    super(message, 400, "WHATSAPP_VALIDATION");
    this.name = "WhatsAppValidationError";
  }
}

/** Token or phone number id missing. */
export class WhatsAppConfigError extends AppError {
  constructor(message: string) {
    super(message, 503, "WHATSAPP_NOT_CONFIGURED");
    this.name = "WhatsAppConfigError";
  }
}

const RATE_LIMIT_CODES = new Set([4, 80007, 130429, 131048, 131056]);

/** Turns Meta's error body into the matching error class. */
export function toMetaWhatsAppError(httpStatus: number, body: unknown): MetaWhatsAppError {
  const error = (body as MetaErrorBody | null)?.error ?? {};
  const code = typeof error.code === "number" ? error.code : null;
  const subcode = typeof error.error_subcode === "number" ? error.error_subcode : null;
  const message = error.message ?? `WhatsApp request failed (${httpStatus})`;
  const trace = error.fbtrace_id ?? null;
  const args = [httpStatus, code, subcode, trace] as const;

  if (code === 131047) return new WhatsAppOutsideWindowError(message, "OUTSIDE_WINDOW", ...args);
  if (code === 131026) {
    return new WhatsAppRecipientError(message, "RECIPIENT_NOT_ON_WHATSAPP", ...args);
  }
  if (code !== null && code >= 132000 && code <= 132015) {
    return new WhatsAppTemplateError(message, "TEMPLATE", ...args);
  }
  if ((code !== null && RATE_LIMIT_CODES.has(code)) || httpStatus === 429) {
    return new WhatsAppRateLimitError(message, "RATE_LIMITED", ...args);
  }
  if (code === 190) return new WhatsAppAuthError(message, "AUTH", ...args);
  if (httpStatus >= 500) return new MetaWhatsAppError(message, "SERVER", ...args);
  return new MetaWhatsAppError(message, "OTHER", ...args);
}

// ---------------------------------------------------------------------------
// Phone numbers
// ---------------------------------------------------------------------------

/**
 * Digits-only E.164 (country code, no "+"), as Meta wants it.
 *
 * Strips spaces, "-", "(", ")", "." and a leading "+". A "00" international
 * prefix is dropped. A leading "0" (national trunk prefix) is replaced by the
 * default country code, and so is a bare national number of 10 digits or fewer
 * written without "+" or "00". Throws WhatsAppValidationError when the result
 * is not 8–15 digits.
 */
export function normalizePhone(raw: string, defaultCountryCode?: string | null): string {
  const cleaned = raw.trim().replace(/[\s\-().]/g, "");
  const international = cleaned.startsWith("+") || cleaned.startsWith("00");
  let digits = cleaned.startsWith("+") ? cleaned.slice(1) : cleaned;
  if (!/^\d+$/.test(digits)) {
    throw new WhatsAppValidationError(`"${raw}" is not a phone number`);
  }
  const country = defaultCountryCode?.replace(/\D/g, "") || null;
  if (digits.startsWith("00")) {
    digits = digits.slice(2);
  } else if (!international && digits.startsWith("0")) {
    if (!country) throw new WhatsAppValidationError(`"${raw}" needs a country code`);
    digits = country + digits.replace(/^0+/, "");
  } else if (!international && digits.length <= 10) {
    if (!country) throw new WhatsAppValidationError(`"${raw}" needs a country code`);
    digits = country + digits;
  }
  if (digits.length < 8 || digits.length > 15) {
    throw new WhatsAppValidationError(`"${raw}" is not a valid international number`);
  }
  return digits;
}

// ---------------------------------------------------------------------------
// Payload builders (pure, exported for tests)
// ---------------------------------------------------------------------------

const MAX_TEXT = 4096;
const MAX_BUTTONS = 3;
const MAX_BUTTON_TITLE = 20;
const MAX_LIST_ROWS = 10;

function requireText(value: string | undefined, what: string, max = MAX_TEXT): string {
  if (!value || value.trim() === "") throw new WhatsAppValidationError(`${what} is empty`);
  if (value.length > max) {
    throw new WhatsAppValidationError(`${what} is ${value.length} characters; the limit is ${max}`);
  }
  return value;
}

function mediaObject(source: Partial<{ link: string; mediaId: string }>): { link: string } | { id: string } {
  if (source.link) return { link: source.link };
  if (source.mediaId) return { id: source.mediaId };
  throw new WhatsAppValidationError("Give either a media link or a media id");
}

function envelope(to: string, type: MessagePayload["type"], content: Record<string, unknown>): MessagePayload {
  return { messaging_product: "whatsapp", recipient_type: "individual", to, type, ...content };
}

export function buildTemplatePayload(to: string, input: Omit<SendTemplateInput, "to">): MessagePayload {
  requireText(input.templateName, "Template name", 512);
  const components: Record<string, unknown>[] = [];

  if (input.headerParams?.length) {
    components.push({
      type: "header",
      parameters: input.headerParams.map((param) => {
        if (param.type === "text") return { type: "text", text: param.text };
        if (param.type === "image") return { type: "image", image: mediaObject(param) };
        return {
          type: "document",
          document: { ...mediaObject(param), ...(param.filename ? { filename: param.filename } : {}) },
        };
      }),
    });
  }

  const body = input.bodyParams;
  const bodyParameters = Array.isArray(body)
    ? body.map((text) => ({ type: "text", text }))
    : body
      ? Object.entries(body).map(([name, text]) => ({ type: "text", parameter_name: name, text }))
      : [];
  if (bodyParameters.length) components.push({ type: "body", parameters: bodyParameters });

  for (const button of input.buttonParams ?? []) {
    components.push({
      type: "button",
      sub_type: button.subType,
      index: String(button.index),
      parameters: [
        button.subType === "url"
          ? { type: "text", text: button.text }
          : { type: "payload", payload: button.payload },
      ],
    });
  }

  return envelope(to, "template", {
    template: {
      name: input.templateName,
      language: { code: input.languageCode ?? "en" },
      ...(components.length ? { components } : {}),
    },
  });
}

export function buildTextPayload(to: string, body: string, previewUrl = false): MessagePayload {
  return envelope(to, "text", { text: { body: requireText(body, "Message body"), preview_url: previewUrl } });
}

export function buildDocumentPayload(to: string, input: Omit<SendDocumentInput, "to">): MessagePayload {
  if (input.caption) requireText(input.caption, "Caption", 1024);
  return envelope(to, "document", {
    document: {
      ...mediaObject(input),
      ...(input.filename ? { filename: input.filename } : {}),
      ...(input.caption ? { caption: input.caption } : {}),
    },
  });
}

export function buildImagePayload(to: string, input: Omit<SendImageInput, "to">): MessagePayload {
  if (input.caption) requireText(input.caption, "Caption", 1024);
  return envelope(to, "image", {
    image: { ...mediaObject(input), ...(input.caption ? { caption: input.caption } : {}) },
  });
}

export function buildButtonsPayload(to: string, bodyText: string, buttons: ReplyButton[]): MessagePayload {
  requireText(bodyText, "Message body");
  if (buttons.length === 0) throw new WhatsAppValidationError("Give at least one button");
  if (buttons.length > MAX_BUTTONS) {
    throw new WhatsAppValidationError(`WhatsApp allows at most ${MAX_BUTTONS} reply buttons`);
  }
  for (const button of buttons) {
    requireText(button.id, "Button id", 256);
    requireText(button.title, `Button title "${button.title}"`, MAX_BUTTON_TITLE);
  }
  return envelope(to, "interactive", {
    interactive: {
      type: "button",
      body: { text: bodyText },
      action: {
        buttons: buttons.map((button) => ({ type: "reply", reply: { id: button.id, title: button.title } })),
      },
    },
  });
}

export function buildListPayload(to: string, input: Omit<SendListInput, "to">): MessagePayload {
  requireText(input.bodyText, "Message body");
  requireText(input.buttonText, "List button text", MAX_BUTTON_TITLE);
  const rows = input.sections.flatMap((section) => section.rows);
  if (rows.length === 0) throw new WhatsAppValidationError("Give at least one list row");
  if (rows.length > MAX_LIST_ROWS) {
    throw new WhatsAppValidationError(`WhatsApp allows at most ${MAX_LIST_ROWS} list rows in total`);
  }
  for (const row of rows) {
    requireText(row.id, "Row id", 200);
    requireText(row.title, `Row title "${row.title}"`, 24);
    if (row.description) requireText(row.description, "Row description", 72);
  }
  return envelope(to, "interactive", {
    interactive: {
      type: "list",
      body: { text: input.bodyText },
      action: {
        button: input.buttonText,
        sections: input.sections.map((section) => ({
          title: section.title,
          rows: section.rows.map((row) => ({
            id: row.id,
            title: row.title,
            ...(row.description ? { description: row.description } : {}),
          })),
        })),
      },
    },
  });
}

export function buildFlowPayload(to: string, input: Omit<SendFlowInput, "to">): MessagePayload {
  requireText(input.bodyText, "Message body");
  requireText(input.ctaText, "Flow button text", MAX_BUTTON_TITLE);
  requireText(input.flowId, "Flow id", 256);
  const parameters: Record<string, unknown> = {
    flow_message_version: "3",
    flow_token: input.flowToken ?? `flow_${Date.now()}`,
    flow_id: input.flowId,
    flow_cta: input.ctaText,
    flow_action: "navigate",
    mode: input.mode ?? env.whatsapp.flowMessageMode,
  };
  if (input.flowActionPayload && Object.keys(input.flowActionPayload).length > 0) {
    parameters["flow_action_payload"] = input.flowActionPayload;
  }
  return envelope(to, "interactive", {
    interactive: {
      type: "flow",
      ...(input.headerText ? { header: { type: "text", text: input.headerText } } : {}),
      body: { text: input.bodyText },
      ...(input.footerText ? { footer: { text: input.footerText } } : {}),
      action: {
        name: "flow",
        parameters,
      },
    },
  });
}

/** Variables in a template body: {{1}} style or {{name}} style, unique, in order. */
export function templateVariables(bodyText: string | null): string[] {
  if (!bodyText) return [];
  const names: string[] = [];
  for (const match of bodyText.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)) {
    const name = match[1]!;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

function maskPhone(to: string): string {
  return to.length > 4 ? `…${to.slice(-4)}` : "…";
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export class MetaWhatsAppClient {
  private readonly apiVersion: string;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly retryBaseMs: number;
  private readonly sendRatePerSecond: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly logger: Pick<Console, "info" | "warn">;

  constructor(
    private readonly config: MetaWhatsAppConfig,
    deps: MetaWhatsAppDeps = {},
  ) {
    this.apiVersion = config.apiVersion ?? "v21.0";
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.maxAttempts = config.maxAttempts ?? 3;
    this.retryBaseMs = config.retryBaseMs ?? 500;
    this.sendRatePerSecond = config.sendRatePerSecond ?? 20;
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.logger = deps.logger ?? console;
  }

  get isConfigured(): boolean {
    return Boolean(this.config.token && this.config.phoneNumberId);
  }

  normalizePhone(raw: string): string {
    return normalizePhone(raw, this.config.defaultCountryCode);
  }

  // -- sends ----------------------------------------------------------------

  async sendTemplate(input: SendTemplateInput): Promise<string> {
    return this.send(buildTemplatePayload(this.normalizePhone(input.to), input), `template ${input.templateName}`);
  }

  async sendText(input: SendTextInput): Promise<string> {
    return this.send(buildTextPayload(this.normalizePhone(input.to), input.body, input.previewUrl), "text");
  }

  async sendDocument(input: SendDocumentInput): Promise<string> {
    return this.send(buildDocumentPayload(this.normalizePhone(input.to), input), "document");
  }

  async sendImage(input: SendImageInput): Promise<string> {
    return this.send(buildImagePayload(this.normalizePhone(input.to), input), "image");
  }

  async sendButtons(input: SendButtonsInput): Promise<string> {
    return this.send(buildButtonsPayload(this.normalizePhone(input.to), input.bodyText, input.buttons), "buttons");
  }

  async sendList(input: SendListInput): Promise<string> {
    return this.send(buildListPayload(this.normalizePhone(input.to), input), "list");
  }

  /** Sends an interactive Flow message (draft or published). */
  async sendFlow(input: SendFlowInput): Promise<string> {
    return this.send(buildFlowPayload(this.normalizePhone(input.to), input), "flow");
  }

  /**
   * The same template to many recipients, throttled to the configured rate.
   * A failure for one recipient is recorded and the rest still go out.
   */
  async sendBulkTemplate(input: SendBulkTemplateInput): Promise<BulkSendResult[]> {
    const gapMs = 1000 / Math.max(this.sendRatePerSecond, 0.001);
    const results: BulkSendResult[] = [];
    for (const [index, to] of input.recipients.entries()) {
      if (index > 0) await this.sleep(gapMs);
      try {
        const messageId = await this.sendTemplate({
          to,
          templateName: input.templateName,
          languageCode: input.languageCode,
          ...input.paramsPerRecipient?.[to],
        });
        results.push({ to, messageId });
      } catch (error) {
        if (error instanceof MetaWhatsAppError || error instanceof WhatsAppValidationError) {
          results.push({ to, error });
        } else {
          throw error;
        }
      }
    }
    return results;
  }

  // -- supporting operations -----------------------------------------------

  /** Uploads a file to Meta and returns its media id, for use as `mediaId`. */
  async uploadMedia(
    file: Buffer | Uint8Array | Blob | AsyncIterable<Uint8Array>,
    mimeType: string,
    filename = "upload",
  ): Promise<string> {
    requireText(mimeType, "Media type", 255);
    let blob: Blob;
    if (file instanceof Blob) {
      blob = file;
    } else if (file instanceof Uint8Array) {
      blob = new Blob([file], { type: mimeType });
    } else {
      const chunks: Uint8Array[] = [];
      for await (const chunk of file) chunks.push(chunk);
      blob = new Blob(chunks, { type: mimeType });
    }
    if (blob.size === 0) throw new WhatsAppValidationError("The file is empty");

    // A fresh FormData per attempt: a consumed body cannot be re-sent.
    const result = await this.request<{ id?: string }>(`${this.phonePath()}/media`, () => {
      const form = new FormData();
      form.append("messaging_product", "whatsapp");
      form.append("type", mimeType);
      form.append("file", blob, filename);
      return { method: "POST", body: form };
    });
    if (!result.id) throw new MetaWhatsAppError("Meta returned no media id", "OTHER", 200, null, null, null);
    this.logger.info(`[whatsapp] uploaded media ${result.id} (${mimeType}, ${blob.size} bytes)`);
    return result.id;
  }

  async getNumberInfo(): Promise<WhatsAppNumberInfo> {
    const info = await this.request<{
      id: string;
      display_phone_number?: string;
      verified_name?: string;
      quality_rating?: string;
    }>(`${this.phonePath()}?fields=id,display_phone_number,verified_name,quality_rating`, () => ({
      method: "GET",
    }));
    return {
      id: info.id,
      displayPhoneNumber: info.display_phone_number ?? null,
      verifiedName: info.verified_name ?? null,
      qualityRating: info.quality_rating ?? null,
    };
  }

  /** Every template on the sender's WhatsApp Business Account, all pages. */
  async listTemplates(): Promise<WhatsAppTemplateSummary[]> {
    const phone = await this.request<{ whatsapp_business_account?: { id?: string } }>(
      `${this.phonePath()}?fields=whatsapp_business_account`,
      () => ({ method: "GET" }),
    );
    const wabaId = phone.whatsapp_business_account?.id;
    if (!wabaId) {
      throw new MetaWhatsAppError(
        "Meta did not return the WhatsApp Business Account for this number",
        "OTHER",
        200,
        null,
        null,
        null,
      );
    }

    type TemplatePage = {
      data?: Array<{
        id: string;
        name: string;
        language: string;
        status: string;
        category: string;
        components?: Array<{ type: string; text?: string }>;
      }>;
      paging?: { next?: string };
    };

    const templates: WhatsAppTemplateSummary[] = [];
    let next: string | undefined = `/${encodeURIComponent(wabaId)}/message_templates?limit=100`;
    while (next) {
      const page: TemplatePage = await this.request<TemplatePage>(next, () => ({ method: "GET" }));
      for (const template of page.data ?? []) {
        const bodyText = template.components?.find((part) => part.type === "BODY")?.text ?? null;
        const variableNames = templateVariables(bodyText);
        templates.push({
          id: template.id,
          name: template.name,
          language: template.language,
          status: template.status,
          category: template.category,
          bodyText,
          variableCount: variableNames.length,
          variableNames,
        });
      }
      next = page.paging?.next;
    }
    return templates;
  }

  // -- transport -------------------------------------------------------------

  private phonePath(): string {
    return `/${encodeURIComponent(this.config.phoneNumberId ?? "")}`;
  }

  private async send(payload: MessagePayload, what: string): Promise<string> {
    const result = await this.request<{ messages?: Array<{ id?: string }> }>(
      `${this.phonePath()}/messages`,
      () => ({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    );
    const messageId = result.messages?.[0]?.id;
    if (!messageId) {
      throw new MetaWhatsAppError("Meta accepted the request but returned no message id", "OTHER", 200, null, null, null);
    }
    this.logger.info(`[whatsapp] sent ${what} to ${maskPhone(payload.to)} (${messageId})`);
    return messageId;
  }

  /**
   * One Graph API call with timeout and retry. Retries only rate limits and
   * 5xx, with exponential backoff; every other error, timeouts included, is
   * thrown on the first attempt. `path` is relative to the versioned base URL,
   * or a full URL (Meta's paging.next).
   */
  private async request<T>(path: string, init: () => RequestInit): Promise<T> {
    if (!this.config.token) throw new WhatsAppConfigError("META_WHATSAPP_TOKEN is not set");
    if (!this.config.phoneNumberId) throw new WhatsAppConfigError("META_PHONE_NUMBER_ID is not set");

    const url = path.startsWith("https://") ? path : `https://graph.facebook.com/${this.apiVersion}${path}`;
    for (let attempt = 1; ; attempt += 1) {
      let error: MetaWhatsAppError;
      try {
        const base = init();
        const response = await this.fetchImpl(url, {
          ...base,
          headers: { ...(base.headers as Record<string, string> | undefined), Authorization: `Bearer ${this.config.token}` },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const body: unknown = await response.json().catch(() => null);
        if (response.ok) return body as T;
        error = toMetaWhatsAppError(response.status, body);
      } catch (thrown) {
        if (thrown instanceof AppError) throw thrown;
        const message = thrown instanceof Error ? thrown.message : "WhatsApp could not be reached";
        error = new MetaWhatsAppError(message, "NETWORK", null, null, null, null);
      }

      if (!error.retryable || attempt >= this.maxAttempts) throw error;
      const delay = this.retryBaseMs * 2 ** (attempt - 1);
      this.logger.warn(
        `[whatsapp] ${error.kind.toLowerCase()} (${error.metaCode ?? error.httpStatus ?? "network"}), retry ${attempt}/${this.maxAttempts - 1} in ${delay}ms`,
      );
      await this.sleep(delay);
    }
  }
}

let defaultClient: MetaWhatsAppClient | null = null;

/** The client configured from META_* environment variables. */
export function metaWhatsApp(): MetaWhatsAppClient {
  defaultClient ??= new MetaWhatsAppClient({
    token: env.metaWhatsApp.token,
    phoneNumberId: env.metaWhatsApp.phoneNumberId,
    apiVersion: env.metaWhatsApp.apiVersion,
    defaultCountryCode: env.metaWhatsApp.defaultCountryCode,
    sendRatePerSecond: env.metaWhatsApp.sendRatePerSecond,
  });
  return defaultClient;
}

import { describe, expect, it, vi } from "vitest";
import {
  MetaWhatsAppClient,
  MetaWhatsAppError,
  WhatsAppAuthError,
  WhatsAppConfigError,
  WhatsAppOutsideWindowError,
  WhatsAppRateLimitError,
  WhatsAppRecipientError,
  WhatsAppTemplateError,
  WhatsAppValidationError,
  normalizePhone,
  templateVariables,
  toMetaWhatsAppError,
} from "../lib/metaWhatsApp";

/**
 * Outbound Meta WhatsApp client. Every call runs against a stubbed `fetch`,
 * so the suite never reaches Meta or needs a token. What is asserted is the
 * exact request Meta receives, the error class each Meta error becomes, and
 * the retry policy (5xx and rate limits only).
 */

type Call = { url: string; init: RequestInit };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const sent = (id = "wamid.TEST") => jsonResponse({ messages: [{ id }] });

function clientWith(
  ...responses: Array<Response | ((call: Call) => Response)>
): { client: MetaWhatsAppClient; calls: Call[]; sleeps: number[] } {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  const queue = [...responses];
  const fetchImpl = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    const next = queue.shift();
    if (!next) throw new Error(`Unexpected request to ${call.url}`);
    return typeof next === "function" ? next(call) : next;
  });
  const client = new MetaWhatsAppClient(
    { token: "TEST-TOKEN", phoneNumberId: "1234567890", defaultCountryCode: "91", sendRatePerSecond: 5 },
    {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      logger: { info: () => undefined, warn: () => undefined },
    },
  );
  return { client, calls, sleeps };
}

function bodyOf(call: Call): unknown {
  return JSON.parse(String(call.init.body));
}

const MESSAGES_URL = "https://graph.facebook.com/v21.0/1234567890/messages";

describe("send payloads", () => {
  it("sends a positional template with header and button params", async () => {
    const { client, calls } = clientWith(sent("wamid.1"));
    const id = await client.sendTemplate({
      to: "+91 98765 43210",
      templateName: "rfq_invite",
      languageCode: "en_US",
      headerParams: [{ type: "document", link: "https://x.test/rfq.pdf", filename: "RFQ.pdf" }],
      bodyParams: ["Acme Cranes", "RFQ-2026-0006"],
      buttonParams: [
        { subType: "url", index: 0, text: "rfq/abc" },
        { subType: "quick_reply", index: 1, payload: "DECLINE" },
      ],
    });

    expect(id).toBe("wamid.1");
    expect(calls[0]!.url).toBe(MESSAGES_URL);
    expect(calls[0]!.init.method).toBe("POST");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer TEST-TOKEN");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(bodyOf(calls[0]!)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "919876543210",
      type: "template",
      template: {
        name: "rfq_invite",
        language: { code: "en_US" },
        components: [
          {
            type: "header",
            parameters: [
              { type: "document", document: { link: "https://x.test/rfq.pdf", filename: "RFQ.pdf" } },
            ],
          },
          {
            type: "body",
            parameters: [
              { type: "text", text: "Acme Cranes" },
              { type: "text", text: "RFQ-2026-0006" },
            ],
          },
          { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "rfq/abc" }] },
          {
            type: "button",
            sub_type: "quick_reply",
            index: "1",
            parameters: [{ type: "payload", payload: "DECLINE" }],
          },
        ],
      },
    });
  });

  it("sends named body variables and an image header by media id", async () => {
    const { client, calls } = clientWith(sent());
    await client.sendTemplate({
      to: "919876543210",
      templateName: "order_update",
      headerParams: [{ type: "image", mediaId: "MEDIA-1" }],
      bodyParams: { vendor_name: "Acme", rfq_number: "RFQ-1" },
    });
    expect(bodyOf(calls[0]!)).toMatchObject({
      template: {
        name: "order_update",
        language: { code: "en" },
        components: [
          { type: "header", parameters: [{ type: "image", image: { id: "MEDIA-1" } }] },
          {
            type: "body",
            parameters: [
              { type: "text", parameter_name: "vendor_name", text: "Acme" },
              { type: "text", parameter_name: "rfq_number", text: "RFQ-1" },
            ],
          },
        ],
      },
    });
  });

  it("omits components entirely when a template has no params", async () => {
    const { client, calls } = clientWith(sent());
    await client.sendTemplate({ to: "919876543210", templateName: "hello_world", headerParams: [], bodyParams: [] });
    expect(bodyOf(calls[0]!)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "919876543210",
      type: "template",
      template: { name: "hello_world", language: { code: "en" } },
    });
  });

  it("sends text", async () => {
    const { client, calls } = clientWith(sent());
    await client.sendText({ to: "919876543210", body: "Hello", previewUrl: true });
    expect(bodyOf(calls[0]!)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "919876543210",
      type: "text",
      text: { body: "Hello", preview_url: true },
    });
  });

  it("sends a document by link and an image by media id", async () => {
    const { client, calls } = clientWith(sent(), sent());
    await client.sendDocument({
      to: "919876543210",
      link: "https://x.test/q.pdf",
      filename: "Quote.pdf",
      caption: "Your quote",
    });
    await client.sendImage({ to: "919876543210", mediaId: "MEDIA-2", caption: "Site" });
    expect(bodyOf(calls[0]!)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "919876543210",
      type: "document",
      document: { link: "https://x.test/q.pdf", filename: "Quote.pdf", caption: "Your quote" },
    });
    expect(bodyOf(calls[1]!)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "919876543210",
      type: "image",
      image: { id: "MEDIA-2", caption: "Site" },
    });
  });

  it("sends reply buttons", async () => {
    const { client, calls } = clientWith(sent());
    await client.sendButtons({
      to: "919876543210",
      bodyText: "Can you supply this crane?",
      buttons: [
        { id: "yes", title: "Yes" },
        { id: "no", title: "No" },
      ],
    });
    expect(bodyOf(calls[0]!)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "919876543210",
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: "Can you supply this crane?" },
        action: {
          buttons: [
            { type: "reply", reply: { id: "yes", title: "Yes" } },
            { type: "reply", reply: { id: "no", title: "No" } },
          ],
        },
      },
    });
  });

  it("sends a list", async () => {
    const { client, calls } = clientWith(sent());
    await client.sendList({
      to: "919876543210",
      bodyText: "Pick a crane",
      buttonText: "Cranes",
      sections: [
        {
          title: "Crawler",
          rows: [
            { id: "c1", title: "400 t crawler", description: "Free from 5 Dec" },
            { id: "c2", title: "300 t crawler" },
          ],
        },
      ],
    });
    expect(bodyOf(calls[0]!)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "919876543210",
      type: "interactive",
      interactive: {
        type: "list",
        body: { text: "Pick a crane" },
        action: {
          button: "Cranes",
          sections: [
            {
              title: "Crawler",
              rows: [
                { id: "c1", title: "400 t crawler", description: "Free from 5 Dec" },
                { id: "c2", title: "300 t crawler" },
              ],
            },
          ],
        },
      },
    });
  });
});

describe("validation", () => {
  it("refuses bad input before any request", async () => {
    const { client, calls } = clientWith();
    await expect(client.sendText({ to: "919876543210", body: "  " })).rejects.toBeInstanceOf(
      WhatsAppValidationError,
    );
    await expect(client.sendText({ to: "919876543210", body: "x".repeat(4097) })).rejects.toThrow(/4096/);
    await expect(
      client.sendButtons({
        to: "919876543210",
        bodyText: "Pick",
        buttons: [1, 2, 3, 4].map((n) => ({ id: `b${n}`, title: `B${n}` })),
      }),
    ).rejects.toThrow(/at most 3/);
    await expect(
      client.sendButtons({
        to: "919876543210",
        bodyText: "Pick",
        buttons: [{ id: "b", title: "This title is far too long" }],
      }),
    ).rejects.toThrow(/limit is 20/);
    await expect(
      client.sendDocument({ to: "919876543210" } as unknown as Parameters<typeof client.sendDocument>[0]),
    ).rejects.toThrow(/media link or a media id/);
    await expect(client.sendText({ to: "not a number", body: "Hi" })).rejects.toBeInstanceOf(
      WhatsAppValidationError,
    );
    expect(calls).toHaveLength(0);
  });

  it("refuses to call Meta without a token or phone number id", async () => {
    const fetchImpl = vi.fn();
    const noToken = new MetaWhatsAppClient(
      { token: null, phoneNumberId: "1", defaultCountryCode: "91" },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    const noPhone = new MetaWhatsAppClient(
      { token: "t", phoneNumberId: null, defaultCountryCode: "91" },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    await expect(noToken.sendText({ to: "919876543210", body: "Hi" })).rejects.toBeInstanceOf(
      WhatsAppConfigError,
    );
    await expect(noPhone.getNumberInfo()).rejects.toThrow(/META_PHONE_NUMBER_ID/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("errors", () => {
  const metaError = (code: number, extra: Record<string, unknown> = {}) => ({
    error: { message: `error ${code}`, type: "OAuthException", code, fbtrace_id: "TRACE", ...extra },
  });

  it.each([
    [131047, 400, WhatsAppOutsideWindowError, "OUTSIDE_WINDOW"],
    [131026, 400, WhatsAppRecipientError, "RECIPIENT_NOT_ON_WHATSAPP"],
    [132000, 400, WhatsAppTemplateError, "TEMPLATE"],
    [132015, 400, WhatsAppTemplateError, "TEMPLATE"],
    [4, 400, WhatsAppRateLimitError, "RATE_LIMITED"],
    [80007, 400, WhatsAppRateLimitError, "RATE_LIMITED"],
    [130429, 429, WhatsAppRateLimitError, "RATE_LIMITED"],
    [131048, 400, WhatsAppRateLimitError, "RATE_LIMITED"],
    [131056, 400, WhatsAppRateLimitError, "RATE_LIMITED"],
    [190, 401, WhatsAppAuthError, "AUTH"],
  ] as const)("maps code %i to its error class", (code, status, ErrorClass, kind) => {
    const error = toMetaWhatsAppError(status, metaError(code, { error_subcode: 2494010 }));
    expect(error).toBeInstanceOf(ErrorClass);
    expect(error).toBeInstanceOf(MetaWhatsAppError);
    expect(error.kind).toBe(kind);
    expect(error.httpStatus).toBe(status);
    expect(error.metaCode).toBe(code);
    expect(error.subcode).toBe(2494010);
    expect(error.fbtraceId).toBe("TRACE");
    expect(error.message).toBe(`error ${code}`);
    expect(error.code).toBe(`WHATSAPP_${kind}`);
  });

  it("surfaces a parsed error from a send", async () => {
    const { client } = clientWith(jsonResponse(metaError(131047), 400));
    await expect(client.sendText({ to: "919876543210", body: "Hi" })).rejects.toBeInstanceOf(
      WhatsAppOutsideWindowError,
    );
  });
});

describe("retries", () => {
  it("retries a 5xx with exponential backoff, then succeeds", async () => {
    const { client, calls, sleeps } = clientWith(
      jsonResponse({ error: { message: "boom", code: 1 } }, 500),
      jsonResponse({ error: { message: "boom", code: 2 } }, 503),
      sent("wamid.OK"),
    );
    await expect(client.sendText({ to: "919876543210", body: "Hi" })).resolves.toBe("wamid.OK");
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([500, 1000]);
  });

  it("retries a 429 and gives up after three attempts", async () => {
    const limited = () => jsonResponse({ error: { message: "slow down", code: 130429 } }, 429);
    const { client, calls } = clientWith(limited(), limited(), limited());
    await expect(client.sendText({ to: "919876543210", body: "Hi" })).rejects.toBeInstanceOf(
      WhatsAppRateLimitError,
    );
    expect(calls).toHaveLength(3);
  });

  it("never retries a 400", async () => {
    const { client, calls, sleeps } = clientWith(
      jsonResponse({ error: { message: "bad param", code: 100 } }, 400),
    );
    await expect(client.sendText({ to: "919876543210", body: "Hi" })).rejects.toMatchObject({
      kind: "OTHER",
      httpStatus: 400,
    });
    expect(calls).toHaveLength(1);
    expect(sleeps).toHaveLength(0);
  });

  it("never retries template or auth errors", async () => {
    const { client, calls } = clientWith(
      jsonResponse({ error: { message: "params", code: 132000 } }, 400),
      jsonResponse({ error: { message: "token", code: 190 } }, 401),
    );
    await expect(client.sendTemplate({ to: "919876543210", templateName: "x" })).rejects.toBeInstanceOf(
      WhatsAppTemplateError,
    );
    await expect(client.sendText({ to: "919876543210", body: "Hi" })).rejects.toBeInstanceOf(
      WhatsAppAuthError,
    );
    expect(calls).toHaveLength(2);
  });
});

describe("normalizePhone", () => {
  it.each([
    ["+91 98765-43210", "919876543210"],
    ["(+91) 98765.43210", "919876543210"],
    ["0091 98765 43210", "919876543210"],
    ["098765 43210", "919876543210"],
    ["98765 43210", "919876543210"],
    ["919876543210", "919876543210"],
    ["+44 20 7946 0958", "442079460958"],
  ])("%s → %s", (raw, expected) => {
    expect(normalizePhone(raw, "91")).toBe(expected);
  });

  it("rejects junk and numbers that need a country code it does not have", () => {
    expect(() => normalizePhone("call me", "91")).toThrow(WhatsAppValidationError);
    expect(() => normalizePhone("12345", "91")).toThrow(WhatsAppValidationError);
    expect(() => normalizePhone("09876543210", null)).toThrow(/country code/);
    expect(() => normalizePhone("+1234567890123456", "91")).toThrow(WhatsAppValidationError);
  });
});

describe("supporting operations", () => {
  it("uploads media as multipart and returns the id", async () => {
    const { client, calls } = clientWith(jsonResponse({ id: "MEDIA-9" }));
    const id = await client.uploadMedia(Buffer.from("%PDF-1.4 test"), "application/pdf", "quote.pdf");

    expect(id).toBe("MEDIA-9");
    expect(calls[0]!.url).toBe("https://graph.facebook.com/v21.0/1234567890/media");
    expect(calls[0]!.init.method).toBe("POST");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer TEST-TOKEN");
    // fetch sets the multipart boundary itself, so no Content-Type is forced.
    expect(headers["Content-Type"]).toBeUndefined();
    const form = calls[0]!.init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get("messaging_product")).toBe("whatsapp");
    expect(form.get("type")).toBe("application/pdf");
    const file = form.get("file") as File;
    expect(file.name).toBe("quote.pdf");
    expect(file.type).toBe("application/pdf");
    expect(await file.text()).toBe("%PDF-1.4 test");
  });

  it("refuses an empty upload", async () => {
    const { client, calls } = clientWith();
    await expect(client.uploadMedia(Buffer.alloc(0), "image/png")).rejects.toBeInstanceOf(
      WhatsAppValidationError,
    );
    expect(calls).toHaveLength(0);
  });

  it("reads the sender number's details", async () => {
    const { client, calls } = clientWith(
      jsonResponse({
        id: "1234567890",
        display_phone_number: "+91 22 0000 0000",
        verified_name: "SML",
        quality_rating: "GREEN",
      }),
    );
    await expect(client.getNumberInfo()).resolves.toEqual({
      id: "1234567890",
      displayPhoneNumber: "+91 22 0000 0000",
      verifiedName: "SML",
      qualityRating: "GREEN",
    });
    expect(calls[0]!.url).toBe(
      "https://graph.facebook.com/v21.0/1234567890?fields=id,display_phone_number,verified_name,quality_rating",
    );
    expect(calls[0]!.init.method).toBe("GET");
  });

  it("lists templates across pages with their variables", async () => {
    const { client, calls } = clientWith(
      jsonResponse({ whatsapp_business_account: { id: "WABA1" } }),
      jsonResponse({
        data: [
          {
            id: "t1",
            name: "rfq_invite",
            language: "en",
            status: "APPROVED",
            category: "UTILITY",
            components: [
              { type: "HEADER", text: "New RFQ" },
              { type: "BODY", text: "Hi {{1}}, RFQ {{2}} for {{1}}." },
            ],
          },
        ],
        paging: { next: "https://graph.facebook.com/v21.0/WABA1/message_templates?limit=100&after=X" },
      }),
      jsonResponse({
        data: [
          {
            id: "t2",
            name: "named",
            language: "en_US",
            status: "PAUSED",
            category: "MARKETING",
            components: [{ type: "BODY", text: "Hello {{ vendor_name }}" }],
          },
        ],
        paging: {},
      }),
    );

    const templates = await client.listTemplates();
    expect(calls.map((call) => call.url)).toEqual([
      "https://graph.facebook.com/v21.0/1234567890?fields=whatsapp_business_account",
      "https://graph.facebook.com/v21.0/WABA1/message_templates?limit=100",
      "https://graph.facebook.com/v21.0/WABA1/message_templates?limit=100&after=X",
    ]);
    expect(templates).toEqual([
      {
        id: "t1",
        name: "rfq_invite",
        language: "en",
        status: "APPROVED",
        category: "UTILITY",
        bodyText: "Hi {{1}}, RFQ {{2}} for {{1}}.",
        variableCount: 2,
        variableNames: ["1", "2"],
      },
      {
        id: "t2",
        name: "named",
        language: "en_US",
        status: "PAUSED",
        category: "MARKETING",
        bodyText: "Hello {{ vendor_name }}",
        variableCount: 1,
        variableNames: ["vendor_name"],
      },
    ]);
    expect(templateVariables(null)).toEqual([]);
  });
});

describe("sendBulkTemplate", () => {
  it("throttles, carries per-recipient params and continues past failures", async () => {
    const { client, calls, sleeps } = clientWith(
      sent("wamid.A"),
      jsonResponse({ error: { message: "not on WhatsApp", code: 131026 } }, 400),
      sent("wamid.C"),
    );
    const results = await client.sendBulkTemplate({
      recipients: ["9876543210", "9876500000", "bad number", "9876511111"],
      templateName: "rfq_invite",
      paramsPerRecipient: { "9876543210": { bodyParams: ["Acme"] } },
    });

    expect(results.map((result) => [result.to, result.messageId ?? result.error?.constructor.name])).toEqual([
      ["9876543210", "wamid.A"],
      ["9876500000", "WhatsAppRecipientError"],
      ["bad number", "WhatsAppValidationError"],
      ["9876511111", "wamid.C"],
    ]);
    // 5 per second → 200 ms between recipients.
    expect(sleeps).toEqual([200, 200, 200]);
    expect(bodyOf(calls[0]!)).toMatchObject({
      to: "919876543210",
      template: { components: [{ type: "body", parameters: [{ type: "text", text: "Acme" }] }] },
    });
    expect(bodyOf(calls[2]!)).toMatchObject({ to: "919876511111", template: { name: "rfq_invite" } });
  });
});

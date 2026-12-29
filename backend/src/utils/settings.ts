import { prisma } from "../lib/database";
import { env } from "../config/env";
import { RateBasis } from "../generated/prisma/client";
import { AppError } from "../middleware/errorHandler";
import { formatInr } from "../lib/emailFormat";

/**
 * Configurable business thresholds live in the `app_settings` table rather
 * than in code, so `fleet_approval_required` and the stale-data windows can be
 * changed without a deploy. The environment supplies the value on first run;
 * after that the database is the source of truth.
 */

export const SETTING_KEYS = [
  "STALE_DUE_DAYS",
  "STALE_FLAG_DAYS",
  "STALE_REMINDER_REPEAT_DAYS",
  "RFQ_REMINDER_LEAD_HOURS",
  "RFQ_REMINDER_MIN_WINDOW_HOURS",
  "RATE_DAY_BASIS",
  // Offer rate guard rails (per rate basis). The client shows them as inline
  // errors; the server refuses a rate outside them.
  "RATE_MIN_PER_DAY",
  "RATE_MAX_PER_DAY",
  "RATE_MIN_PER_MONTH",
  "RATE_MAX_PER_MONTH",
  // P3: how the comparison screen ranks comparable quotations. Open item 5's
  // working assumption is total estimated cost ascending; kept configurable.
  "QUOTE_RANK_RULE",
  // P5: alert settings and report retention.
  "ALERT_BOOKING_LEAD_DAYS",
  "ALERT_EMAILS_ENABLED",
  "REPORT_RETENTION_MONTHS",
] as const;

export type SettingKey = (typeof SETTING_KEYS)[number];

export type RateDayBasis = "CALENDAR_DAYS" | "WORKING_DAYS_PER_MONTH";
export type QuoteRankRule = "TOTAL_ESTIMATED_COST";

export interface PortalSettings {
  staleDueDays: number;
  staleFlagDays: number;
  staleReminderRepeatDays: number;
  rfqReminderLeadHours: number;
  rfqReminderMinWindowHours: number;
  rateDayBasis: RateDayBasis;
  rateMinPerDay: number;
  rateMaxPerDay: number;
  rateMinPerMonth: number;
  rateMaxPerMonth: number;
  quoteRankRule: QuoteRankRule;
  alertBookingLeadDays: number;
  alertEmailsEnabled: boolean;
  reportRetentionMonths: number;
}

const FALLBACK: PortalSettings = {
  staleDueDays: env.defaultSettings.STALE_DUE_DAYS,
  staleFlagDays: env.defaultSettings.STALE_FLAG_DAYS,
  staleReminderRepeatDays: env.defaultSettings.STALE_REMINDER_REPEAT_DAYS,
  rfqReminderLeadHours: env.defaultSettings.RFQ_REMINDER_LEAD_HOURS,
  rfqReminderMinWindowHours: env.defaultSettings.RFQ_REMINDER_MIN_WINDOW_HOURS,
  rateDayBasis:
    env.defaultSettings.RATE_DAY_BASIS === "WORKING_DAYS_PER_MONTH"
      ? "WORKING_DAYS_PER_MONTH"
      : "CALENDAR_DAYS",
  rateMinPerDay: env.defaultSettings.RATE_MIN_PER_DAY,
  rateMaxPerDay: env.defaultSettings.RATE_MAX_PER_DAY,
  rateMinPerMonth: env.defaultSettings.RATE_MIN_PER_MONTH,
  rateMaxPerMonth: env.defaultSettings.RATE_MAX_PER_MONTH,
  quoteRankRule:
    env.defaultSettings.QUOTE_RANK_RULE === "TOTAL_ESTIMATED_COST"
      ? "TOTAL_ESTIMATED_COST"
      : "TOTAL_ESTIMATED_COST",
  alertBookingLeadDays: env.defaultSettings.ALERT_BOOKING_LEAD_DAYS,
  alertEmailsEnabled: env.defaultSettings.ALERT_EMAILS_ENABLED,
  reportRetentionMonths: env.defaultSettings.REPORT_RETENTION_MONTHS,
};

let cache: { value: PortalSettings; loadedAt: number } | null = null;
const CACHE_TTL_MS = 30_000;

function parseBoolean(raw: string): boolean {
  return ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase());
}

function parseNumber(raw: string, fallback: number): number {
  // A missing or blank row means "not configured yet": use the env default
  // rather than Number("") === 0, which would collapse rate limits to zero.
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export async function getSettings(): Promise<PortalSettings> {
  if (cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) {
    return cache.value;
  }

  const rows = await prisma.appSetting.findMany({
    where: { key: { in: [...SETTING_KEYS] } },
  });
  const map = new Map(rows.map((row) => [row.key, row.value]));

  const value: PortalSettings = {
    staleDueDays: parseNumber(map.get("STALE_DUE_DAYS") ?? "", FALLBACK.staleDueDays),
    staleFlagDays: parseNumber(map.get("STALE_FLAG_DAYS") ?? "", FALLBACK.staleFlagDays),
    staleReminderRepeatDays: parseNumber(
      map.get("STALE_REMINDER_REPEAT_DAYS") ?? "",
      FALLBACK.staleReminderRepeatDays,
    ),
    rfqReminderLeadHours: parseNumber(
      map.get("RFQ_REMINDER_LEAD_HOURS") ?? "",
      FALLBACK.rfqReminderLeadHours,
    ),
    rfqReminderMinWindowHours: parseNumber(
      map.get("RFQ_REMINDER_MIN_WINDOW_HOURS") ?? "",
      FALLBACK.rfqReminderMinWindowHours,
    ),
    rateDayBasis:
      map.get("RATE_DAY_BASIS") === "WORKING_DAYS_PER_MONTH"
        ? "WORKING_DAYS_PER_MONTH"
        : map.get("RATE_DAY_BASIS") === "CALENDAR_DAYS"
          ? "CALENDAR_DAYS"
          : FALLBACK.rateDayBasis,
    rateMinPerDay: parseNumber(map.get("RATE_MIN_PER_DAY") ?? "", FALLBACK.rateMinPerDay),
    rateMaxPerDay: parseNumber(map.get("RATE_MAX_PER_DAY") ?? "", FALLBACK.rateMaxPerDay),
    rateMinPerMonth: parseNumber(
      map.get("RATE_MIN_PER_MONTH") ?? "",
      FALLBACK.rateMinPerMonth,
    ),
    rateMaxPerMonth: parseNumber(
      map.get("RATE_MAX_PER_MONTH") ?? "",
      FALLBACK.rateMaxPerMonth,
    ),
    quoteRankRule:
      map.get("QUOTE_RANK_RULE") === "TOTAL_ESTIMATED_COST"
        ? "TOTAL_ESTIMATED_COST"
        : FALLBACK.quoteRankRule,
    alertBookingLeadDays: parseNumber(
      map.get("ALERT_BOOKING_LEAD_DAYS") ?? "",
      FALLBACK.alertBookingLeadDays,
    ),
    alertEmailsEnabled: parseBoolean(
      map.get("ALERT_EMAILS_ENABLED") ?? String(FALLBACK.alertEmailsEnabled),
    ),
    reportRetentionMonths: parseNumber(
      map.get("REPORT_RETENTION_MONTHS") ?? "",
      FALLBACK.reportRetentionMonths,
    ),
  };

  cache = { value, loadedAt: Date.now() };
  return value;
}

export async function setSetting(key: SettingKey, raw: string, updatedBy?: string) {
  const row = await prisma.appSetting.upsert({
    where: { key },
    create: { key, value: raw, updatedBy },
    update: { value: raw, updatedBy },
  });
  cache = null;
  return row;
}

/** Writes any missing default rows. Safe to call repeatedly. */
export async function seedSettings(): Promise<void> {
  for (const [key, value] of Object.entries(env.defaultSettings)) {
    await prisma.appSetting.upsert({
      where: { key },
      create: { key, value: String(value) },
      update: {},
    });
  }
  cache = null;
}

/** The offer rate bounds keyed by rate basis, as the API serves them. */
export type RateLimits = Record<RateBasis, { min: number; max: number }>;

export function rateLimitsOf(settings: PortalSettings): RateLimits {
  return {
    [RateBasis.PER_DAY]: { min: settings.rateMinPerDay, max: settings.rateMaxPerDay },
    [RateBasis.PER_MONTH]: { min: settings.rateMinPerMonth, max: settings.rateMaxPerMonth },
  };
}

/**
 * Refuses a rental rate outside the configured bounds for its basis. The
 * details path maps onto the rentalRate form field on the client, so the
 * inline error and the server refusal say the same thing.
 */
export function assertRateLimits(
  rentalRate: number,
  rateBasis: RateBasis,
  settings: PortalSettings,
): void {
  const { min, max } = rateLimitsOf(settings)[rateBasis];
  if (rentalRate >= min && rentalRate <= max) return;
  const unit = rateBasis === RateBasis.PER_MONTH ? "month" : "day";
  const message = `Enter a rate between ${formatInr(min)} and ${formatInr(max)} per ${unit}`;
  throw new AppError(message, 400, "RATE_OUT_OF_LIMITS", [{ path: "rentalRate", message }]);
}
import { registerJob } from "./scheduler";
import { sendStaleReminders } from "../services/staleFleet.service";
import { completeOverdueReservations } from "../services/reservations.service";
import { sendAlertDigest } from "../services/alert.service";
import { isImapConfigured, pollInboundMailbox } from "../services/imap.service";

/**
 * The milestone plan's "callable functions become scheduled jobs" step.
 *
 * Expressions are spread so no two jobs share a minute boundary. Thresholds
 * for the retained jobs are re-read from `app_settings`, so changing one needs
 * no re-registration:
 *
 * - `stale-fleet-reminders` — 05:11 UTC daily. Cranes past `STALE_DUE_DAYS`
 *   (default 30) remind their vendor, repeating every
 *   `STALE_REMINDER_REPEAT_DAYS` (default 7) until updated (brief 6.5).
 * - `reservation-expiry` — 01:23 UTC daily. Active reservations whose end date
 *   has passed become Completed, so the crane stops reading as Booked/Hired
 *   (brief 6.1).
 *
 * Quote threads have no deadlines or rounds, so there are no RFQ reminder,
 * RFQ expiry or negotiation jobs any more.
 */
export function registerDefaultJobs(): void {
  registerJob({
    name: "stale-fleet-reminders",
    expression: "11 5 * * *",
    run: async () => {
      const run = await sendStaleReminders();
      if (run.due > 0) {
        console.log(
          `[scheduler] stale-fleet-reminders — ${run.due} due, ${run.sent} sent, ` +
            `${run.skippedRecentlyReminded} recently reminded`,
        );
      }
    },
  });

  // P5: one daily digest of the alert list the dashboards show. Only sends when
  // there is at least one item, and respects ALERT_EMAILS_ENABLED.
  registerJob({
    name: "internal-alert-digest",
    expression: "23 6 * * *",
    run: async () => {
      const run = await sendAlertDigest();
      if (run.sent > 0) {
        console.log(
          `[scheduler] internal-alert-digest — ${run.alerts} alerts emailed to ${run.sent} users`,
        );
      }
    },
  });

  // P6: poll the shared mailbox for vendor replies. Disabled unless IMAP_POLL_ENABLED
  // is on and credentials are present, so local/test runs make no network call.
  registerJob({
    name: "inbound-email-poll",
    expression: "*/5 * * * *",
    run: async () => {
      if (!isImapConfigured()) return;
      const run = await pollInboundMailbox();
      if (run.processed > 0 || run.failed > 0) {
        console.log(
          `[scheduler] inbound-email-poll — ${run.processed} ingested, ${run.failed} failed`,
        );
      }
    },
  });

  registerJob({
    name: "reservation-expiry",
    expression: "23 1 * * *",
    run: async () => {
      const completed = await completeOverdueReservations();
      if (completed > 0) {
        console.log(`[scheduler] reservation-expiry — ${completed} reservations completed`);
      }
    },
  });
}

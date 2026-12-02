import "dotenv/config";
import { prisma } from "../src/lib/database";

/**
 * Quote-thread backfill report / repair tool.
 *
 * `npm run threads:migrate` is a dry run: it prints the mapping of quotations
 * to threads and does not change any rows. `--apply` re-runs the idempotent
 * parts of the migration (missing threads, offer versions, statuses and
 * candidate-snapshot shape), so it is safe to repeat.
 */

interface ThreadRow {
  id: string;
  status: string;
  version: bigint | number;
  offers: bigint | number;
}

interface LegacyRow {
  table_name: string;
}

const APPLY = process.argv.includes("--apply");

function asNumber(value: bigint | number): number {
  return typeof value === "bigint" ? Number(value) : value;
}

async function main(): Promise<void> {
  const [legacy, threads, quotations] = await Promise.all([
    prisma.$queryRaw<LegacyRow[]>`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name IN ('quotation_negotiations', 'negotiation_rounds')
    `,
    prisma.$queryRaw<ThreadRow[]>`
      SELECT
        t.id,
        t.status::text AS status,
        t.version,
        COUNT(q.id) AS offers
      FROM quote_threads t
      LEFT JOIN quotations q ON q."threadId" = t.id
      GROUP BY t.id, t.status, t.version
      ORDER BY t."rfqId", t."vendorId", t."craneId"
    `,
    prisma.$queryRaw<Array<{ total: bigint | number; without_thread: bigint | number }>>`
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE "threadId" IS NULL) AS without_thread
      FROM quotations
    `,
  ]);

  console.log("Quote thread migration report");
  console.log(`  legacy tables present: ${legacy.map((row) => row.table_name).join(", ") || "none"}`);
  console.log(`  quotations: ${asNumber(quotations[0]?.total ?? 0)}`);
  console.log(`  quotations without a thread: ${asNumber(quotations[0]?.without_thread ?? 0)}`);
  console.log(`  threads: ${threads.length}`);
  for (const thread of threads) {
    console.log(
      `    ${thread.id}  ${thread.status}  version=${asNumber(thread.version)}  offers=${asNumber(thread.offers)}`,
    );
  }

  if (!APPLY) {
    console.log("Dry run only. Pass --apply to repair derived thread data.");
    return;
  }

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO quote_threads (
        id, "rfqId", "vendorId", "craneId", status, version, "createdAt", "updatedAt"
      )
      SELECT
        md5('quote-thread:' || q."rfqId" || ':' || q."vendorId" || ':' || q."craneId"),
        q."rfqId", q."vendorId", q."craneId",
        'WAITING_FOR_VENDOR'::"ThreadStatus", 0, MIN(q."createdAt"), MAX(q."updatedAt")
      FROM quotations q
      WHERE q."threadId" IS NULL
      GROUP BY q."rfqId", q."vendorId", q."craneId"
      ON CONFLICT ("rfqId", "vendorId", "craneId") DO NOTHING
    `;

    await tx.$executeRaw`
      UPDATE quotations q
      SET "threadId" = md5('quote-thread:' || q."rfqId" || ':' || q."vendorId" || ':' || q."craneId")
      WHERE q."threadId" IS NULL
    `;

    await tx.$executeRaw`
      UPDATE quotations q
      SET "isLatest" = q."version" = (
        SELECT MAX(q2."version") FROM quotations q2 WHERE q2."threadId" = q."threadId"
      )
    `;

    await tx.$executeRaw`
      UPDATE quote_threads t
      SET "status" = CASE latest."offeredBy"::text
          WHEN 'SML' THEN 'WAITING_FOR_VENDOR'
          ELSE 'WAITING_FOR_SML'
        END::"ThreadStatus"
      FROM (
        SELECT DISTINCT ON ("threadId") "threadId", "offeredBy"
        FROM quotations
        ORDER BY "threadId", "version" DESC, id
      ) latest
      WHERE latest."threadId" = t.id
        AND t.status IN ('WAITING_FOR_VENDOR'::"ThreadStatus", 'WAITING_FOR_SML'::"ThreadStatus")
    `;

    await tx.$executeRaw`
      UPDATE quote_threads t
      SET
        version = GREATEST(t.version, COALESCE(stats.version, 0)),
        "updatedAt" = COALESCE(stats."lastActivity", t."updatedAt")
      FROM (
        SELECT "threadId", MAX("version") AS version, MAX("submittedAt") AS "lastActivity"
        FROM quotations
        GROUP BY "threadId"
      ) stats
      WHERE stats."threadId" = t.id
    `;

    await tx.$executeRaw`
      UPDATE rfq_vendor_recipients
      SET "candidateSnapshot" = jsonb_build_object(
        'cranes',
        COALESCE(
          (
            SELECT jsonb_agg(jsonb_build_object('craneId', item.value ->> 'craneId'))
            FROM jsonb_array_elements("candidateSnapshot") AS item(value)
            WHERE item.value ->> 'craneId' IS NOT NULL
          ),
          '[]'::jsonb
        )
      )
      WHERE "candidateSnapshot" IS NOT NULL
        AND jsonb_typeof("candidateSnapshot") = 'array'
    `;

    await tx.$executeRaw`
      UPDATE rfq_vendor_recipients
      SET "candidateSnapshot" = jsonb_build_object(
        'cranes',
        COALESCE(
          (
            SELECT jsonb_agg(jsonb_build_object('craneId', item.value))
            FROM jsonb_array_elements_text("candidateSnapshot" -> 'craneIds') AS item(value)
          ),
          '[]'::jsonb
        )
      )
      WHERE "candidateSnapshot" IS NOT NULL
        AND jsonb_typeof("candidateSnapshot") = 'object'
        AND "candidateSnapshot" ? 'craneIds'
    `;
  });

  console.log("Backfill applied.");
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

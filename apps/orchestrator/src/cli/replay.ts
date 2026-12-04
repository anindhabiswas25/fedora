import { connect } from "@fedora/api/db";
import { replayDeadLetter } from "../events.ts";
import { redisConnection } from "../redis.ts";

/** Operator replay of a dead-lettered event: `pnpm --filter @fedora/orchestrator replay <id> "<reason>"`. */
const [id, reason] = process.argv.slice(2);
if (!id || !reason) {
  console.error('usage: replay <deadLetterId> "<reason>"');
  process.exit(2);
}
const sql = connect(process.env.DATABASE_URL ?? "", { max: 1 });
try {
  await replayDeadLetter(
    sql,
    {
      connection: redisConnection(),
      ...(process.env.QUEUE_PREFIX ? { prefix: process.env.QUEUE_PREFIX } : {}),
    },
    Number(id),
    reason,
    process.env.OPERATOR ?? process.env.USER ?? "operator",
  );
  console.log(`replayed dead letter ${id}`);
} finally {
  await sql.end({ timeout: 5 });
}

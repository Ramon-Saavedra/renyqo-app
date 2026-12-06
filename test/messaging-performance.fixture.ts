import { performance } from 'node:perf_hooks';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Pool, PoolClient } from 'pg';
import type { MessagingFixture } from './messaging.fixture';

export const milliseconds = async <T>(run: () => Promise<T>) => {
  const start = performance.now();
  const value = await run();
  return { ms: performance.now() - start, value };
};
export async function samples(run: () => Promise<unknown>, count = 5) {
  const ms: number[] = [];
  for (let i = 0; i < count; i++) ms.push((await milliseconds(run)).ms);
  const sorted = [...ms].sort((a, b) => a - b);
  return {
    firstAccessMs: ms[0],
    subsequentMs: ms.slice(1),
    medianMs: sorted[Math.floor(ms.length / 2)],
    maxMs: Math.max(...ms),
  };
}
// Count actual pg driver calls, including transaction/context SQL, not ORM methods.
export class RuntimeQueryCounter {
  count = 0;
  private readonly originals = new Map<PoolClient, PoolClient['query']>();
  private readonly acquire = (client: PoolClient) => {
    if (this.originals.has(client)) return;
    const original = client.query.bind(client);
    this.originals.set(client, original);
    const invoke = original.bind(client) as (...args: unknown[]) => unknown;
    client.query = ((...args: unknown[]) => {
      this.count++;
      return invoke(...args);
    }) as PoolClient['query'];
  };
  constructor(private readonly pool: Pool) {
    pool.on('acquire', this.acquire);
  }
  async measure<T>(run: () => Promise<T>) {
    const before = this.count;
    const measured = await milliseconds(run);
    return { ...measured, queries: this.count - before };
  }
  stop() {
    this.pool.off('acquire', this.acquire);
    for (const [client, original] of this.originals) client.query = original;
  }
}
export function savePerformance(measurements: unknown[]) {
  const target =
    process.env['MESSAGING_PERF_REPORT'] ??
    `.tmp/validation/messaging-read-${process.pid}-${Date.now()}.json`;
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(
    target,
    JSON.stringify(
      { capturedAt: new Date().toISOString(), measurements },
      null,
      2,
    ),
    { flag: 'wx' },
  );
}
export async function counterPlans(
  f: MessagingFixture,
  workspace: string,
  conversation: string,
  member: string,
) {
  return f.db.applicationSql(workspace, async (c) => {
    const plans = [];
    for (const predicate of [
      'read_at IS NULL',
      `read_at IS NOT NULL AND sequence>COALESCE((SELECT through_sequence FROM conversation_member_read_states WHERE conversation_id=$1 AND membership_id=$2),0)`,
    ]) {
      const { rows } = await c.query(
        `EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT count(*) FROM application_messages WHERE conversation_id=$1 AND sender_type='applicant' AND ${predicate}`,
        predicate.includes('$2') ? [conversation, member] : [conversation],
      );
      plans.push(rows);
    }
    return plans;
  });
}

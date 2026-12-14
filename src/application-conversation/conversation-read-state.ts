import type { Prisma } from '../generated/prisma/client';

export type ProviderReadProgress = {
  pendingPersonalReviewCount: number;
  personalThroughSequence: number | null;
};

export type ProviderReadAcknowledgement = {
  personalProgressed: boolean;
  markedCount: number;
  personalThroughSequence: number;
  personalAcknowledgedCount: number;
};

export async function providerReadProgress(
  tx: Prisma.TransactionClient,
  conversationId: string,
  membershipId: string,
): Promise<ProviderReadProgress> {
  const [row] = await tx.$queryRaw<
    {
      pending_personal_review_count: number;
      personal_through_sequence: number | null;
    }[]
  >`
    SELECT
      (SELECT count(*)::int FROM application_messages
        WHERE conversation_id=${conversationId}::uuid
          AND sender_type='applicant' AND read_at IS NOT NULL
          AND sequence>COALESCE((
            SELECT through_sequence FROM conversation_member_read_states
            WHERE conversation_id=${conversationId}::uuid
              AND membership_id=${membershipId}::uuid),0))
        AS pending_personal_review_count,
      (SELECT through_sequence FROM conversation_member_read_states
        WHERE conversation_id=${conversationId}::uuid
          AND membership_id=${membershipId}::uuid) AS personal_through_sequence`;
  return {
    pendingPersonalReviewCount: Number(row?.pending_personal_review_count ?? 0),
    personalThroughSequence:
      row?.personal_through_sequence == null
        ? null
        : Number(row.personal_through_sequence),
  };
}

export async function acknowledgeProviderMessages(
  tx: Prisma.TransactionClient,
  conversationId: string,
  membershipId: string,
  throughSequence: number,
): Promise<ProviderReadAcknowledgement> {
  const [row] = await tx.$queryRaw<
    {
      marked_count: number;
      personal_through_sequence: number;
      personal_acknowledged_count: number;
      personal_progressed: boolean;
    }[]
  >`
    WITH previous AS (
      SELECT COALESCE((
        SELECT through_sequence FROM conversation_member_read_states
        WHERE conversation_id=${conversationId}::uuid
          AND membership_id=${membershipId}::uuid),0) AS through_sequence
    ), acked AS (
      UPDATE application_messages
      SET read_at=clock_timestamp(),
          first_reader_membership_id=${membershipId}::uuid
      WHERE conversation_id=${conversationId}::uuid
        AND sender_type='applicant' AND read_at IS NULL
        AND sequence<=${throughSequence}
      RETURNING 1
    ), progressed AS (
      INSERT INTO conversation_member_read_states
        (conversation_id,membership_id,through_sequence)
      SELECT ${conversationId}::uuid,${membershipId}::uuid,${throughSequence}
      FROM previous WHERE ${throughSequence}>through_sequence
      ON CONFLICT (conversation_id,membership_id)
      DO UPDATE SET through_sequence=EXCLUDED.through_sequence
      WHERE conversation_member_read_states.through_sequence<EXCLUDED.through_sequence
      RETURNING through_sequence
    ), covered AS (
      SELECT count(*)::int AS personal_acknowledged_count
      FROM application_messages, previous
      WHERE conversation_id=${conversationId}::uuid
        AND sender_type='applicant'
        AND sequence>previous.through_sequence
        AND sequence<=${throughSequence}
        AND ${throughSequence}>previous.through_sequence
    )
    SELECT
      EXISTS(SELECT FROM progressed) AS personal_progressed,
      (SELECT count(*)::int FROM acked) AS marked_count,
      GREATEST((SELECT through_sequence FROM previous),${throughSequence})
        AS personal_through_sequence,
      (SELECT personal_acknowledged_count FROM covered)
        AS personal_acknowledged_count`;
  if (!row) throw new Error('Provider read acknowledgement returned no result');
  return {
    personalProgressed: row.personal_progressed,
    markedCount: Number(row.marked_count),
    personalThroughSequence: Number(row.personal_through_sequence),
    personalAcknowledgedCount: Number(row.personal_acknowledged_count),
  };
}

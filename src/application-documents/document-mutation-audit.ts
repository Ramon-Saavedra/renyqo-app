import type { Prisma } from '../generated/prisma/client';
import type { LifecycleActor } from '../audit/domain/lifecycle-action';
import { auditFailure } from '../audit/observability/audit-failure';
import { AuditSignals } from '../audit/observability/audit-signals';
import type { ProviderOperation } from '../provider-authorization/operations/provider-operation';

const mutations: readonly ProviderOperation[] = [
  'document.request',
  'document.cancel',
  'document.replace',
  'document.review',
  'verification.decide',
  'verification.subject.write',
];
export const auditsDocumentMutation = (operation: ProviderOperation) =>
  mutations.includes(operation);

// Joins the existing authorized transaction; SQL consumes only fresh, private
// document/verification provenance. Domain histories and receipts own replay.
export async function withDocumentMutationAudit<T>(
  tx: Prisma.TransactionClient,
  actor: Exclude<LifecycleActor, { kind: 'SYSTEM' }>,
  applicationId: string,
  commandId: string,
  work: () => Promise<T>,
) {
  const result = await work();
  const principal = actor.kind === 'MEMBER' ? actor.context : actor.authority;
  if (principal.mode !== 'SESSION_BOUND') {
    await tx.$executeRaw`SELECT reject_required_audit()`;
    throw new Error('Document session authority required');
  }
  try {
    await tx.$executeRaw`SELECT flush_document_human_effects(
    ${principal.userId}::uuid,${principal.authVersion},${principal.sessionId},
    ${actor.kind === 'MEMBER' ? actor.context.membershipId : null}::uuid,
    ${actor.kind === 'MEMBER' ? actor.context.membershipRevision : null}::integer,
    ${applicationId}::uuid,${commandId}::uuid)`;
    await tx.$executeRaw`SELECT assert_audit_execution_complete()`;
  } catch (error) {
    new AuditSignals().report('AUDIT_APPEND_FAILED');
    throw auditFailure('Required document audit failed', error);
  }
  return result;
}

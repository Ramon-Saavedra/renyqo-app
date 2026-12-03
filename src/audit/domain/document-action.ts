// SQL derives these actions and payloads from canonical document/verification
// evidence. They are readable ledger actions, never foundation-writer inputs.
export const DOCUMENT_AUDIT_ACTIONS = [
  'verification.subject.created',
  'verification.requirement.requested',
  'verification.requirement.cancelled',
  'verification.requirement.superseded',
  'verification.decision.recorded',
  'document.upload.started',
  'document.upload.attached',
  'document.upload.failed',
  'document.processing.available',
  'document.processing.failed',
  'document.reviewed',
  'document.download.authorized',
] as const;
export type DocumentAuditAction = (typeof DOCUMENT_AUDIT_ACTIONS)[number];

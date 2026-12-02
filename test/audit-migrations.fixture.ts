export const auditMigrations = [
  '20261121100000_audit_event_storage',
  '20261121101000_audit_event_protection',
  '20261121102000_audit_event_append',
];

export const auditContextMigrations = [
  '20261121110000_audit_execution_storage',
  '20261121111000_audit_execution_primitives',
  '20261121112000_audit_human_context',
  '20261121113000_audit_bound_append',
  '20261121114000_audit_owner_query',
];

export const auditDomainMigrations = [
  '20261121120000_audit_domain_catalog',
  '20261121121000_audit_domain_commands',
  '20261121122000_audit_invitation_evidence',
  '20261121123000_audit_portfolio_evidence',
  '20261121124000_audit_domain_append',
  '20261121125000_audit_invitation_admission',
];

export const auditLifecycleMigrations = [
  '20261121130000_audit_lifecycle_contracts',
  '20261121131000_audit_lifecycle_execution',
  '20261121132000_audit_lifecycle_evidence',
  '20261121133000_audit_lifecycle_access',
];

export const auditVerificationMigrations = [
  '20261201100000_audit_document_contracts',
  '20261201100500_audit_document_evidence',
  '20261201101000_audit_verification_document_execution',
  '20261201103000_audit_privacy_foundations',
];

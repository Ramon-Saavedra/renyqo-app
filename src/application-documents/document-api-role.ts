import type { Prisma } from '../generated/prisma/client';

export async function assertDocumentApiRole(db: Prisma.TransactionClient) {
  const [row] = await db.$queryRaw<{ safe: boolean }[]>`
    SELECT count(*)=9 AND bool_and(c.relrowsecurity AND c.relforcerowsecurity
      AND NOT pg_has_role(current_user,c.relowner,'MEMBER'))
      AND NOT pg_has_role(current_user,'renyqo_document_worker','MEMBER')
      AND NOT has_function_privilege(current_user,'resolve_document_worker_route(uuid)','EXECUTE')
      AND NOT has_function_privilege(current_user,'document_worker_files(text)','EXECUTE')
      AND NOT has_function_privilege(current_user,'finalize_document_worker_file(uuid,text,text,text,text)','EXECUTE')
      AND has_function_privilege(current_user,'flush_document_human_effects(uuid,integer,text,uuid,integer,uuid,uuid)','EXECUTE')
      AND has_function_privilege(current_user,'audit_document_download_human(uuid,integer,text,uuid,integer,uuid,uuid,text,uuid)','EXECUTE')
      AND NOT EXISTS(SELECT FROM pg_class p JOIN pg_namespace n ON n.oid=p.relnamespace
        WHERE n.nspname=current_schema() AND p.relname IN('audit_document_effects',
          'audit_pseudonymization_directives','audit_legal_hold_directives','audit_retention_directives')
        AND (has_table_privilege(current_user,p.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
          OR has_any_column_privilege(current_user,p.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
      AND (SELECT count(*)=12 AND bool_and(NOT EXISTS(
        SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee=0 AND a.privilege_type='EXECUTE'))
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname=current_schema() AND p.proname IN('capture_document_audit_effect',
          'cleanup_document_audit_effect','append_document_effect','flush_document_human_effects',
          'audit_document_download','audit_document_download_human','resolve_document_worker_route',
          'document_worker_files','document_worker_file_snapshot','finalize_document_worker_file',
          'guard_document_api_authority','audit_pre_document_command_valid')) AS safe
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=current_schema() AND c.relname IN('application_document_requests',
      'application_document_files','application_verification_subjects','verification_decisions',
      'verification_command_receipts','audit_document_effects','audit_pseudonymization_directives',
      'audit_legal_hold_directives','audit_retention_directives')`;
  if (!row?.safe) throw new Error('Unsafe document API database authority');
}

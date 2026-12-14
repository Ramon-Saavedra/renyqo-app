import type { Prisma } from '../generated/prisma/client';
import { assertProviderDeliveryRuntime } from '../provider-delivery/provider-delivery-runtime-verifier';
import { assertRestrictedWorkspaceRuntime } from './runtime-role-verifier';
import grantMatrix from './application-runtime-grants.json';
import { assertAuditRuntime } from '../audit/persistence/audit-runtime-verifier';
import { assertDocumentApiRole } from '../application-documents/document-api-role';
import { assertMessagingRuntime } from '../application-conversation/messaging-runtime-verifier';

// Activated only by the coordinated 4.5.5 operational Listing cutover. Unlike
// the workspace-only login, this login must also support existing app modules.
export async function assertApplicationRuntime(
  db: Prisma.TransactionClient,
  expectedSchema?: string,
) {
  await assertRestrictedWorkspaceRuntime(db);
  const [row] = await db.$queryRaw<{ safe: boolean }[]>`
    SELECT current_user=session_user
      AND pg_has_role(current_user,'renyqo_application_runtime','USAGE')
      AND pg_has_role(current_user,'renyqo_workspace_runtime','USAGE')
      AND NOT EXISTS(SELECT FROM pg_auth_members e JOIN pg_roles m ON m.oid=e.member
        WHERE e.admin_option AND m.rolname IN(current_user,'renyqo_application_runtime','renyqo_workspace_runtime'))
      AND NOT pg_has_role(current_user,'renyqo_applicant_listing_resolver','MEMBER')
      AND (SELECT count(*)=3 AND bool_and(c.relrowsecurity AND c.relforcerowsecurity
        AND NOT pg_has_role(current_user,c.relowner,'MEMBER')
        AND NOT has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER,REFERENCES'))
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema()
        AND c.relname IN('listings','listing_assignment_transitions','listing_transfer_requests'))
      AND NOT has_table_privilege(current_user,'public_listing_projections','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
      AND has_table_privilege(current_user,'users','SELECT')
      AND has_table_privilege(current_user,'users','INSERT')
      AND has_table_privilege(current_user,'users','UPDATE')
      AND has_table_privilege(current_user,'user_sessions','SELECT')
      AND has_table_privilege(current_user,'user_sessions','INSERT')
      AND has_table_privilege(current_user,'user_sessions','UPDATE')
      AND has_table_privilege(current_user,'user_sessions','DELETE')
      AND has_table_privilege(current_user,'session_auth_grants','SELECT')
      AND has_table_privilege(current_user,'session_auth_grants','INSERT')
      AND has_table_privilege(current_user,'session_auth_grants','DELETE')
      AND has_table_privilege(current_user,'outbox_events','SELECT')
      AND has_table_privilege(current_user,'outbox_events','INSERT')
      AND has_table_privilege(current_user,'outbox_events','UPDATE')
      AND has_table_privilege(current_user,'outbox_events','DELETE')
      AND has_table_privilege(current_user,'application_document_files','SELECT')
      AND has_table_privilege(current_user,'application_document_files','INSERT')
      AND has_table_privilege(current_user,'application_document_files','UPDATE') AS safe`;
  if (!row?.safe)
    throw new Error(
      'Application runtime credential is not ready for Listing cutover',
    );
  const tables: string[] = [];
  const privileges: string[] = [];
  for (const [permissions, relations] of Object.entries(grantMatrix))
    for (const relation of relations)
      for (const permission of permissions.split(',')) {
        tables.push(relation);
        privileges.push(permission);
      }
  const [grants] = await db.$queryRaw<{ safe: boolean }[]>`
    SELECT bool_and(has_table_privilege(current_user,format('%I.%I',current_schema(),expected.relation),expected.privilege))
      AND (${expectedSchema ?? null}::text IS NULL OR current_schema()=${expectedSchema ?? null}::text)
      AND NOT has_database_privilege(current_user,current_database(),'CREATE')
      AND NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname=current_schema() AND pg_has_role(current_user,c.relowner,'MEMBER'))
      AND NOT has_table_privilege(current_user,'listing_tenant_routes','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
      AND NOT EXISTS(SELECT FROM pg_roles p WHERE p.rolname NOT IN(current_user,'renyqo_application_runtime','renyqo_workspace_runtime')
        AND pg_has_role(current_user,p.oid,'MEMBER'))
      AND (pg_get_serial_sequence('applications','queue_order') IS NULL OR
        has_sequence_privilege(current_user,pg_get_serial_sequence('applications','queue_order'),'USAGE'))
      AND (pg_get_serial_sequence('application_consideration_positions','position') IS NULL OR
        has_sequence_privilege(current_user,pg_get_serial_sequence('application_consideration_positions','position'),'USAGE')) AS safe
    FROM unnest(${tables}::text[],${privileges}::text[]) AS expected(relation,privilege)`;
  if (!grants?.safe)
    throw new Error(
      'Application runtime required privileges are missing or excessive',
    );
  const [entitlements] = await db.$queryRaw<{ safe: boolean }[]>`
    SELECT count(*)=3 AND bool_and(c.relrowsecurity AND c.relforcerowsecurity
      AND NOT pg_has_role(current_user,c.relowner,'MEMBER')
      AND has_table_privilege(current_user,c.oid,'SELECT')
      AND NOT has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER'))
      AND NOT has_table_privilege(current_user,'plan_versions','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
      AND has_table_privilege(current_user,'plan_versions','SELECT')
      AND has_table_privilege(current_user,'workspace_plan_assignments','INSERT')
      AND has_table_privilege(current_user,'workspace_plan_assignments','UPDATE')
      AND has_table_privilege(current_user,'workspace_seat_reservations','INSERT')
      AND has_table_privilege(current_user,'workspace_seat_reservations','UPDATE')
      AND NOT has_table_privilege(current_user,'workspace_plan_changes','INSERT,UPDATE') AS safe
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema()
      AND c.relname IN('workspace_plan_assignments','workspace_plan_changes','workspace_seat_reservations')`;
  if (!entitlements?.safe)
    throw new Error('Application entitlement runtime boundary is unsafe');
  const [invitations] = await db.$queryRaw<{ safe: boolean }[]>`
    SELECT count(*)=2 AND bool_and(c.relrowsecurity AND c.relforcerowsecurity
      AND NOT pg_has_role(current_user,c.relowner,'MEMBER')
      AND has_table_privilege(current_user,c.oid,'SELECT')
      AND has_table_privilege(current_user,c.oid,'INSERT')
      AND NOT has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER'))
      AND has_table_privilege(current_user,'workspace_invitations','UPDATE')
      AND NOT has_table_privilege(current_user,'workspace_invitation_commands','UPDATE')
      AND has_function_privilege(current_user,'lookup_workspace_invitation(text,uuid,text,integer)','EXECUTE')
      AND has_function_privilege(current_user,'admit_workspace_invitation(uuid,uuid,text,uuid,uuid)','EXECUTE')
      AND has_function_privilege(current_user,'build_member_actor_snapshot(uuid,uuid,uuid)','EXECUTE')
      AND has_column_privilege(current_user,'application_activities','actor_snapshot','SELECT') AS safe
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema()
      AND c.relname IN('workspace_invitations','workspace_invitation_commands')`;
  if (!invitations?.safe)
    throw new Error('Application invitation runtime boundary is unsafe');
  await assertAuditRuntime(db);
  await assertDocumentApiRole(db);
  await assertMessagingRuntime(db);
  await assertProviderDeliveryRuntime(db);
}

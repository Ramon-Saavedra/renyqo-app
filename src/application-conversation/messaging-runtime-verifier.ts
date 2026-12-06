import type { Prisma } from '../generated/prisma/client';

export async function assertMessagingRuntime(db: Prisma.TransactionClient) {
  const [row] = await db.$queryRaw<{ safe: boolean }[]>`
    SELECT count(*)=3 AND bool_and(c.relrowsecurity AND c.relforcerowsecurity
      AND NOT pg_has_role(current_user,c.relowner,'MEMBER')
      AND has_table_privilege(current_user,c.oid,'SELECT')
      AND has_table_privilege(current_user,c.oid,'INSERT')
      AND has_table_privilege(current_user,c.oid,'UPDATE')
      AND NOT has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER,REFERENCES'))
      AND has_function_privilege(current_user,'resolve_conversation_delivery(uuid,uuid,uuid,text)','EXECUTE')
      AND NOT EXISTS(SELECT FROM pg_proc p, LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
        WHERE p.oid='resolve_conversation_delivery(uuid,uuid,uuid,text)'::regprocedure AND acl.grantee=0 AND acl.privilege_type='EXECUTE')
      AND NOT has_function_privilege(current_user,'guard_message_sender()','EXECUTE')
      AND NOT has_function_privilege(current_user,'guard_conversation_identity()','EXECUTE')
      AND NOT has_function_privilege(current_user,'guard_member_read_state()','EXECUTE')
      AND NOT has_function_privilege(current_user,'guard_member_read_sequence()','EXECUTE')
      AND NOT has_function_privilege(current_user,'guard_first_reader_evidence()','EXECUTE')
      AND EXISTS(SELECT FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
        JOIN pg_roles r ON r.oid=p.proowner
        WHERE t.tgrelid='application_messages'::regclass
          AND t.tgname='message_first_reader_evidence' AND t.tgenabled='O'
          AND t.tgoldtable='old_messages' AND t.tgnewtable='new_messages'
          AND p.prosecdef AND r.rolname='renyqo_workspace_invariants'
          AND NOT(r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
          AND p.proconfig @> ARRAY['search_path=pg_catalog, '||quote_ident(current_schema())||', pg_temp'])
      AND (SELECT p.prosecdef AND p.proowner=r.oid AND NOT(r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
        AND p.proconfig @> ARRAY['search_path=pg_catalog, '||quote_ident(current_schema())||', pg_temp']
        FROM pg_proc p JOIN pg_roles r ON r.rolname='renyqo_applicant_listing_resolver'
        WHERE p.oid='resolve_conversation_delivery(uuid,uuid,uuid,text)'::regprocedure) AS safe
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=current_schema() AND c.relname IN('application_conversations','application_messages','conversation_member_read_states')`;
  if (!row?.safe) throw new Error('Messaging runtime privileges are unsafe');
}

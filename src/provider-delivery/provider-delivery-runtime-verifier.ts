import type { Prisma } from '../generated/prisma/client';

export async function assertProviderDeliveryRuntime(
  db: Prisma.TransactionClient,
) {
  const [row] = await db.$queryRaw<{ safe: boolean }[]>`
    SELECT count(*)=2 AND bool_and(p.prosecdef
      AND has_function_privilege(current_user,p.oid,'EXECUTE')
      AND r.rolname='renyqo_applicant_listing_resolver'
      AND NOT(r.rolcanlogin OR r.rolsuper OR r.rolbypassrls)
      AND p.proconfig @> ARRAY['search_path=pg_catalog, '||quote_ident(current_schema())||', pg_temp']
      AND NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE a.grantee=0 AND a.privilege_type='EXECUTE'))
      AND EXISTS(SELECT FROM pg_trigger t WHERE t.tgrelid='notifications'::regclass
        AND t.tgname='notification_context' AND t.tgenabled='O')
      AND NOT has_function_privilege(current_user,'guard_notification_context()','EXECUTE') AS safe
    FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid IN('resolve_provider_delivery(uuid,uuid,text,uuid)'::regprocedure,
      'resolve_provider_socket_memberships(jsonb)'::regprocedure)`;
  if (!row?.safe)
    throw new Error('Provider delivery runtime privileges are unsafe');
}

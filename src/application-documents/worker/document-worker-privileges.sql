-- Shared by provisioning and startup. $1 is the physical login, $2 its schema.
-- System routines retain PostgreSQL's normal grants. Application
-- authority is restricted to the three closed commands, even across schemas.
WITH login AS (SELECT * FROM pg_roles WHERE rolname=$1),
worker AS (SELECT * FROM pg_roles WHERE rolname='renyqo_document_worker'),
application_schemas AS (
 SELECT n.* FROM pg_namespace n WHERE n.nspname<>'information_schema'
 AND n.nspname!~'^pg_'
), allowed_routines AS (
 SELECT p.oid FROM pg_proc p JOIN application_schemas n ON n.oid=p.pronamespace
 WHERE (p.prokind='f' AND p.proname='document_worker_files' AND p.proargtypes=ARRAY['text'::regtype]::oidvector
   AND p.proowner='renyqo_applicant_listing_resolver'::regrole AND p.prosecdef)
 OR (p.prokind='f' AND p.proname='finalize_document_worker_file' AND p.proargtypes=ARRAY['uuid'::regtype,'text'::regtype,'text'::regtype,'text'::regtype,'text'::regtype]::oidvector
   AND p.proowner='renyqo_workspace_invariants'::regrole AND p.prosecdef)
 OR (p.prokind='f' AND p.proname='document_worker_file_snapshot' AND p.pronargs=1
   AND p.proargtypes[0] IN(SELECT t.oid FROM pg_type t WHERE t.typnamespace=n.oid AND t.typname='application_document_files')
   AND NOT p.prosecdef)
)
SELECT login.rolcanlogin AND login.rolinherit
 AND NOT(login.rolsuper OR login.rolbypassrls OR login.rolcreaterole OR login.rolcreatedb OR login.rolreplication)
 AND pg_has_role(login.oid,worker.oid,'USAGE')
 AND NOT(worker.rolcanlogin OR worker.rolsuper OR worker.rolbypassrls OR worker.rolcreaterole OR worker.rolcreatedb OR worker.rolreplication)
 AND NOT EXISTS(SELECT FROM pg_roles r WHERE r.oid<>login.oid AND r.oid<>worker.oid AND pg_has_role(login.oid,r.oid,'MEMBER'))
 AND NOT EXISTS(SELECT FROM pg_auth_members e WHERE e.member=worker.oid OR (e.member=login.oid AND e.admin_option))
 AND NOT has_database_privilege(login.oid,current_database(),'CREATE')
 AND NOT EXISTS(SELECT FROM pg_shdepend d WHERE d.refclassid='pg_authid'::regclass
  AND d.deptype='o' AND (d.dbid=0 OR d.dbid=(SELECT oid FROM pg_database WHERE datname=current_database()))
  AND pg_has_role(login.oid,d.refobjid,'MEMBER'))
 AND has_schema_privilege(login.oid,$2,'USAGE')
 AND NOT EXISTS(SELECT FROM application_schemas n WHERE pg_has_role(login.oid,n.nspowner,'MEMBER') OR has_schema_privilege(login.oid,n.oid,'CREATE'))
 AND NOT EXISTS(
  SELECT FROM pg_class c JOIN application_schemas n ON n.oid=c.relnamespace
  WHERE pg_has_role(login.oid,c.relowner,'MEMBER')
   OR (c.relkind IN('r','p','v','m','f') AND
    (has_table_privilege(login.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_any_column_privilege(login.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
   OR (c.relkind='S' AND has_sequence_privilege(login.oid,c.oid,'USAGE,SELECT,UPDATE'))
 )
 AND NOT EXISTS(
  SELECT FROM pg_proc p JOIN application_schemas n ON n.oid=p.pronamespace
  WHERE pg_has_role(login.oid,p.proowner,'MEMBER') OR (
   p.prorettype NOT IN('trigger'::regtype,'event_trigger'::regtype)
   AND has_function_privilege(login.oid,p.oid,'EXECUTE')
   AND p.oid NOT IN(SELECT oid FROM allowed_routines)
  )
 )
 AND NOT EXISTS(
  SELECT FROM pg_proc p JOIN allowed_routines a ON a.oid=p.oid,
   LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) g
  WHERE g.grantee=0 AND g.privilege_type='EXECUTE'
 )
 AND has_function_privilege(login.oid,format('%I.document_worker_files(text)',$2),'EXECUTE')
 AND has_function_privilege(login.oid,format('%I.finalize_document_worker_file(uuid,text,text,text,text)',$2),'EXECUTE')
 AND has_function_privilege(login.oid,format('%I.document_worker_file_snapshot(%I.application_document_files)',$2,$2),'EXECUTE')
 AS safe FROM login CROSS JOIN worker;

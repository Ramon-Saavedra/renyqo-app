BEGIN;
-- Fresh deployments may not have run login provisioning yet. Establish only
-- the existing grant role here; never create a runtime LOGIN in a migration.
DO $$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='renyqo_application_runtime') THEN
    CREATE ROLE renyqo_application_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION;
  END IF;
  IF EXISTS(SELECT FROM pg_roles WHERE rolname='renyqo_application_runtime'
    AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)) THEN
    RAISE EXCEPTION 'Unsafe application grant role';
  END IF;
  IF EXISTS(SELECT FROM pg_roles p WHERE p.rolname NOT IN('renyqo_application_runtime','renyqo_workspace_runtime')
    AND pg_has_role('renyqo_application_runtime',p.oid,'MEMBER')) THEN
    RAISE EXCEPTION 'Unsafe application role graph';
  END IF;
END $$;
DO $$ DECLARE s text:=current_schema(); t text; predicate text; policy_roles text; BEGIN
  FOREACH t IN ARRAY ARRAY['application_conversations','application_messages'] LOOP
    policy_roles:='renyqo_application_runtime';
    IF t='application_conversations' THEN
      policy_roles:=policy_roles||',renyqo_workspace_invariants';
      predicate:=format('EXISTS(SELECT FROM %I.applications a JOIN %I.listings l ON l.id=a.listing_id WHERE a.id=application_id AND l.workspace_id=(SELECT %I.current_workspace_id()))',s,s,s);
    ELSE
      predicate:=format('EXISTS(SELECT FROM %I.application_conversations c WHERE c.id=conversation_id)',s);
    END IF;
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',s,t);
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY',s,t);
    EXECUTE format('ALTER TABLE %I.%I OWNER TO renyqo_workspace_owner',s,t);
    EXECUTE format('REVOKE ALL ON %I.%I FROM PUBLIC,renyqo_workspace_runtime,renyqo_application_runtime',s,t);
    EXECUTE format('CREATE POLICY messaging_tenant ON %I.%I TO %s USING(%s) WITH CHECK(%s)',s,t,policy_roles,predicate,predicate);
    EXECUTE format('CREATE POLICY messaging_tenant_fence ON %I.%I AS RESTRICTIVE TO %s USING(%s) WITH CHECK(%s)',s,t,policy_roles,predicate,predicate);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE ON %I.%I TO renyqo_application_runtime',s,t);
    IF t='application_conversations' THEN
      EXECUTE format('GRANT SELECT(id,application_id) ON %I.%I TO renyqo_workspace_invariants',s,t);
    END IF;
  END LOOP;
END $$;
COMMIT;

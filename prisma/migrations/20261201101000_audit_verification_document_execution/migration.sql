BEGIN;
DO $migration$ DECLARE s text:=current_schema(); BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='renyqo_document_worker') THEN
  CREATE ROLE renyqo_document_worker NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION;
 END IF;
 IF EXISTS(SELECT FROM pg_roles w WHERE rolname='renyqo_document_worker' AND
  (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication OR EXISTS(SELECT FROM pg_auth_members WHERE member=w.oid))) THEN
  RAISE EXCEPTION 'Unsafe document worker grant role';END IF;
 EXECUTE format('GRANT USAGE ON SCHEMA %I TO renyqo_document_worker',s);
 -- Legacy invoker helpers are API operations, not public worker capabilities.
 EXECUTE format('REVOKE EXECUTE ON FUNCTION %I.legacy_viewing_proposal_rows(uuid),%I.reconcile_legacy_viewing_workflow(uuid),%I.assert_viewing_workflow(uuid) FROM PUBLIC',s,s,s);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.legacy_viewing_proposal_rows(uuid),%I.reconcile_legacy_viewing_workflow(uuid),%I.assert_viewing_workflow(uuid) TO renyqo_workspace_runtime,renyqo_workspace_invariants',s,s,s);
 EXECUTE format('GRANT SELECT ON %I.application_document_files,%I.application_document_requests TO renyqo_applicant_listing_resolver',s,s);
 EXECUTE format('GRANT SELECT ON %I.application_document_files,%I.application_document_requests TO renyqo_workspace_invariants',s,s);
 EXECUTE format('GRANT SELECT(active_at,verification_scope_revision) ON %I.applications TO renyqo_workspace_invariants',s);
 EXECUTE format('GRANT UPDATE(id) ON %I.applications TO renyqo_workspace_invariants',s);
 EXECUTE format('GRANT UPDATE ON %I.application_document_files TO renyqo_workspace_invariants',s);
 EXECUTE format('GRANT INSERT ON %I.application_activities TO renyqo_workspace_invariants',s);
 EXECUTE format($ddl$
 CREATE FUNCTION %1$I.resolve_document_worker_route(file_id uuid) RETURNS TABLE(application_id uuid,workspace_id uuid,listing_id uuid)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
 SELECT a.id,route.workspace_id,a.listing_id FROM %1$I.application_document_files f
 JOIN %1$I.application_document_requests r ON r.id=f.request_id JOIN %1$I.applications a ON a.id=r.application_id
 JOIN %1$I.listing_tenant_routes route ON route.listing_id=a.listing_id WHERE f.id=file_id
 AND (nullif(current_setting('app.workspace_id',true),'') IS NULL OR route.workspace_id=%1$I.current_workspace_id())
 $fn$;
 CREATE FUNCTION %1$I.document_worker_files(storage_key text) RETURNS SETOF %1$I.application_document_files
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
 SELECT f.* FROM %1$I.application_document_files f WHERE
  (document_worker_files.storage_key IS NOT NULL AND f.storage_key=document_worker_files.storage_key)
  OR (document_worker_files.storage_key IS NULL AND f.recover_after<=(clock_timestamp() AT TIME ZONE 'UTC') AND (f.state='processing' OR (f.state='failed' AND f.failure_reason IN('STORAGE_FAILED','REQUIREMENT_CANCELLED','SUPERSEDED','APPLICATION_UNAVAILABLE') AND f.version_id IS NULL AND f.expires_at>(clock_timestamp() AT TIME ZONE 'UTC'))))
 ORDER BY f.recover_after,f.id LIMIT 25
 $fn$;
 -- Existing Prisma Timestamp columns encode UTC; include an explicit offset in JSON.
 CREATE FUNCTION %1$I.document_worker_file_snapshot(f %1$I.application_document_files) RETURNS jsonb
 LANGUAGE sql STABLE SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
 SELECT jsonb_build_object('id',f.id,'requestId',f.request_id,'storageKey',f.storage_key,'bucket',f.bucket,
  'versionId',f.version_id,'etag',f.etag,'checksum',f.checksum,'mimeType',f.mime_type,'size',f.size,'state',upper(f.state::text),
  'createdAt',(f.created_at AT TIME ZONE 'UTC'),'recoverAfter',(f.recover_after AT TIME ZONE 'UTC'),'expiresAt',(f.expires_at AT TIME ZONE 'UTC'),'availableAt',(f.available_at AT TIME ZONE 'UTC'),
  'reviewedAt',(f.reviewed_at AT TIME ZONE 'UTC'),'scanVerdict',f.scan_verdict,'failureReason',f.failure_reason)
 $fn$;
 CREATE FUNCTION %1$I.finalize_document_worker_file(file_id uuid,exact_version text,exact_etag text,verdict text,evidence text) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
 DECLARE route record;f %1$I.application_document_files;r %1$I.application_document_requests;reason text;
 e %1$I.audit_document_effects;context uuid;command uuid:=gen_random_uuid();app_status text;listing_status text;workspace_status text;
 BEGIN
  IF NOT pg_has_role(session_user,'renyqo_document_worker','USAGE') THEN RAISE EXCEPTION 'Worker credential required' USING ERRCODE='42501';END IF;
  IF evidence IS NOT NULL AND evidence NOT IN('CLEAN','PENDING','UNSAFE','RETRY') THEN PERFORM %1$I.reject_required_audit();END IF;
  IF verdict IS NOT NULL AND NOT (verdict IN('TAGGING_FAILED','RECOVERY_UNSAFE') OR verdict~'^(COMPLETED|FAILED|SKIPPED)/(NO_THREATS_FOUND|THREATS_FOUND|UNSUPPORTED|ACCESS_DENIED|FAILED)$') THEN PERFORM %1$I.reject_required_audit();END IF;
  IF evidence IS DISTINCT FROM 'RETRY' AND (
   ((exact_version IS NOT NULL OR exact_etag IS NOT NULL) AND
    (exact_version IS NOT NULL AND btrim(exact_version)<>'' AND exact_version<>'null' AND exact_etag IS NOT NULL AND btrim(exact_etag)<>'') IS NOT TRUE)
   OR (evidence='CLEAN' AND (exact_version IS NOT NULL AND exact_etag IS NOT NULL AND verdict='COMPLETED/NO_THREATS_FOUND') IS NOT TRUE))
   THEN RAISE EXCEPTION 'Invalid document version binding' USING ERRCODE='22023';END IF;
  SELECT * INTO route FROM %1$I.resolve_document_worker_route(file_id);IF NOT FOUND THEN RETURN;END IF;
  PERFORM set_config('app.workspace_id',route.workspace_id::text,true),set_config('app.tenant_xid',pg_current_xact_id()::text,true);
  SELECT lifecycle_status::text INTO workspace_status FROM %1$I.provider_workspaces WHERE id=route.workspace_id FOR SHARE;
  SELECT status::text INTO listing_status FROM %1$I.listings WHERE id=route.listing_id FOR UPDATE;
  SELECT status::text INTO app_status FROM %1$I.applications WHERE id=route.application_id FOR UPDATE;
  SELECT * INTO f FROM %1$I.application_document_files WHERE id=file_id FOR UPDATE;
  SELECT * INTO r FROM %1$I.application_document_requests WHERE id=f.request_id;
  IF evidence='RETRY' THEN
   UPDATE %1$I.application_document_files SET recover_after=(clock_timestamp() AT TIME ZONE 'UTC')+interval '60 seconds'
    WHERE id=f.id AND recover_after<=(clock_timestamp() AT TIME ZONE 'UTC')
     AND (state='processing' OR (state='failed' AND failure_reason IN('STORAGE_FAILED','REQUIREMENT_CANCELLED','SUPERSEDED','APPLICATION_UNAVAILABLE') AND version_id IS NULL));
   RETURN;
  END IF;
  IF f.version_id IS NOT NULL AND f.version_id IS DISTINCT FROM exact_version THEN RAISE EXCEPTION 'Document version mismatch' USING ERRCODE='22023';END IF;
  IF f.state='failed' THEN
   -- A PUT can have committed before its response was lost. Bind its version
   -- to the failed attempt without resurrecting it or changing the current file.
   IF (f.failure_reason IN('STORAGE_FAILED','REQUIREMENT_CANCELLED','SUPERSEDED','APPLICATION_UNAVAILABLE')) IS NOT TRUE OR f.version_id IS NOT NULL OR f.expires_at<=(clock_timestamp() AT TIME ZONE 'UTC')
    OR exact_version IS NULL OR exact_version='null' OR exact_etag IS NULL THEN RETURN;END IF;
   UPDATE %1$I.application_document_files SET version_id=exact_version,etag=exact_etag WHERE id=f.id;
  ELSE
  IF f.version_id IS NOT NULL AND (f.etag IS DISTINCT FROM exact_etag OR (verdict IS NOT NULL AND f.scan_verdict IS NOT NULL AND f.scan_verdict<>verdict)) THEN reason:='CONTRADICTORY_VERDICT';
  ELSIF evidence='UNSAFE' THEN reason:=CASE WHEN verdict='TAGGING_FAILED' THEN 'TAGGING_FAILED' ELSE 'SCAN_FAILED' END;
  ELSIF f.state<>'processing' THEN RETURN;
  ELSIF r.closed_at IS NOT NULL OR r.current_file_id IS DISTINCT FROM f.id THEN reason:='SUPERSEDED';
  ELSIF f.expires_at<=(clock_timestamp() AT TIME ZONE 'UTC') THEN reason:='PROCESSING_TIMEOUT';
  ELSIF (workspace_status='ACTIVE' AND app_status='active' AND listing_status IN('published','paused')) IS NOT TRUE THEN reason:='APPLICATION_UNAVAILABLE';END IF;
  IF reason IS NOT NULL THEN
   UPDATE %1$I.application_document_files SET state='failed',failure_reason=reason,scan_verdict=coalesce(verdict,scan_verdict) WHERE id=f.id;
  ELSE
   IF f.version_id IS NULL AND exact_version IS NOT NULL AND exact_version<>'null' AND exact_etag IS NOT NULL THEN
    UPDATE %1$I.application_document_files SET version_id=exact_version,etag=exact_etag WHERE id=f.id;
   END IF;
   IF evidence='CLEAN' AND verdict='COMPLETED/NO_THREATS_FOUND' AND exact_version IS NOT NULL THEN
    IF NOT EXISTS(SELECT FROM %1$I.application_document_files WHERE id=f.id AND version_id=exact_version AND etag=exact_etag)
     THEN RAISE EXCEPTION 'Document binding not persisted' USING ERRCODE='22023';END IF;
    UPDATE %1$I.application_document_files SET state='available',available_at=(clock_timestamp() AT TIME ZONE 'UTC'),scan_verdict=verdict WHERE id=f.id;
    INSERT INTO %1$I.application_activities(id,application_id,type,actor_type,visibility,payload)
    VALUES(gen_random_uuid(),r.application_id,'document_uploaded','applicant','both',jsonb_build_object('requestId',r.id,'documentType',upper(r.type::text)));
   ELSE UPDATE %1$I.application_document_files SET scan_verdict=coalesce(verdict,scan_verdict),recover_after=(clock_timestamp() AT TIME ZONE 'UTC')+interval '60 seconds' WHERE id=f.id;END IF;
  END IF;
  END IF;
  FOR e IN SELECT * FROM %1$I.audit_document_effects WHERE transaction_id=pg_current_xact_id()::text AND resource_id=f.id ORDER BY occurred_at,id LOOP
   context:=%1$I.create_audit_execution(route.workspace_id,'SYSTEM',NULL,NULL,'DOCUMENT_PROCESSING',NULL,'DOMAIN_WORKER',
    jsonb_build_object('commandId',command,'correlationId',command,'commandScope','document.lifecycle','requiredEffects',jsonb_build_array('document.effect:'||e.id::text)));
   PERFORM %1$I.append_document_effect(context,e.id);PERFORM %1$I.close_audit_execution(context);
  END LOOP;
 END $fn$;
 $ddl$,s);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.current_workspace_id(),%I.workspace_context_uuid(text) TO renyqo_applicant_listing_resolver',s,s);
 EXECUTE format('ALTER FUNCTION %I.resolve_document_worker_route(uuid) OWNER TO renyqo_applicant_listing_resolver',s);
 EXECUTE format('ALTER FUNCTION %I.document_worker_files(text) OWNER TO renyqo_applicant_listing_resolver',s);
 EXECUTE format('ALTER FUNCTION %I.finalize_document_worker_file(uuid,text,text,text,text) OWNER TO renyqo_workspace_invariants',s);
 EXECUTE format('REVOKE ALL ON FUNCTION %I.resolve_document_worker_route(uuid),%I.document_worker_files(text),%I.document_worker_file_snapshot(%I.application_document_files),%I.finalize_document_worker_file(uuid,text,text,text,text) FROM PUBLIC,renyqo_workspace_runtime',s,s,s,s,s);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.resolve_document_worker_route(uuid) TO renyqo_workspace_invariants',s);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.document_worker_files(text),%I.document_worker_file_snapshot(%I.application_document_files),%I.finalize_document_worker_file(uuid,text,text,text,text) TO renyqo_document_worker',s,s,s,s);
END $migration$;


DO $migration$ DECLARE s text:=current_schema(); BEGIN
 EXECUTE format($ddl$
 CREATE FUNCTION %1$I.guard_document_api_authority() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
 BEGIN
  IF EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolsuper) OR NOT pg_has_role(session_user,'renyqo_workspace_runtime','MEMBER') THEN RETURN NEW;END IF;
  IF TG_OP='INSERT' THEN
   IF NEW.state IS DISTINCT FROM 'processing' OR NEW.available_at IS NOT NULL OR NEW.scan_verdict IS NOT NULL OR NEW.version_id IS NOT NULL OR NEW.etag IS NOT NULL OR NEW.reviewed_at IS NOT NULL OR NEW.failure_reason IS NOT NULL THEN RAISE EXCEPTION 'Worker-only processing fields' USING ERRCODE='42501';END IF;
  ELSE
   IF (NEW.id,NEW.request_id,NEW.storage_key,NEW.bucket,NEW.checksum,NEW.mime_type,NEW.size,NEW.created_at,NEW.recover_after,NEW.expires_at,NEW.available_at,NEW.scan_verdict)
    IS DISTINCT FROM (OLD.id,OLD.request_id,OLD.storage_key,OLD.bucket,OLD.checksum,OLD.mime_type,OLD.size,OLD.created_at,OLD.recover_after,OLD.expires_at,OLD.available_at,OLD.scan_verdict)
    THEN RAISE EXCEPTION 'Worker-only processing fields' USING ERRCODE='42501';END IF;
   IF (NEW.version_id,NEW.etag) IS DISTINCT FROM (OLD.version_id,OLD.etag) AND
    (OLD.version_id IS NOT NULL OR OLD.state<>'processing' OR NEW.version_id IS NULL OR NEW.etag IS NULL OR btrim(NEW.version_id)='' OR NEW.version_id='null' OR btrim(NEW.etag)='') THEN RAISE EXCEPTION 'Immutable document version' USING ERRCODE='42501';END IF;
   IF NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at AND (OLD.reviewed_at IS NULL AND NEW.reviewed_at IS NOT NULL AND OLD.state='available') IS NOT TRUE
    THEN RAISE EXCEPTION 'Immutable document acknowledgement' USING ERRCODE='42501';END IF;
   IF (NEW.state,NEW.failure_reason) IS DISTINCT FROM (OLD.state,OLD.failure_reason) AND (
    OLD.state='processing' AND NEW.state='failed' AND (NEW.failure_reason='STORAGE_FAILED' OR
     (NEW.failure_reason='REQUIREMENT_CANCELLED' AND EXISTS(SELECT FROM %1$I.application_document_requests WHERE id=NEW.request_id AND closed_at IS NOT NULL)))) IS NOT TRUE
    THEN RAISE EXCEPTION 'Worker-only finalization' USING ERRCODE='42501';END IF;
  END IF;
  RETURN NEW;
 END $fn$;
 $ddl$,s);
 EXECUTE format('REVOKE ALL ON FUNCTION %I.guard_document_api_authority() FROM PUBLIC,renyqo_workspace_runtime,renyqo_document_worker',s);
 EXECUTE format('CREATE TRIGGER document_api_authority BEFORE INSERT OR UPDATE ON %I.application_document_files FOR EACH ROW EXECUTE FUNCTION %I.guard_document_api_authority()',s,s);
END $migration$;
-- Activate tenant policies atomically with worker commands and grants.
DO $migration$ DECLARE s text:=current_schema();t text;predicate text; BEGIN
 FOREACH t IN ARRAY ARRAY['application_document_requests','application_document_files','application_verification_subjects','verification_decisions','verification_command_receipts'] LOOP
  IF t='application_document_files' THEN
   predicate:=format('EXISTS(SELECT FROM %1$I.application_document_requests r JOIN %1$I.applications a ON a.id=r.application_id JOIN %1$I.listings l ON l.id=a.listing_id WHERE r.id=request_id AND l.workspace_id=%1$I.current_workspace_id())',s);
  ELSE
   predicate:=format('EXISTS(SELECT FROM %1$I.applications a JOIN %1$I.listings l ON l.id=a.listing_id WHERE a.id=application_id AND l.workspace_id=%1$I.current_workspace_id())',s);
  END IF;
  EXECUTE format('ALTER TABLE %I.%I OWNER TO renyqo_workspace_owner',s,t);
  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',s,t);
  EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY',s,t);
  EXECUTE format('CREATE POLICY document_tenant ON %I.%I TO renyqo_workspace_runtime,renyqo_workspace_invariants USING(%s) WITH CHECK(%s)',s,t,predicate,predicate);
  EXECUTE format('CREATE POLICY document_tenant_fence ON %I.%I AS RESTRICTIVE TO renyqo_workspace_runtime,renyqo_workspace_invariants USING(%s) WITH CHECK(%s)',s,t,predicate,predicate);
 END LOOP;
 -- Only closed, worker-exclusive functions use this private resolver role.
 EXECUTE format('CREATE POLICY document_worker_lookup ON %I.application_document_files FOR SELECT TO renyqo_applicant_listing_resolver USING(true)',s);
 EXECUTE format('CREATE POLICY document_worker_lookup ON %I.application_document_requests FOR SELECT TO renyqo_applicant_listing_resolver USING(true)',s);
END $migration$;
COMMIT;

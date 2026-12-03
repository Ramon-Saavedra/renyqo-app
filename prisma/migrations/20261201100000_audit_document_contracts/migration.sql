BEGIN;
DO $migration$ DECLARE s text:=current_schema(); prior text; BEGIN
 SELECT pg_get_expr(conbin,conrelid) INTO prior FROM pg_constraint WHERE conrelid='audit_events'::regclass AND conname='audit_event_action_version';
 ALTER TABLE audit_events DROP CONSTRAINT audit_event_action_version;
 EXECUTE format('ALTER TABLE %I.audit_events ADD CONSTRAINT audit_event_action_version CHECK(((%s) OR (schema_version=1 AND action IN(''verification.subject.created'',''verification.requirement.requested'',''verification.requirement.cancelled'',''verification.requirement.superseded'',''verification.decision.recorded'',''document.upload.failed'',''document.upload.started'',''document.upload.attached'',''document.processing.available'',''document.processing.failed'',''document.reviewed'',''document.download.authorized''))) IS TRUE)',s,prior);
 SELECT pg_get_expr(conbin,conrelid) INTO prior FROM pg_constraint WHERE conrelid='audit_events'::regclass AND conname='audit_event_foundation';
 ALTER TABLE audit_events DROP CONSTRAINT audit_event_foundation;
 EXECUTE format('ALTER TABLE %I.audit_events ADD CONSTRAINT audit_event_foundation CHECK(((%s) OR (command_scope=''document.lifecycle'' AND actor_identity_id IS NOT NULL AND resource_type IN(''DOCUMENT'',''VERIFICATION_REQUIREMENT'',''VERIFICATION_SUBJECT'',''VERIFICATION_DECISION'') AND listing_id IS NOT NULL AND source_evidence_type=''DOCUMENT_EFFECT'' AND source_evidence_id IS NOT NULL AND effect_key ~ ''^document.effect:[0-9a-f-]{36}$'')) IS TRUE)',s,prior);
 SELECT pg_get_expr(conbin,conrelid) INTO prior FROM pg_constraint WHERE conrelid='audit_events'::regclass AND conname='audit_event_actor';
 ALTER TABLE audit_events DROP CONSTRAINT audit_event_actor;
 EXECUTE format('ALTER TABLE %I.audit_events ADD CONSTRAINT audit_event_actor CHECK(((%s) OR (actor_kind=''SYSTEM'' AND actor_user_id IS NULL AND actor_membership_id IS NULL AND system_purpose=''DOCUMENT_PROCESSING'')) IS TRUE)',s,prior);
 SELECT pg_get_expr(conbin,conrelid) INTO prior FROM pg_constraint WHERE conrelid='audit_events'::regclass AND conname='audit_event_payload';
 ALTER TABLE audit_events DROP CONSTRAINT audit_event_payload;
 EXECUTE format($ddl$ALTER TABLE %I.audit_events ADD CONSTRAINT audit_event_payload CHECK(((%s) OR (
  command_scope='document.lifecycle' AND metadata='{}'::jsonb AND jsonb_typeof(changes)='object' AND octet_length(changes::text)<=2048
  AND changes ?& ARRAY['applicationId','previousState','newState']
  AND (changes-ARRAY['applicationId','previousState','newState','requestId','evidenceFileId','previousDecisionId','versionId'])='{}'::jsonb
  AND (changes->>'applicationId')~'^[0-9a-f-]{36}$'
  AND (changes->'previousState'='null'::jsonb OR changes->>'previousState' IN('OPEN','PROCESSING','AVAILABLE','FAILED'))
  AND changes->>'newState' IN('OPEN','CANCELLED','SUPERSEDED','PROCESSING','AVAILABLE','FAILED','SATISFIED','NOT_SATISFIED','WAIVED','HOUSEHOLD_MEMBER','APPLICANT','REVIEWED','AUTHORIZED')
 )) IS TRUE)$ddl$,s,prior);
 -- Extend the closed command catalog without changing existing validation.
 EXECUTE format('ALTER FUNCTION %I.audit_command_valid(jsonb) RENAME TO audit_pre_document_command_valid',s);
 EXECUTE format($ddl$CREATE FUNCTION %1$I.audit_command_valid(command jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
 SELECT %1$I.audit_pre_document_command_valid(CASE WHEN command->>'commandScope'='document.lifecycle' THEN jsonb_set(command,'{commandScope}','"application.lifecycle"') ELSE command END)
 $fn$;$ddl$,s);
 EXECUTE format('REVOKE ALL ON FUNCTION %I.audit_command_valid(jsonb) FROM PUBLIC',s);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.audit_command_valid(jsonb) TO renyqo_workspace_invariants',s);
END $migration$;

-- Transient, transaction-bound provenance. It contains only allowlisted facts,
-- not a second domain history or a caller-writable authorization assertion.
CREATE TABLE audit_document_effects(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), transaction_id varchar(20) NOT NULL,
 workspace_id uuid NOT NULL,listing_id uuid NOT NULL,application_id uuid NOT NULL,
 resource_id uuid NOT NULL,resource_type text NOT NULL,action text NOT NULL,changes jsonb NOT NULL,
 source_user_id uuid,revision_before integer,revision_after integer,revision_kind text,
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE INDEX audit_document_effect_transaction ON audit_document_effects(transaction_id,application_id);
DO $migration$ DECLARE s text:=current_schema();t text; BEGIN
 ALTER TABLE audit_document_effects OWNER TO renyqo_workspace_owner;
 ALTER TABLE audit_document_effects ENABLE ROW LEVEL SECURITY;
 ALTER TABLE audit_document_effects FORCE ROW LEVEL SECURITY;
 REVOKE ALL ON audit_document_effects FROM PUBLIC,renyqo_workspace_runtime;
 GRANT SELECT,INSERT,DELETE ON audit_document_effects TO renyqo_workspace_invariants;
 CREATE POLICY audit_document_effect_xid ON audit_document_effects TO renyqo_workspace_invariants
 USING(transaction_id=pg_current_xact_id()::text) WITH CHECK(transaction_id=pg_current_xact_id()::text);
 EXECUTE format('GRANT SELECT ON %I.application_document_requests,%I.application_document_files,%I.application_verification_subjects,%I.verification_decisions TO renyqo_workspace_invariants',s,s,s,s);
 EXECUTE format($ddl$
 CREATE FUNCTION %1$I.capture_document_audit_effect() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
 DECLARE n jsonb:=to_jsonb(NEW);o jsonb:=CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD) ELSE '{}'::jsonb END;
 app uuid;kind text;action text;before_state text;after_state text;payload jsonb;source_user uuid;before_revision integer;after_revision integer;revision_type text;
 BEGIN
  IF TG_TABLE_NAME='application_document_files' THEN
   SELECT application_id INTO app FROM %1$I.application_document_requests WHERE id=NEW.request_id;
   kind:='DOCUMENT';before_state:=upper(o->>'state');after_state:=upper(n->>'state');
   action:=CASE WHEN TG_OP='INSERT' THEN 'document.upload.started'
    WHEN n->>'state' IS DISTINCT FROM o->>'state' THEN CASE WHEN upper(n->>'state')='FAILED' AND n->>'failure_reason'='STORAGE_FAILED' THEN 'document.upload.failed' ELSE CASE upper(n->>'state') WHEN 'AVAILABLE' THEN 'document.processing.available' WHEN 'FAILED' THEN 'document.processing.failed' END END
    WHEN n->>'version_id' IS DISTINCT FROM o->>'version_id' THEN 'document.upload.attached'
    WHEN n->>'reviewed_at' IS DISTINCT FROM o->>'reviewed_at' THEN 'document.reviewed' END;
   payload:=jsonb_build_object('requestId',n->'request_id','versionId',n->'version_id');
  ELSIF TG_TABLE_NAME='application_document_requests' THEN
   app:=NEW.application_id;kind:='VERIFICATION_REQUIREMENT';source_user:=CASE WHEN TG_OP='INSERT' THEN NEW.created_by_user_id ELSE NEW.closed_by_user_id END;before_revision:=(o->>'revision')::integer;after_revision:=NEW.revision;revision_type:='VERIFICATION_REQUIREMENT';before_state:=o->>'lifecycle_state';after_state:=n->>'lifecycle_state';
   action:=CASE WHEN TG_OP='INSERT' THEN 'verification.requirement.requested'
    WHEN after_state IS DISTINCT FROM before_state THEN CASE after_state WHEN 'CANCELLED' THEN 'verification.requirement.cancelled' WHEN 'SUPERSEDED' THEN 'verification.requirement.superseded' END END;
  ELSIF TG_TABLE_NAME='verification_decisions' THEN
   app:=NEW.application_id;kind:='VERIFICATION_DECISION';source_user:=NEW.actor_user_id;after_revision:=NEW.scope_revision;revision_type:='VERIFICATION_SCOPE';action:='verification.decision.recorded';after_state:=NEW.outcome::text;
   payload:=jsonb_build_object('requestId',NEW.requirement_id,'evidenceFileId',NEW.evidence_file_id,'previousDecisionId',NEW.previous_decision_id);
  ELSE
   app:=NEW.application_id;kind:='VERIFICATION_SUBJECT';source_user:=NEW.created_by_user_id;action:='verification.subject.created';after_state:=NEW.kind::text;
  END IF;
  IF action IS NULL THEN RETURN NULL;END IF;
  INSERT INTO %1$I.audit_document_effects(transaction_id,workspace_id,listing_id,application_id,resource_id,resource_type,action,changes,source_user_id,revision_before,revision_after,revision_kind)
  SELECT pg_current_xact_id()::text,r.workspace_id,a.listing_id,app,NEW.id,kind,action,
   jsonb_build_object('applicationId',app,'previousState',before_state,'newState',after_state)||coalesce(payload,'{}'::jsonb),source_user,before_revision,after_revision,revision_type
  FROM %1$I.applications a JOIN %1$I.listing_tenant_routes r ON r.listing_id=a.listing_id WHERE a.id=app;
  RETURN NULL;
 END $fn$;
 CREATE FUNCTION %1$I.cleanup_document_audit_effect() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
  BEGIN
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolsuper)
   AND (EXISTS(SELECT FROM pg_roles WHERE rolname='renyqo_application_runtime' AND pg_has_role(session_user,oid,'MEMBER')) OR EXISTS(SELECT FROM pg_roles WHERE rolname='renyqo_document_worker' AND pg_has_role(session_user,oid,'MEMBER')))
   AND EXISTS(SELECT FROM %1$I.audit_document_effects WHERE id=NEW.id)
   THEN PERFORM %1$I.reject_required_audit();END IF;
  DELETE FROM %1$I.audit_document_effects WHERE id=NEW.id;RETURN NULL;
 END $fn$;
 $ddl$,s);
 FOREACH t IN ARRAY ARRAY['application_document_files','application_document_requests','verification_decisions','application_verification_subjects'] LOOP
  EXECUTE format('CREATE TRIGGER capture_document_audit AFTER INSERT OR UPDATE ON %I.%I FOR EACH ROW EXECUTE FUNCTION %I.capture_document_audit_effect()',s,t,s);
 END LOOP;
 EXECUTE format('ALTER FUNCTION %I.capture_document_audit_effect() OWNER TO renyqo_workspace_invariants',s);
 EXECUTE format('ALTER FUNCTION %I.cleanup_document_audit_effect() OWNER TO renyqo_workspace_invariants',s);
 EXECUTE format('REVOKE ALL ON FUNCTION %I.capture_document_audit_effect(),%I.cleanup_document_audit_effect() FROM PUBLIC,renyqo_workspace_runtime',s,s);
 EXECUTE format('CREATE CONSTRAINT TRIGGER cleanup_document_audit AFTER INSERT ON %I.audit_document_effects DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION %I.cleanup_document_audit_effect()',s,s);
END $migration$;
COMMIT;





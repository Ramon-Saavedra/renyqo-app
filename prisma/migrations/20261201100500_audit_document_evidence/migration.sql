BEGIN;
DO $migration$ DECLARE s text:=current_schema(); BEGIN
 EXECUTE format($ddl$
 CREATE FUNCTION %1$I.append_document_effect(context uuid,proof uuid) RETURNS uuid
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
 DECLARE c %1$I.audit_execution_contexts;e %1$I.audit_document_effects;result uuid:=gen_random_uuid();
 BEGIN
  SELECT * INTO c FROM %1$I.audit_execution_contexts WHERE id=context AND transaction_id=pg_current_xact_id()::text;
  IF NOT FOUND OR c.command_scope<>'document.lifecycle' THEN PERFORM %1$I.reject_required_audit();END IF;
  PERFORM %1$I.assert_workspace_tenant(c.workspace_id);
  SELECT * INTO e FROM %1$I.audit_document_effects WHERE id=proof AND transaction_id=pg_current_xact_id()::text AND workspace_id=c.workspace_id;
  IF NOT FOUND OR NOT('document.effect:'||CASE WHEN e.action='document.download.authorized' THEN e.resource_id ELSE e.id END::text=ANY(c.required_effects)) THEN PERFORM %1$I.reject_required_audit();END IF;
  IF e.source_user_id IS NOT NULL AND e.source_user_id IS DISTINCT FROM c.actor_user_id THEN PERFORM %1$I.reject_required_audit();END IF;
  IF c.actor_kind='USER' THEN
   IF e.action NOT IN('document.upload.started','document.upload.failed','document.upload.attached','document.download.authorized') OR NOT EXISTS(
    SELECT FROM %1$I.applications WHERE id=e.application_id AND applicant_id=c.actor_user_id) THEN PERFORM %1$I.reject_required_audit();END IF;
  ELSIF c.actor_kind='MEMBER' THEN
   IF e.action NOT IN('verification.subject.created','verification.requirement.requested','verification.requirement.cancelled','verification.requirement.superseded','verification.decision.recorded','document.reviewed','document.download.authorized','document.processing.failed') OR NOT EXISTS(
    SELECT FROM %1$I.listings l JOIN %1$I.applications a ON a.listing_id=l.id WHERE a.id=e.application_id AND l.workspace_id=c.workspace_id
    AND a.status<>'waiting' AND (a.status='active' OR a.active_at IS NOT NULL)
    AND (c.snapshot->>'actorRoleAtTime'='OWNER' OR l.responsible_membership_id=c.actor_membership_id)) THEN PERFORM %1$I.reject_required_audit();END IF;
  ELSIF c.actor_kind='SYSTEM' THEN
   IF c.system_purpose IS DISTINCT FROM 'DOCUMENT_PROCESSING' OR e.action NOT IN('document.processing.available','document.processing.failed','document.upload.attached') THEN PERFORM %1$I.reject_required_audit();END IF;
  ELSE PERFORM %1$I.reject_required_audit();END IF;
  INSERT INTO %1$I.audit_actor_identities VALUES(c.id,c.workspace_id,c.actor_kind,c.actor_user_id,c.actor_membership_id,c.snapshot,c.captured_at);
  INSERT INTO %1$I.audit_events(id,workspace_id,action,schema_version,actor_kind,actor_user_id,actor_membership_id,system_purpose,
   resource_type,resource_id,listing_id,resource_revision_before,resource_revision_after,revision_kind,occurred_at,source,correlation_id,causation_id,command_id,command_scope,effect_key,
   source_evidence_type,source_evidence_id,changes,metadata,actor_identity_id)
  VALUES(result,c.workspace_id,e.action,1,c.actor_kind,c.actor_user_id,c.actor_membership_id,c.system_purpose,e.resource_type,e.resource_id,
   e.listing_id,e.revision_before,e.revision_after,e.revision_kind,e.occurred_at,c.source,c.correlation_id,c.causation_id,c.command_id,c.command_scope,'document.effect:'||CASE WHEN e.action='document.download.authorized' THEN e.resource_id ELSE e.id END::text,
   'DOCUMENT_EFFECT',e.id,e.changes,'{}',c.id);
  DELETE FROM %1$I.audit_document_effects WHERE id=proof;
  RETURN result;
 END $fn$;
 CREATE FUNCTION %1$I.flush_document_human_effects(principal uuid,version integer,sid text,member uuid,revision integer,application uuid,command_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
 DECLARE e %1$I.audit_document_effects;context uuid;command jsonb;
 BEGIN
  FOR e IN SELECT * FROM %1$I.audit_document_effects WHERE transaction_id=pg_current_xact_id()::text
   AND application_id=application AND workspace_id=%1$I.current_workspace_id() ORDER BY occurred_at,id LOOP
   command:=jsonb_build_object('commandId',command_id,'correlationId',command_id,'commandScope','document.lifecycle','requiredEffects',jsonb_build_array('document.effect:'||CASE WHEN e.action='document.download.authorized' THEN e.resource_id ELSE e.id END::text));
   context:=%1$I.open_human_audit_execution(e.workspace_id,principal,version,'SESSION_BOUND',sid,member,revision,CASE WHEN member IS NULL THEN application END,command);
   PERFORM %1$I.append_document_effect(context,e.id);
   PERFORM %1$I.close_audit_execution(context);
  END LOOP;
 END $fn$;
 CREATE FUNCTION %1$I.audit_document_download(context uuid,file_id uuid,exact_version text) RETURNS uuid
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
 DECLARE c %1$I.audit_execution_contexts;proof uuid:=gen_random_uuid();app uuid;
 BEGIN
  SELECT * INTO c FROM %1$I.audit_execution_contexts WHERE id=context AND transaction_id=pg_current_xact_id()::text AND command_scope='document.lifecycle';
  IF NOT FOUND OR c.actor_kind NOT IN('MEMBER','USER') THEN PERFORM %1$I.reject_required_audit();END IF;
  PERFORM %1$I.assert_workspace_tenant(c.workspace_id);
  INSERT INTO %1$I.audit_document_effects(id,transaction_id,workspace_id,listing_id,application_id,resource_id,resource_type,action,changes)
  SELECT proof,pg_current_xact_id()::text,c.workspace_id,a.listing_id,a.id,f.id,'DOCUMENT','document.download.authorized',
   jsonb_build_object('applicationId',a.id,'requestId',r.id,'previousState','AVAILABLE','newState','AUTHORIZED','versionId',f.version_id)
  FROM %1$I.application_document_files f JOIN %1$I.application_document_requests r ON r.id=f.request_id
   JOIN %1$I.applications a ON a.id=r.application_id JOIN %1$I.listings l ON l.id=a.listing_id
  WHERE f.id=file_id AND f.state='available' AND f.version_id=exact_version AND l.workspace_id=c.workspace_id;
  IF NOT FOUND THEN PERFORM %1$I.reject_required_audit();END IF;

  RETURN %1$I.append_document_effect(context,proof);
 END $fn$;
 CREATE FUNCTION %1$I.audit_document_download_human(principal uuid,version integer,sid text,member uuid,revision integer,application uuid,file_id uuid,exact_version text,command_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
 DECLARE context uuid;
 BEGIN
  IF NOT EXISTS(SELECT FROM %1$I.application_document_files f JOIN %1$I.application_document_requests r ON r.id=f.request_id WHERE f.id=file_id AND r.application_id=application) THEN PERFORM %1$I.reject_required_audit();END IF;
  context:=%1$I.open_human_audit_execution(%1$I.current_workspace_id(),principal,version,'SESSION_BOUND',sid,member,revision,CASE WHEN member IS NULL THEN application END,
   jsonb_build_object('commandId',command_id,'correlationId',command_id,'commandScope','document.lifecycle','requiredEffects',jsonb_build_array('document.effect:'||file_id::text)));
  PERFORM %1$I.audit_document_download(context,file_id,exact_version);
  PERFORM %1$I.close_audit_execution(context);
 END $fn$;
 $ddl$,s);
 EXECUTE format('ALTER FUNCTION %I.audit_document_download_human(uuid,integer,text,uuid,integer,uuid,uuid,text,uuid) OWNER TO renyqo_workspace_invariants',s);
 EXECUTE format('REVOKE ALL ON FUNCTION %I.audit_document_download_human(uuid,integer,text,uuid,integer,uuid,uuid,text,uuid) FROM PUBLIC',s);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.audit_document_download_human(uuid,integer,text,uuid,integer,uuid,uuid,text,uuid) TO renyqo_workspace_runtime',s);

 EXECUTE format('ALTER FUNCTION %I.flush_document_human_effects(uuid,integer,text,uuid,integer,uuid,uuid) OWNER TO renyqo_workspace_invariants',s);
 EXECUTE format('ALTER FUNCTION %I.audit_document_download(uuid,uuid,text) OWNER TO renyqo_workspace_invariants',s);
 EXECUTE format('REVOKE ALL ON FUNCTION %I.append_document_effect(uuid,uuid),%I.flush_document_human_effects(uuid,integer,text,uuid,integer,uuid,uuid),%I.audit_document_download(uuid,uuid,text) FROM PUBLIC,renyqo_workspace_runtime',s,s,s);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.append_document_effect(uuid,uuid),%I.audit_document_download(uuid,uuid,text) TO renyqo_workspace_invariants',s,s);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.flush_document_human_effects(uuid,integer,text,uuid,integer,uuid,uuid) TO renyqo_workspace_runtime',s);
END $migration$;






DO $migration$ DECLARE s text:=current_schema(); BEGIN
  EXECUTE format($ddl$
    CREATE OR REPLACE FUNCTION %1$I.query_workspace_audit(w uuid,principal uuid,sid text,version integer,
      page_limit integer,before_time timestamptz,before_id uuid) RETURNS TABLE(event jsonb)
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
    BEGIN
      PERFORM %1$I.assert_workspace_tenant(w);
      IF NOT coalesce(%1$I.audit_human_valid(principal,version,'SESSION_BOUND',sid),false)
        OR NOT EXISTS(SELECT FROM %1$I.workspace_memberships WHERE workspace_id=w AND user_id=principal AND status='ACTIVE' AND role='OWNER')
        OR page_limit IS NULL OR page_limit<1 OR page_limit>101
        OR (before_time IS NULL)<>(before_id IS NULL) OR (before_time IS NOT NULL AND NOT isfinite(before_time))
        THEN RAISE EXCEPTION 'Audit query unavailable' USING ERRCODE='42501';END IF;
      RETURN QUERY SELECT jsonb_build_object('id',e.id,'action',e.action,'recordedAt',e.recorded_at,
        'occurredAt',e.occurred_at,'source',e.source,'resourceType',e.resource_type,'resourceId',e.resource_id,
        'commandId',e.command_id,'effectKey',e.effect_key,
        'correlationId',e.correlation_id,'causationId',e.causation_id,
        -- USER evidence never turns this OWNER-only infrastructure reader into
        -- a bypass of WAITING anonymity or a broad applicant/profile projection.
        'actor',CASE WHEN e.actor_kind='MEMBER' AND i.id IS NOT NULL THEN jsonb_build_object(
          'kind',e.actor_kind,'name',i.snapshot->>'actorDisplayNameAtTime',
          'role',i.snapshot->>'actorRoleAtTime','color',i.snapshot->>'actorColorAtTime')
          ELSE jsonb_build_object('kind',e.actor_kind) END)
      FROM %1$I.audit_events e LEFT JOIN %1$I.audit_actor_identities i ON i.id=e.actor_identity_id AND i.workspace_id=e.workspace_id
      WHERE e.workspace_id=w AND (e.resource_type<>'APPLICATION' OR EXISTS(SELECT FROM %1$I.application_activities a WHERE a.id=e.source_evidence_id AND a.visibility IN('both','provider'))) AND (e.command_scope<>'document.lifecycle' OR EXISTS(SELECT FROM %1$I.applications app WHERE app.id=(e.changes->>'applicationId')::uuid AND app.status<>'waiting' AND (app.status='active' OR app.active_at IS NOT NULL))) AND (before_time IS NULL OR (e.recorded_at,e.id)<(before_time,before_id))
      ORDER BY e.recorded_at DESC,e.id DESC LIMIT page_limit;
    END $fn$;
  $ddl$,s);
  EXECUTE format('ALTER FUNCTION %I.query_workspace_audit(uuid,uuid,text,integer,integer,timestamptz,uuid) OWNER TO renyqo_workspace_invariants',s);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.query_workspace_audit(uuid,uuid,text,integer,integer,timestamptz,uuid) FROM PUBLIC',s);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %I.query_workspace_audit(uuid,uuid,text,integer,integer,timestamptz,uuid) TO renyqo_workspace_runtime',s);
END $migration$;
COMMIT;



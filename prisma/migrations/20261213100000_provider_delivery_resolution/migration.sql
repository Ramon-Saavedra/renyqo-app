BEGIN;
-- Reuse the existing bounded NOLOGIN/NOBYPASSRLS delivery resolver. Its new
-- grants contain routing/authority facts only, never member presentation data.
DO $$ DECLARE s text:=current_schema(); t text; p text; BEGIN
  EXECUTE format('GRANT SELECT(id,status,active_at,listing_id) ON %I.applications TO renyqo_applicant_listing_resolver',s);
  EXECUTE format('GRANT SELECT(id,application_id) ON %I.application_activities TO renyqo_applicant_listing_resolver',s);
  EXECUTE format('GRANT SELECT(id,workspace_id,responsible_membership_id,status) ON %I.listings TO renyqo_applicant_listing_resolver',s);
  EXECUTE format('GRANT SELECT(id,workspace_id,user_id,role,status,revision) ON %I.workspace_memberships TO renyqo_applicant_listing_resolver',s);
  EXECUTE format('GRANT SELECT(id,lifecycle_status,ownership_revision) ON %I.provider_workspaces TO renyqo_applicant_listing_resolver',s);
  EXECUTE format($sql$CREATE POLICY provider_conversation_delivery_target ON %1$I.application_conversations
    FOR SELECT TO renyqo_applicant_listing_resolver USING(EXISTS(SELECT FROM %1$I.outbox_events e
      WHERE e.id::text=current_setting('app.provider_delivery_event',true)
        AND e.conversation_id=application_conversations.id AND e.application_id=application_conversations.application_id
        AND e.schema_version=1 AND e.type IN('conversation.message.created','conversation.read.advanced',
          'conversation.reply-permission.changed','conversation.member-review.changed')))$sql$,s);
  p:=$pred$(workspace_id::text=current_setting('app.provider_delivery_workspace',true)
    OR EXISTS(SELECT FROM jsonb_array_elements(coalesce(nullif(current_setting('app.provider_socket_bindings',true),''),'[]')::jsonb) b
      WHERE b->>'workspaceId'=workspace_id::text))$pred$;
  FOREACH t IN ARRAY ARRAY['listings','workspace_memberships'] LOOP
    EXECUTE format('CREATE POLICY provider_delivery_scope ON %I.%I FOR SELECT TO renyqo_applicant_listing_resolver USING (%s)',s,t,p);
  END LOOP;
  EXECUTE format($sql$CREATE POLICY provider_delivery_scope ON %I.provider_workspaces FOR SELECT TO renyqo_applicant_listing_resolver
    USING(id::text=current_setting('app.provider_delivery_workspace',true)
      OR EXISTS(SELECT FROM jsonb_array_elements(coalesce(nullif(current_setting('app.provider_socket_bindings',true),''),'[]')::jsonb) b
        WHERE b->>'workspaceId'=id::text))$sql$,s);

  EXECUTE format($sql$
    CREATE FUNCTION %1$I.resolve_provider_delivery(application_selector uuid,source_selector uuid,event_type text,conversation_selector uuid)
    RETURNS TABLE("userId" uuid,"listingId" uuid,"workspaceId" uuid,"membershipId" uuid,role text,status text,
      "membershipRevision" integer,"ownershipRevision" integer,lifecycle text,
      "responsibleMembershipId" uuid,"listingStatus" text,"applicationStatus" text,"activeAt" timestamptz)
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
    DECLARE w uuid; previous text:=current_setting('app.provider_delivery_workspace',true);
      previous_event text:=current_setting('app.provider_delivery_event',true);
    BEGIN
      PERFORM set_config('app.provider_delivery_event',source_selector::text,true);
      -- Exact persisted source and application relation. No arbitrary directory
      -- enumeration, caller tenant GUC, creator or historical snapshot authority.
      IF NOT EXISTS(SELECT FROM %1$I.outbox_events e WHERE e.id=source_selector
          AND e.application_id=application_selector AND e.schema_version=1
          AND e.type=event_type AND e.conversation_id IS NOT DISTINCT FROM conversation_selector
          AND (e.conversation_id IS NULL OR EXISTS(SELECT FROM %1$I.application_conversations c
            WHERE c.id=e.conversation_id AND c.application_id=e.application_id))
          AND e.type IN('conversation.message.created','conversation.read.advanced','conversation.reply-permission.changed',
            'conversation.member-review.changed','application.viewing.changed','application.lifecycle.changed'))
        AND NOT EXISTS(SELECT FROM %1$I.application_activities a
          WHERE event_type='activity' AND conversation_selector IS NULL
            AND a.id=source_selector AND a.application_id=application_selector) THEN
        PERFORM set_config('app.provider_delivery_event',coalesce(previous_event,''),true); RETURN; END IF;
      SELECT r.workspace_id INTO w FROM %1$I.applications a JOIN %1$I.listing_tenant_routes r ON r.listing_id=a.listing_id
        WHERE a.id=application_selector;
      IF w IS NULL THEN
        PERFORM set_config('app.provider_delivery_event',coalesce(previous_event,''),true); RETURN; END IF;
      PERFORM set_config('app.provider_delivery_workspace',w::text,true);
      RETURN QUERY SELECT u.id,l.id,w,m.id,m.role::text,m.status::text,m.revision,p.ownership_revision,p.lifecycle_status::text,
        l.responsible_membership_id,upper(l.status::text),upper(a.status::text),a.active_at::timestamptz
        FROM %1$I.applications a JOIN %1$I.listings l ON l.id=a.listing_id AND l.workspace_id=w
        JOIN %1$I.provider_workspaces p ON p.id=w JOIN %1$I.workspace_memberships m ON m.workspace_id=w
        JOIN %1$I.users u ON u.id=m.user_id AND u.status='active' AND u.role='provider'
        WHERE a.id=application_selector AND m.status='ACTIVE'
          AND (m.role='OWNER' OR m.id=l.responsible_membership_id);
      PERFORM set_config('app.provider_delivery_workspace',coalesce(previous,''),true);
      PERFORM set_config('app.provider_delivery_event',coalesce(previous_event,''),true);
    END $fn$;
  $sql$,s);
  EXECUTE format($sql$
    CREATE FUNCTION %1$I.resolve_provider_socket_memberships(bindings jsonb)
    RETURNS TABLE("userId" uuid,"workspaceId" uuid,"membershipId" uuid,role text,status text,
      "membershipRevision" integer,"ownershipRevision" integer,lifecycle text)
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
    DECLARE previous text:=current_setting('app.provider_socket_bindings',true);
    BEGIN
      IF jsonb_typeof(bindings)<>'array' OR jsonb_array_length(bindings)>200 THEN
        RAISE EXCEPTION 'Invalid bounded socket scope query' USING ERRCODE='22023'; END IF;
      PERFORM set_config('app.provider_socket_bindings',bindings::text,true);
      RETURN QUERY SELECT DISTINCT m.user_id,m.workspace_id,m.id,m.role::text,m.status::text,
          m.revision,w.ownership_revision,w.lifecycle_status::text
        FROM jsonb_array_elements(bindings) b JOIN %1$I.workspace_memberships m
          ON m.user_id=(b->>'userId')::uuid AND m.workspace_id=(b->>'workspaceId')::uuid
        JOIN %1$I.provider_workspaces w ON w.id=m.workspace_id;
      PERFORM set_config('app.provider_socket_bindings',coalesce(previous,''),true);
    END $fn$;
  $sql$,s);
  EXECUTE format('ALTER FUNCTION %I.resolve_provider_delivery(uuid,uuid,text,uuid) OWNER TO renyqo_applicant_listing_resolver',s);
  EXECUTE format('ALTER FUNCTION %I.resolve_provider_socket_memberships(jsonb) OWNER TO renyqo_applicant_listing_resolver',s);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.resolve_provider_delivery(uuid,uuid,text,uuid),%I.resolve_provider_socket_memberships(jsonb) FROM PUBLIC',s,s);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %I.resolve_provider_delivery(uuid,uuid,text,uuid),%I.resolve_provider_socket_memberships(jsonb) TO renyqo_application_runtime',s,s);
END $$;
COMMIT;

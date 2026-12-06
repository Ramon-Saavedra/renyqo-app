BEGIN;
-- This existing NOLOGIN/NOBYPASSRLS resolver may read one canonical outbox
-- conversation, not arbitrary conversation history or member identities.
DO $$ DECLARE s text:=current_schema(); BEGIN
  EXECUTE format('GRANT SELECT(id,type,schema_version,application_id,conversation_id) ON %I.outbox_events TO renyqo_applicant_listing_resolver',s);
  EXECUTE format('GRANT SELECT(id,role,status) ON %I.users TO renyqo_applicant_listing_resolver',s);
  EXECUTE format('GRANT SELECT(id,application_id) ON %I.application_conversations TO renyqo_applicant_listing_resolver',s);
  EXECUTE format($sql$
    CREATE POLICY conversation_delivery_target ON %1$I.application_conversations FOR SELECT TO renyqo_applicant_listing_resolver
    USING(EXISTS(SELECT FROM %1$I.outbox_events e
      WHERE e.id::text=current_setting('app.conversation_delivery_event',true)
        AND e.conversation_id=application_conversations.id AND e.application_id=application_conversations.application_id
        AND e.schema_version=1 AND e.type IN('conversation.message.created','conversation.read.advanced','conversation.reply-permission.changed')))
  $sql$,s);
  EXECUTE format($sql$
    CREATE FUNCTION %1$I.resolve_conversation_delivery(event_selector uuid,application_selector uuid,conversation_selector uuid,event_type text)
    RETURNS TABLE(user_id uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,%1$I,pg_temp AS $fn$
    DECLARE previous text:=current_setting('app.conversation_delivery_event',true);
    BEGIN
      PERFORM set_config('app.conversation_delivery_event',event_selector::text,true);
      RETURN QUERY SELECT u.id FROM %1$I.outbox_events e
        JOIN %1$I.application_conversations c ON c.id=e.conversation_id AND c.application_id=e.application_id
        JOIN %1$I.applications a ON a.id=c.application_id JOIN %1$I.users u ON u.id=a.applicant_id
        WHERE e.id=event_selector AND e.application_id=application_selector AND e.conversation_id=conversation_selector
          AND e.type=event_type AND e.schema_version=1 AND u.role='applicant' AND u.status='active';
      PERFORM set_config('app.conversation_delivery_event',coalesce(previous,''),true);
    END $fn$;
  $sql$,s);
  EXECUTE format('ALTER FUNCTION %I.resolve_conversation_delivery(uuid,uuid,uuid,text) OWNER TO renyqo_applicant_listing_resolver',s);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.resolve_conversation_delivery(uuid,uuid,uuid,text) FROM PUBLIC',s);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %I.resolve_conversation_delivery(uuid,uuid,uuid,text) TO renyqo_application_runtime',s);
END $$;
COMMIT;

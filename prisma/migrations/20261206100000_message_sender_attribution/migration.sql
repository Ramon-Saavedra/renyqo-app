BEGIN;

ALTER TABLE application_messages
  ADD COLUMN sender_membership_id uuid REFERENCES workspace_memberships(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD COLUMN sender_snapshot jsonb,
  ADD CONSTRAINT message_sender_shape CHECK (
    (sender_membership_id IS NULL AND sender_snapshot IS NULL) OR
    (sender_type='provider' AND sender_membership_id IS NOT NULL AND sender_snapshot IS NOT NULL));

-- Existing NULLs are preserved. Every subsequent INSERT must capture identity;
-- there is no runtime flag or fallback that admits new legacy provider messages.
CREATE FUNCTION guard_message_sender() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid; principal uuid; stamp jsonb;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF ROW(NEW.id,NEW.conversation_id,NEW.sequence,NEW.sender_type,NEW.body,NEW.created_at,
        NEW.sender_membership_id,NEW.sender_snapshot) IS DISTINCT FROM
       ROW(OLD.id,OLD.conversation_id,OLD.sequence,OLD.sender_type,OLD.body,OLD.created_at,
        OLD.sender_membership_id,OLD.sender_snapshot) THEN
      RAISE EXCEPTION 'Message content and sender are immutable' USING ERRCODE='23514';
    END IF;
    IF OLD.read_at IS NOT NULL AND NEW.read_at IS DISTINCT FROM OLD.read_at THEN
      RAISE EXCEPTION 'Message read acknowledgement is immutable' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.sender_type='applicant' THEN
    IF NEW.sender_membership_id IS NOT NULL OR NEW.sender_snapshot IS NOT NULL THEN
      RAISE EXCEPTION 'Applicant messages have no member attribution' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT l.workspace_id INTO STRICT target FROM application_conversations c
    JOIN applications a ON a.id=c.application_id JOIN listings l ON l.id=a.listing_id
    WHERE c.id=NEW.conversation_id;
  PERFORM assert_workspace_tenant(target);
  stamp:=nullif(current_setting('app.member_actor_snapshot',true),'')::jsonb;
  IF NEW.sender_membership_id IS NULL OR NEW.sender_snapshot IS NOT NULL
    OR current_setting('app.member_actor_xid',true) IS DISTINCT FROM pg_current_xact_id()::text
    OR stamp->>'actorWorkspaceId' IS DISTINCT FROM target::text
    OR stamp->>'actorMembershipId' IS DISTINCT FROM NEW.sender_membership_id::text THEN
    RAISE EXCEPTION 'Protected member sender attribution required' USING ERRCODE='23514';
  END IF;
  SELECT m.user_id INTO STRICT principal FROM workspace_memberships m JOIN users u ON u.id=m.user_id
    WHERE m.id=NEW.sender_membership_id AND m.workspace_id=target AND m.status='ACTIVE' AND u.status='active';
  NEW.sender_snapshot:=evidence_member_actor_snapshot(target,NEW.sender_membership_id,principal);
  RETURN NEW;
END $$;

CREATE FUNCTION guard_conversation_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id,NEW.application_id,NEW.opened_at) IS DISTINCT FROM ROW(OLD.id,OLD.application_id,OLD.opened_at) THEN
    RAISE EXCEPTION 'Conversation identity is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

DO $$ DECLARE s text:=current_schema(); f text; BEGIN
  FOREACH f IN ARRAY ARRAY['guard_message_sender()','guard_conversation_identity()'] LOOP
    EXECUTE format('ALTER FUNCTION %I.%s SET search_path=pg_catalog,%I,pg_temp',s,f,s);
    EXECUTE format('ALTER FUNCTION %I.%s SECURITY DEFINER',s,f);
    EXECUTE format('ALTER FUNCTION %I.%s OWNER TO renyqo_workspace_invariants',s,f);
    EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC,renyqo_workspace_runtime',s,f);
  END LOOP;
END $$;
CREATE TRIGGER message_sender_integrity BEFORE INSERT OR UPDATE ON application_messages
  FOR EACH ROW EXECUTE FUNCTION guard_message_sender();
CREATE TRIGGER conversation_identity_integrity BEFORE UPDATE ON application_conversations
  FOR EACH ROW EXECUTE FUNCTION guard_conversation_identity();
COMMIT;

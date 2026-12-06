BEGIN;
-- Additive member cursors and first-reader attribution.
-- Historical readAt values are not copied into personal cursors.
-- Previously acknowledged messages keep a null first reader.

ALTER TABLE application_messages
  ADD COLUMN first_reader_membership_id uuid REFERENCES workspace_memberships(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD COLUMN first_reader_snapshot jsonb,
  ADD CONSTRAINT message_first_reader_shape CHECK (
    (first_reader_membership_id IS NULL AND first_reader_snapshot IS NULL) OR
    (sender_type='applicant' AND read_at IS NOT NULL AND first_reader_membership_id IS NOT NULL AND first_reader_snapshot IS NOT NULL));

CREATE INDEX application_messages_conversation_id_sender_type_sequence_idx
  ON application_messages (conversation_id, sender_type, sequence);

-- Replaces the Slice 1 body. Ownership, security and search_path stay as installed.
CREATE OR REPLACE FUNCTION guard_message_sender() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid; principal uuid; stamp jsonb;
BEGIN
  IF NEW.first_reader_membership_id IS NOT NULL OR NEW.first_reader_snapshot IS NOT NULL THEN
    IF TG_OP='INSERT' THEN
      RAISE EXCEPTION 'First-reader attribution is captured on acknowledgement' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='UPDATE' THEN
    IF ROW(NEW.id,NEW.conversation_id,NEW.sequence,NEW.sender_type,NEW.body,NEW.created_at,
        NEW.sender_membership_id,NEW.sender_snapshot) IS DISTINCT FROM
       ROW(OLD.id,OLD.conversation_id,OLD.sequence,OLD.sender_type,OLD.body,OLD.created_at,
        OLD.sender_membership_id,OLD.sender_snapshot) THEN
      RAISE EXCEPTION 'Message content and sender are immutable' USING ERRCODE='23514';
    END IF;
    IF OLD.read_at IS NOT NULL THEN
      IF NEW.read_at IS DISTINCT FROM OLD.read_at
        OR NEW.first_reader_membership_id IS DISTINCT FROM OLD.first_reader_membership_id
        OR NEW.first_reader_snapshot IS DISTINCT FROM OLD.first_reader_snapshot THEN
        RAISE EXCEPTION 'Message read acknowledgement is immutable' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.read_at IS NULL THEN
      IF NEW.first_reader_membership_id IS NOT NULL OR NEW.first_reader_snapshot IS NOT NULL THEN
        RAISE EXCEPTION 'Reader attribution requires acknowledgement' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.sender_type='provider' THEN
      IF NEW.first_reader_membership_id IS NOT NULL OR NEW.first_reader_snapshot IS NOT NULL THEN
        RAISE EXCEPTION 'Applicant acknowledgement has no member attribution' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END IF;
    SELECT l.workspace_id INTO STRICT target FROM application_conversations c
      JOIN applications a ON a.id=c.application_id JOIN listings l ON l.id=a.listing_id
      WHERE c.id=NEW.conversation_id;
    PERFORM assert_workspace_tenant(target);
    stamp:=nullif(current_setting('app.member_actor_snapshot',true),'')::jsonb;
    IF NEW.first_reader_membership_id IS NULL OR NEW.first_reader_snapshot IS NOT NULL
      OR current_setting('app.member_actor_xid',true) IS DISTINCT FROM pg_current_xact_id()::text
      OR stamp->>'actorWorkspaceId' IS DISTINCT FROM target::text
      OR stamp->>'actorMembershipId' IS DISTINCT FROM NEW.first_reader_membership_id::text THEN
      RAISE EXCEPTION 'Protected first-reader attribution required' USING ERRCODE='23514';
    END IF;
    SELECT m.user_id INTO STRICT principal FROM workspace_memberships m JOIN users u ON u.id=m.user_id
      WHERE m.id=NEW.first_reader_membership_id AND m.workspace_id=target AND m.status='ACTIVE' AND u.status='active';
    NEW.first_reader_snapshot:=evidence_member_actor_snapshot(target,NEW.first_reader_membership_id,principal);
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

CREATE TABLE conversation_member_read_states (
  conversation_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  through_sequence integer NOT NULL,
  advanced_at timestamptz(3) NOT NULL,
  actor_snapshot jsonb NOT NULL,
  CONSTRAINT conversation_member_read_states_pkey PRIMARY KEY (conversation_id, membership_id),
  CONSTRAINT conversation_member_read_states_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES application_conversations(id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT conversation_member_read_states_membership_id_fkey FOREIGN KEY (membership_id) REFERENCES workspace_memberships(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT conversation_member_read_states_through_sequence_positive CHECK (through_sequence > 0)
);

-- Invoker-scoped so FORCE RLS on messages still applies to the sequence check.
CREATE FUNCTION guard_member_read_sequence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM application_messages
    WHERE conversation_id=NEW.conversation_id AND sequence=NEW.through_sequence) THEN
    RAISE EXCEPTION 'Read cursor sequence is not a conversation message' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION guard_member_read_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid; principal uuid; stamp jsonb;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
      OR NEW.membership_id IS DISTINCT FROM OLD.membership_id THEN
      RAISE EXCEPTION 'Read cursor identity is immutable' USING ERRCODE='23514';
    END IF;
    IF NEW.through_sequence <= OLD.through_sequence THEN
      RAISE EXCEPTION 'Read cursor cannot regress' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.actor_snapshot IS NOT NULL AND TG_OP='INSERT' THEN
    RAISE EXCEPTION 'Protected member read attribution required' USING ERRCODE='23514';
  END IF;
  SELECT l.workspace_id INTO STRICT target FROM application_conversations c
    JOIN applications a ON a.id=c.application_id JOIN listings l ON l.id=a.listing_id
    WHERE c.id=NEW.conversation_id;
  PERFORM assert_workspace_tenant(target);
  stamp:=nullif(current_setting('app.member_actor_snapshot',true),'')::jsonb;
  IF current_setting('app.member_actor_xid',true) IS DISTINCT FROM pg_current_xact_id()::text
    OR stamp->>'actorWorkspaceId' IS DISTINCT FROM target::text
    OR stamp->>'actorMembershipId' IS DISTINCT FROM NEW.membership_id::text THEN
    RAISE EXCEPTION 'Protected member read attribution required' USING ERRCODE='23514';
  END IF;
  SELECT m.user_id INTO STRICT principal FROM workspace_memberships m JOIN users u ON u.id=m.user_id
    WHERE m.id=NEW.membership_id AND m.workspace_id=target AND m.status='ACTIVE' AND u.status='active';
  NEW.actor_snapshot:=evidence_member_actor_snapshot(target,NEW.membership_id,principal);
  NEW.advanced_at:=clock_timestamp();
  RETURN NEW;
END $$;

CREATE TRIGGER member_read_sequence_integrity
  BEFORE INSERT OR UPDATE ON conversation_member_read_states
  FOR EACH ROW EXECUTE FUNCTION guard_member_read_sequence();
CREATE TRIGGER member_read_state_integrity
  BEFORE INSERT OR UPDATE ON conversation_member_read_states
  FOR EACH ROW EXECUTE FUNCTION guard_member_read_state();

DO $$ DECLARE s text:=current_schema(); f text; BEGIN
  EXECUTE format('ALTER FUNCTION %I.guard_message_sender() SECURITY DEFINER',s);
  EXECUTE format('ALTER FUNCTION %I.guard_message_sender() OWNER TO renyqo_workspace_invariants',s);
  EXECUTE format('ALTER FUNCTION %I.guard_message_sender() SET search_path=pg_catalog,%I,pg_temp',s,s);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.guard_message_sender() FROM PUBLIC,renyqo_workspace_runtime,renyqo_application_runtime,renyqo_document_worker',s);
  FOREACH f IN ARRAY ARRAY['guard_member_read_sequence()','guard_member_read_state()'] LOOP
    EXECUTE format('ALTER FUNCTION %I.%s SET search_path=pg_catalog,%I,pg_temp',s,f,s);
    EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC,renyqo_workspace_runtime,renyqo_application_runtime,renyqo_document_worker',s,f);
  END LOOP;
  EXECUTE format('ALTER FUNCTION %I.guard_member_read_state() SECURITY DEFINER',s);
  EXECUTE format('ALTER FUNCTION %I.guard_member_read_state() OWNER TO renyqo_workspace_invariants',s);
END $$;

DO $$ DECLARE s text:=current_schema(); predicate text; BEGIN
  predicate:=format('EXISTS(SELECT FROM %I.application_conversations c WHERE c.id=conversation_id)',s);
  EXECUTE format('ALTER TABLE %I.conversation_member_read_states ENABLE ROW LEVEL SECURITY',s);
  EXECUTE format('ALTER TABLE %I.conversation_member_read_states FORCE ROW LEVEL SECURITY',s);
  EXECUTE format('ALTER TABLE %I.conversation_member_read_states OWNER TO renyqo_workspace_owner',s);
  EXECUTE format('REVOKE ALL ON %I.conversation_member_read_states FROM PUBLIC,renyqo_workspace_runtime,renyqo_application_runtime,renyqo_document_worker,renyqo_workspace_invariants',s);
  EXECUTE format('CREATE POLICY messaging_tenant ON %I.conversation_member_read_states TO renyqo_application_runtime USING(%s) WITH CHECK(%s)',s,predicate,predicate);
  EXECUTE format('CREATE POLICY messaging_tenant_fence ON %I.conversation_member_read_states AS RESTRICTIVE TO renyqo_application_runtime USING(%s) WITH CHECK(%s)',s,predicate,predicate);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON %I.conversation_member_read_states TO renyqo_application_runtime',s);
END $$;
COMMIT;

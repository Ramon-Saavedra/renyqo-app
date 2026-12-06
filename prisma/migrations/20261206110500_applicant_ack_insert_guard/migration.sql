BEGIN;
-- Runtime INSERT must not fabricate agency-acknowledged Applicant messages.
-- Legacy rows that already carried read_at before this guard remain valid.
-- New acknowledgements use the protected UPDATE path inside mark-read.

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
    -- Row invariants remain synchronous. The statement trigger below validates
    -- the transaction presentation against canonical data once per actor/route.
    stamp:=nullif(current_setting('app.member_actor_snapshot',true),'')::jsonb;
    IF NEW.first_reader_membership_id IS NULL OR NEW.first_reader_snapshot IS NOT NULL
      OR current_setting('app.member_actor_xid',true) IS DISTINCT FROM pg_current_xact_id()::text
      OR stamp->>'actorMembershipId' IS DISTINCT FROM NEW.first_reader_membership_id::text THEN
      RAISE EXCEPTION 'Protected first-reader attribution required' USING ERRCODE='23514';
    END IF;
    NEW.first_reader_snapshot:=stamp;
    NEW.read_at:=clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.sender_type='applicant' THEN
    IF NEW.sender_membership_id IS NOT NULL OR NEW.sender_snapshot IS NOT NULL THEN
      RAISE EXCEPTION 'Applicant messages have no member attribution' USING ERRCODE='23514';
    END IF;
    IF TG_OP='INSERT' AND NEW.read_at IS NOT NULL THEN
      RAISE EXCEPTION 'Applicant acknowledgement must use protected read path' USING ERRCODE='23514';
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

-- Transition relations are statement-local, not a caller-writable cache. Every
-- newly acknowledged row is checked before the UPDATE can succeed; failures
-- roll back row changes, cursors and outbox together. No runtime grant is added.
CREATE FUNCTION guard_first_reader_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record; target uuid; principal uuid; canonical jsonb;
BEGIN
  -- Replan this fixed query for the current transition population. A cached
  -- small-batch nested-loop plan otherwise becomes quadratic on a large batch.
  FOR r IN EXECUTE $batch$
    SELECT DISTINCT n.conversation_id,n.first_reader_membership_id,n.first_reader_snapshot
    FROM new_messages n JOIN old_messages o ON o.id=n.id
    WHERE o.read_at IS NULL AND n.read_at IS NOT NULL AND n.sender_type='applicant'
  $batch$ LOOP
    SELECT l.workspace_id INTO STRICT target FROM application_conversations c
      JOIN applications a ON a.id=c.application_id JOIN listings l ON l.id=a.listing_id
      WHERE c.id=r.conversation_id;
    PERFORM assert_workspace_tenant(target);
    SELECT m.user_id INTO STRICT principal FROM workspace_memberships m JOIN users u ON u.id=m.user_id
      WHERE m.id=r.first_reader_membership_id AND m.workspace_id=target AND m.status='ACTIVE' AND u.status='active';
    canonical:=evidence_member_actor_snapshot(target,r.first_reader_membership_id,principal);
    IF r.first_reader_snapshot IS DISTINCT FROM canonical
      OR canonical->>'actorWorkspaceId' IS DISTINCT FROM target::text THEN
      RAISE EXCEPTION 'Invalid first-reader evidence' USING ERRCODE='23514';
    END IF;
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER message_first_reader_evidence AFTER UPDATE ON application_messages
  REFERENCING OLD TABLE AS old_messages NEW TABLE AS new_messages
  FOR EACH STATEMENT EXECUTE FUNCTION guard_first_reader_evidence();

DO $$ DECLARE s text:=current_schema(); BEGIN
  EXECUTE format('ALTER FUNCTION %I.guard_first_reader_evidence() SECURITY DEFINER',s);
  EXECUTE format('ALTER FUNCTION %I.guard_first_reader_evidence() OWNER TO renyqo_workspace_invariants',s);
  EXECUTE format('ALTER FUNCTION %I.guard_first_reader_evidence() SET search_path=pg_catalog,%I,pg_temp',s,s);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.guard_first_reader_evidence() FROM PUBLIC,renyqo_workspace_runtime,renyqo_application_runtime,renyqo_document_worker',s);
  EXECUTE format('ALTER FUNCTION %I.guard_message_sender() SECURITY DEFINER',s);
  EXECUTE format('ALTER FUNCTION %I.guard_message_sender() OWNER TO renyqo_workspace_invariants',s);
  EXECUTE format('ALTER FUNCTION %I.guard_message_sender() SET search_path=pg_catalog,%I,pg_temp',s,s);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.guard_message_sender() FROM PUBLIC,renyqo_workspace_runtime,renyqo_application_runtime,renyqo_document_worker',s);
END $$;
COMMIT;

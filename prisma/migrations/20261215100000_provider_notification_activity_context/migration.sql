BEGIN;
-- Profile revalidation intentionally has no ordinary workspace context. Reuse
-- the existing, persisted-source delivery boundary for that INSERT instead of
-- exposing the membership directory or switching the caller's tenant context.
CREATE OR REPLACE FUNCTION guard_notification_context() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND (OLD.workspace_id IS DISTINCT FROM NEW.workspace_id
    OR OLD.recipient_membership_id IS DISTINCT FROM NEW.recipient_membership_id
    OR OLD.recipient_id<>NEW.recipient_id OR OLD.recipient_side<>NEW.recipient_side
    OR OLD.application_id<>NEW.application_id OR OLD.listing_id<>NEW.listing_id) THEN
    RAISE EXCEPTION 'Immutable notification recipient context' USING ERRCODE='23514';
  END IF;
  IF NEW.recipient_membership_id IS NOT NULL AND NOT EXISTS(SELECT FROM workspace_memberships m
    WHERE m.id=NEW.recipient_membership_id AND m.workspace_id=NEW.workspace_id AND m.user_id=NEW.recipient_id)
    AND NOT EXISTS(SELECT FROM resolve_provider_delivery(NEW.application_id,NEW.source_activity_id,'activity',NULL) r
      WHERE r."membershipId"=NEW.recipient_membership_id AND r."workspaceId"=NEW.workspace_id
        AND r."userId"=NEW.recipient_id AND r."listingId"=NEW.listing_id) THEN
    RAISE EXCEPTION 'Notification member mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
DO $$ BEGIN EXECUTE format('ALTER FUNCTION guard_notification_context() SET search_path=pg_catalog,%I,pg_temp',current_schema()); END $$;
REVOKE ALL ON FUNCTION guard_notification_context() FROM PUBLIC;
COMMIT;

BEGIN;
ALTER TABLE notifications ADD COLUMN workspace_id uuid, ADD COLUMN recipient_membership_id uuid;
ALTER TABLE notifications ADD CONSTRAINT notification_context_shape CHECK (
  (workspace_id IS NULL AND recipient_membership_id IS NULL) OR
  (recipient_side='provider' AND workspace_id IS NOT NULL AND recipient_membership_id IS NOT NULL));
ALTER TABLE notifications ADD CONSTRAINT notification_member_scope FOREIGN KEY(recipient_membership_id,workspace_id)
  REFERENCES workspace_memberships(id,workspace_id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE notifications ADD CONSTRAINT notification_listing_scope FOREIGN KEY(listing_id,workspace_id)
  REFERENCES listings(id,workspace_id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX notifications_member_context ON notifications(workspace_id,recipient_membership_id,created_at,id);
-- Legacy Provider rows stay unattributed and invisible. Never assign historical
-- inbox rows to whoever currently owns or is responsible for a listing.
CREATE FUNCTION guard_notification_context() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND (OLD.workspace_id IS DISTINCT FROM NEW.workspace_id
    OR OLD.recipient_membership_id IS DISTINCT FROM NEW.recipient_membership_id
    OR OLD.recipient_id<>NEW.recipient_id OR OLD.recipient_side<>NEW.recipient_side
    OR OLD.application_id<>NEW.application_id OR OLD.listing_id<>NEW.listing_id) THEN
    RAISE EXCEPTION 'Immutable notification recipient context' USING ERRCODE='23514';
  END IF;
  IF NEW.recipient_membership_id IS NOT NULL AND NOT EXISTS(SELECT FROM workspace_memberships m
    WHERE m.id=NEW.recipient_membership_id AND m.workspace_id=NEW.workspace_id AND m.user_id=NEW.recipient_id) THEN
    RAISE EXCEPTION 'Notification member mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER notification_context BEFORE INSERT OR UPDATE ON notifications FOR EACH ROW EXECUTE FUNCTION guard_notification_context();
DO $$ BEGIN EXECUTE format('ALTER FUNCTION guard_notification_context() SET search_path=pg_catalog,%I,pg_temp',current_schema()); END $$;
REVOKE ALL ON FUNCTION guard_notification_context() FROM PUBLIC;
COMMIT;

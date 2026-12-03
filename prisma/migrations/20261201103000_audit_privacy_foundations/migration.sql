BEGIN;
-- Dormant private policy records. There is deliberately no runtime role,
-- projection override, pseudonymization executor or deletion command.
CREATE TABLE audit_pseudonymization_directives(
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL, actor_identity_id uuid NOT NULL,
 pseudonym varchar(100) NOT NULL, policy_reference varchar(160) NOT NULL,
 authority_reference varchar(160) NOT NULL, created_at timestamptz(3) NOT NULL DEFAULT current_timestamp,
 CONSTRAINT audit_pseudonym_identity_tenant FOREIGN KEY(actor_identity_id,workspace_id) REFERENCES audit_actor_identities(id,workspace_id) ON DELETE RESTRICT,
 CONSTRAINT audit_pseudonym_policy CHECK(length(pseudonym)>0 AND length(policy_reference)>0 AND length(authority_reference)>0));
CREATE TABLE audit_legal_hold_directives(
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL REFERENCES provider_workspaces(id) ON DELETE RESTRICT,
 resource_type varchar(40) NOT NULL,resource_id uuid NOT NULL,directive varchar(10) NOT NULL,
 predecessor_id uuid UNIQUE REFERENCES audit_legal_hold_directives(id) ON DELETE RESTRICT,
 policy_reference varchar(160) NOT NULL,authority_reference varchar(160) NOT NULL,
 created_at timestamptz(3) NOT NULL DEFAULT current_timestamp,
 CONSTRAINT audit_hold_shape CHECK(resource_type IN('WORKSPACE','AUDIT_IDENTITY','DOCUMENT') AND directive IN('HOLD','RELEASE')
  AND (directive='HOLD' OR predecessor_id IS NOT NULL) AND length(policy_reference)>0 AND length(authority_reference)>0));
CREATE TABLE audit_retention_directives(
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL REFERENCES provider_workspaces(id) ON DELETE RESTRICT,
 resource_type varchar(40) NOT NULL,resource_id uuid NOT NULL,field_group varchar(40) NOT NULL,
 retain_until timestamptz(3) NOT NULL,policy_reference varchar(160) NOT NULL,authority_reference varchar(160) NOT NULL,
 created_at timestamptz(3) NOT NULL DEFAULT current_timestamp,
 CONSTRAINT audit_retention_shape CHECK(resource_type IN('AUDIT_IDENTITY','DOCUMENT') AND field_group IN('ACTOR_PRESENTATION','DOCUMENT_CONTENT','DOCUMENT_METADATA')
  AND isfinite(retain_until) AND length(policy_reference)>0 AND length(authority_reference)>0));
DO $migration$ DECLARE s text:=current_schema();t text; BEGIN
 FOREACH t IN ARRAY ARRAY['audit_pseudonymization_directives','audit_legal_hold_directives','audit_retention_directives'] LOOP
  EXECUTE format('ALTER TABLE %I.%I OWNER TO renyqo_workspace_owner',s,t);
  EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',s,t);
  EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY',s,t);
  EXECUTE format('REVOKE ALL ON %I.%I FROM PUBLIC,renyqo_workspace_runtime,renyqo_document_worker,renyqo_workspace_invariants',s,t);
  EXECUTE format('CREATE TRIGGER privacy_directive_immutable BEFORE UPDATE OR DELETE ON %I.%I FOR EACH ROW EXECUTE FUNCTION %I.reject_audit_event_mutation()',s,t,s);
 END LOOP;
END $migration$;
COMMIT;

import type {
  ApplicationStatus,
  WorkspaceLifecycle,
  WorkspaceMembershipRole,
  WorkspaceMembershipStatus,
} from '../generated/prisma/enums';
import { providerApplicationIsVisible } from '../applications/application-process.policy';
import { allowsProviderOperation } from '../provider-authorization/capabilities/provider-capability-policy';
import { providerDefaultCapabilities } from '../provider-authorization/capabilities/provider-default-capabilities';
import { providerListingParticipant } from '../provider-authorization/domain/listing-participation';
import type { ProviderOperation } from '../provider-authorization/operations/provider-operation';

export interface ProviderMembershipFacts {
  userId: string;
  workspaceId: string;
  membershipId: string;
  role: WorkspaceMembershipRole;
  status: WorkspaceMembershipStatus;
  membershipRevision: number;
  ownershipRevision: number;
  lifecycle: WorkspaceLifecycle;
}
export interface ProviderRecipient extends ProviderMembershipFacts {
  listingId: string;
  responsibleMembershipId: string;
  listingStatus: string;
  applicationStatus: ApplicationStatus;
  activeAt: Date | null;
}

export function eligibleProviderRecipient(
  row: ProviderRecipient,
  operation: ProviderOperation,
  requireApplication = true,
): boolean {
  return (
    ['ACTIVE', 'CLOSING', 'CLOSED'].includes(row.lifecycle) &&
    row.status === 'ACTIVE' &&
    row.membershipRevision > 0 &&
    row.ownershipRevision > 0 &&
    allowsProviderOperation(providerDefaultCapabilities(row), operation) &&
    providerListingParticipant(row, {
      workspaceId: row.workspaceId,
      responsibleMembershipId: row.responsibleMembershipId,
      status: row.listingStatus,
    }) &&
    (!requireApplication ||
      providerApplicationIsVisible({
        status: row.applicationStatus,
        activeAt: row.activeAt,
      }))
  );
}

import { NotFoundException } from '@nestjs/common';
import { providerApplicationVisibility } from '../applications/application-process.policy';
import {
  providerListingWhere,
  type ProviderListingAccess,
  type ProviderActor,
} from './provider-listing-access';
import type { ProviderOperation } from './operations/provider-operation';

/** Shared final batch revalidation of server-produced references, never client selectors. */
export async function assertProviderApplicationResultScope(
  access: ProviderListingAccess,
  actor: ProviderActor,
  applications: readonly { applicationId: string; listingId: string }[],
  listingIds: readonly string[] = [],
  action: ProviderOperation = 'application.read',
): Promise<void> {
  const references = applications.map((row) => ({ ...row }));
  const ids = [...new Set(references.map((row) => row.applicationId))];
  const listings = [
    ...new Set([...listingIds, ...references.map((row) => row.listingId)]),
  ];
  await access.read(actor, action, undefined, async (tx, context) => {
    if (
      listings.length &&
      (await tx.listing.count({
        where: { id: { in: listings }, ...providerListingWhere(context) },
      })) !== listings.length
    )
      throw new NotFoundException('Listing not found');
    const rows = ids.length
      ? await tx.application.findMany({
          where: { id: { in: ids }, ...providerApplicationVisibility(context) },
          select: { id: true, listingId: true },
        })
      : [];
    const current = new Map(rows.map((row) => [row.id, row.listingId]));
    if (
      references.some((row) => current.get(row.applicationId) !== row.listingId)
    )
      throw new NotFoundException('Application not found');
  });
}

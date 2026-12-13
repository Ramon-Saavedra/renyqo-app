import type { Prisma } from '../generated/prisma/client';
import { isMemberColor, type MemberColor } from './member-color.catalog';

/** Minimal current identity, loaded only inside an authorized resource read. */
export const currentMemberSelect = {
  id: true,
  workspaceId: true,
  displayColor: true,
  status: true,
  user: { select: { name: true } },
} as const satisfies Prisma.WorkspaceMembershipSelect;

export type CurrentMemberIdentity = Readonly<{
  membershipId: string;
  workspaceId: string;
  displayName: string;
  colorId: MemberColor;
}>;

type CurrentMemberRow = Prisma.WorkspaceMembershipGetPayload<{
  select: typeof currentMemberSelect;
}>;

// No lookup, authorization or historical reconstruction takes place here.
export function currentMemberIdentity(
  member: CurrentMemberRow | null | undefined,
  scope: { workspaceId: string; membershipId: string },
): CurrentMemberIdentity | null {
  if (
    !member ||
    member.workspaceId !== scope.workspaceId ||
    member.id !== scope.membershipId ||
    member.status === 'REMOVED' ||
    !member.user.name?.trim() ||
    !isMemberColor(member.displayColor)
  )
    return null;
  return {
    membershipId: member.id,
    workspaceId: member.workspaceId,
    displayName: member.user.name.trim(),
    colorId: member.displayColor,
  };
}

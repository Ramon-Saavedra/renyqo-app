import { currentMemberIdentity } from './current-member.contract';

const row = {
  id: 'member',
  workspaceId: 'workspace',
  displayColor: 'ROYAL_BLUE',
  status: 'ACTIVE' as const,
  user: { name: ' Current name ' },
};
const scope = { workspaceId: row.workspaceId, membershipId: row.id };

describe('Current resource-scoped membership presentation', () => {
  it('whitelists current identity without administrative or authority data', () => {
    expect(currentMemberIdentity(row, scope)).toEqual({
      membershipId: row.id,
      workspaceId: row.workspaceId,
      displayName: 'Current name',
      colorId: 'ROYAL_BLUE',
    });
    expect(
      currentMemberIdentity({ ...row, status: 'SUSPENDED' }, scope),
    ).not.toBeNull();
  });
  it('does not invent identity for missing, removed, invalid or foreign members', () => {
    for (const member of [
      null,
      undefined,
      { ...row, status: 'REMOVED' as const },
      { ...row, workspaceId: 'other' },
      { ...row, id: 'other' },
      { ...row, displayColor: '#ffffff' },
      { ...row, user: { name: '  ' } },
    ])
      expect(currentMemberIdentity(member, scope)).toBeNull();
  });
});

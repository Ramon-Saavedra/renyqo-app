import { confirmedDocumentAvailability } from './document-availability';
import type { ApplicationDocumentFile } from '../generated/prisma/client';

describe('Authorized document availability projection', () => {
  const file = (id: string, state = 'AVAILABLE') =>
    ({ id, state, versionId: `version-${id}` }) as ApplicationDocumentFile;
  it('advertises only exact versions with clean evidence and preserves canonical state', async () => {
    const files = [
      file('clean'),
      file('pending'),
      file('unsafe'),
      file('missing'),
      file('processing', 'PROCESSING'),
    ];
    const original = JSON.stringify(files);
    const evidence = jest.fn((value: ApplicationDocumentFile) => {
      if (value.id === 'missing')
        return Promise.reject(
          Object.assign(new Error('private upstream content'), {
            name: 'NoSuchVersion',
          }),
        );
      return Promise.resolve(
        value.id === 'clean'
          ? ('CLEAN' as const)
          : value.id === 'pending'
            ? ('PENDING' as const)
            : ('UNSAFE' as const),
      );
    });
    expect(await confirmedDocumentAvailability(files, { evidence })).toEqual(
      new Set(['clean']),
    );
    expect(evidence).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(files)).toBe(original);
  });
  it('limits concurrent storage probes instead of holding a database transaction', async () => {
    let active = 0,
      maximum = 0;
    const evidence = async () => {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      return 'CLEAN' as const;
    };
    expect(
      (
        await confirmedDocumentAvailability(
          Array.from({ length: 10 }, (_, i) => file(String(i))),
          { evidence },
        )
      ).size,
    ).toBe(10);
    expect(maximum).toBeLessThanOrEqual(4);
  });
});

import { Pool } from 'pg';
import { NotificationRetention } from '../src/notifications/notification-retention.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { ListingWorkspaceFixture } from './listing-workspace.fixture';
import { DocumentWorkerFixture } from './document-worker.fixture';

jest.setTimeout(60000);

describe('Notification retention through actual restricted runtime logins', () => {
  const f = new ListingWorkspaceFixture();
  const worker = new DocumentWorkerFixture(f);

  beforeAll(async () => {
    await f.start();
    await f.activateApplication();
    await worker.start();
  });

  afterAll(async () => {
    try {
      await worker.stop();
    } finally {
      await f.stop();
    }
  });

  it('can execute the existing scheduled purge with the API login', async () => {
    const retention = new NotificationRetention(
      f.applicationRuntime as PrismaService,
    );
    await expect(retention.purgeExpired()).resolves.toBe(0);
  });

  it.each(['audit_events', 'application_document_files'])(
    'does not grant API deletion of %s',
    async (table) => {
      await expect(
        f.applicationRuntime.$executeRawUnsafe(
          `DELETE FROM ${table} WHERE false`,
        ),
      ).rejects.toMatchObject({ code: 'P2010' });
    },
  );

  it('does not grant notification retention to the document worker', async () => {
    const db = new Pool({ connectionString: worker.url, max: 1 });
    try {
      await expect(
        db.query('DELETE FROM notifications WHERE false'),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await db.end();
    }
  });
});

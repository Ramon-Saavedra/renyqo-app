import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type { Pool } from 'pg';
import { DocumentWorkerDatabase } from '../src/application-documents/worker/document-worker.database';

export class DocumentWorkerFixture {
  private provisioned = false;
  readonly login = `worker_${randomUUID().replaceAll('-', '')}`;
  database!: DocumentWorkerDatabase;
  url!: string;
  constructor(private readonly db: { applicationUrl: string; admin: Pool }) {}
  async start() {
    const url = new URL(this.db.applicationUrl);
    url.username = this.login;
    url.password = randomUUID();
    this.url = url.toString();
    execFileSync(process.execPath, ['scripts/provision-document-worker.cjs'], {
      env: {
        ...process.env,
        MIGRATION_DATABASE_URL: process.env['E2E_DATABASE_URL'],
        DOCUMENT_WORKER_DATABASE_URL: this.url,
      },
      stdio: 'pipe',
    });
    this.provisioned = true;
    const previous = process.env['DOCUMENT_WORKER_DATABASE_URL'];
    try {
      process.env['DOCUMENT_WORKER_DATABASE_URL'] = this.url;
      this.database = new DocumentWorkerDatabase();
      await this.database.onModuleInit();
    } finally {
      if (previous === undefined)
        delete process.env['DOCUMENT_WORKER_DATABASE_URL'];
      else process.env['DOCUMENT_WORKER_DATABASE_URL'] = previous;
    }
  }
  async stop() {
    await this.database?.onModuleDestroy();
    if (!this.provisioned) return;
    const database = decodeURIComponent(new URL(this.url).pathname.slice(1));
    await this.db.admin.query(
      `REVOKE CONNECT ON DATABASE "${database.replaceAll('"', '""')}" FROM "${this.login}"`,
    );
    await this.db.admin.query(`DROP ROLE IF EXISTS "${this.login}"`);
    this.provisioned = false;
  }
}

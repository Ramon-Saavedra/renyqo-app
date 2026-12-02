import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Pool } from 'pg';
import type { ApplicationDocumentFile } from '../../generated/prisma/client';
import { assertDocumentWorkerRole } from './document-worker-role';

@Injectable()
export class DocumentWorkerDatabase implements OnModuleInit, OnModuleDestroy {
  private readonly pool: Pool;
  private closed = false;
  constructor() {
    const connectionString = process.env['DOCUMENT_WORKER_DATABASE_URL'];
    if (!connectionString)
      throw new Error('Dedicated worker credential required');
    const schema =
      new URL(connectionString).searchParams.get('schema') ?? 'public';
    this.pool = new Pool({
      connectionString,
      options: `-c timezone=UTC -c search_path="${schema.replaceAll('"', '""')}"`,
      max: 4,
      connectionTimeoutMillis: 3000,
      statement_timeout: 10000,
      query_timeout: 12000,
      lock_timeout: 1500,
      idle_in_transaction_session_timeout: 10000,
    });
  }
  async onModuleInit() {
    try {
      await assertDocumentWorkerRole(this.pool);
    } catch (error) {
      await this.onModuleDestroy();
      throw error;
    }
  }
  async onModuleDestroy() {
    if (!this.closed) {
      this.closed = true;
      await this.pool.end();
    }
  }
  async files(key: string | null): Promise<ApplicationDocumentFile[]> {
    const { rows } = await this.pool.query<{ file: ApplicationDocumentFile }>(
      'SELECT document_worker_file_snapshot(f) AS file FROM document_worker_files($1) f',
      [key],
    );
    return rows.map(({ file }) => ({
      ...file,
      createdAt: new Date(file.createdAt),
      recoverAfter: new Date(file.recoverAfter),
      expiresAt: new Date(file.expiresAt),
      availableAt: file.availableAt && new Date(file.availableAt),
      reviewedAt: file.reviewedAt && new Date(file.reviewedAt),
    }));
  }
  async finalize(
    id: string,
    version: string | null,
    etag: string | null,
    verdict: string | null,
    evidence: string | null,
  ) {
    await this.pool.query(
      'SELECT finalize_document_worker_file($1,$2,$3,$4,$5)',
      [id, version, etag, verdict, evidence],
    );
  }
  async defer(id: string) {
    await this.finalize(id, null, null, null, 'RETRY');
  }
}

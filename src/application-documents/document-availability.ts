import type { ApplicationDocumentFile } from '../generated/prisma/client';
import type { ApplicationDocumentStorageService } from './application-document-storage.service';

// Run only after the human read boundary has authorized and released its DB
// transaction. Capability flags are advisory; download still reauthorizes and
// verifies the exact version when serving bytes.
export async function confirmedDocumentAvailability(
  files: ApplicationDocumentFile[],
  storage: Pick<ApplicationDocumentStorageService, 'evidence'>,
): Promise<Set<string>> {
  const confirmed = new Set<string>();
  const deadline = AbortSignal.timeout(3000);
  const candidates = files.filter(
    (file) => file.state === 'AVAILABLE' && file.versionId,
  );
  for (let offset = 0; offset < candidates.length; offset += 4) {
    await Promise.all(
      candidates.slice(offset, offset + 4).map(async (file) => {
        try {
          if ((await storage.evidence(file, deadline)) === 'CLEAN')
            confirmed.add(file.id);
        } catch {
          /* An unavailable or missing object must not be advertised. */
        }
      }),
    );
  }
  return confirmed;
}

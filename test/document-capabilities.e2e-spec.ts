import type { Response } from 'supertest';
import {
  VerificationWorkflowHarness,
  responseObject as body,
} from './verification-workflow-harness';
import { ApplicationDocumentStorageService } from '../src/application-documents/application-document-storage.service';

const h = new VerificationWorkflowHarness();
const path = (id: string, side = 'provider') =>
  `/api/v1/${side}/applications/${id}`;
type Row = Record<string, unknown>;
function rows(response: Response, key?: string): Row[] {
  const value: unknown = key ? body(response)[key] : response.body;
  if (!Array.isArray(value)) throw new Error('Expected rows');
  return value as Row[];
}
function object(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected object');
  return value as Row;
}
const storage = () => h.app.get(ApplicationDocumentStorageService);
async function published(id: string) {
  const created = await h.send(
    h.provider,
    'post',
    `${path(id)}/document-requests`,
    { requests: [{ type: 'SCHUFA' }] },
    201,
  );
  const requestId = String(rows(created)[0]['id']);
  const fileId = String(body(await h.upload(id, requestId))['id']);
  await h.finalize(fileId);
  return { requestId, fileId };
}

describe('Database-derived document capabilities over real authorized HTTP', () => {
  beforeAll(() => h.start(), 60000);
  afterEach(() => {
    jest.spyOn(storage(), 'evidence').mockResolvedValue('CLEAN');
  });
  afterAll(() => h.stop());

  it.each(['unavailable', 'unresponsive'])(
    'keeps current and historical projections consistent with %s storage, without probing it',
    async (failure) => {
      const { application } = await h.fixture();
      const id = application.id;
      const first = await published(id);
      const replacement = body(
        await h.send(
          h.provider,
          'post',
          `${path(id)}/document-requests/${first.requestId}/replacements`,
          {},
          201,
        ),
      );
      const requestId = String(replacement['id']);
      const fileId = String(body(await h.upload(id, requestId))['id']);
      await h.finalize(fileId);
      const evidence = jest.spyOn(storage(), 'evidence').mockClear();
      if (failure === 'unavailable')
        evidence.mockRejectedValue(new Error('Synthetic storage outage'));
      else evidence.mockImplementation(() => new Promise(() => {}));
      const download = jest.spyOn(storage(), 'download').mockClear();
      const put = jest.spyOn(storage(), 'put').mockClear();

      for (const [actor, side] of [
        [h.provider, 'provider'],
        [h.applicant, 'applicant'],
      ] as const) {
        const base = path(id, side);
        const legacy = rows(
          await actor.agent.get(`${base}/document-requests`).expect(200),
        );
        const canonical = rows(
          await actor.agent
            .get(
              `${base}/verification-requirements${side === 'provider' ? '?lifecycleState=ALL' : ''}`,
            )
            .expect(200),
          'items',
        );
        const history = rows(
          await actor.agent.get(`${base}/document-history`).expect(200),
          'items',
        );
        for (const [req, doc, current] of [
          [first.requestId, first.fileId, false],
          [requestId, fileId, true],
        ] as const) {
          const legacyRow = legacy.find((row) => row['id'] === req)!;
          const legacyFile = (legacyRow['documents'] as Row[]).find(
            (row) => row['id'] === doc,
          )!;
          const requirement = canonical.find((row) => row['id'] === req)!;
          const canReview = current && side === 'provider';
          expect(legacyFile).toMatchObject({ canDownload: true, canReview });
          if (current || side === 'provider') {
            expect(object(requirement['evidence'])['canDownload']).toBe(true);
            expect(object(requirement['capabilities'])['canReview']).toBe(
              canReview,
            );
          } else expect(requirement).toBeUndefined();
          expect(history.find((row) => row['requestId'] === req)).toMatchObject(
            { canReview },
          );
          const files = rows(
            await actor.agent
              .get(`${base}/document-requests/${req}/files`)
              .expect(200),
            'items',
          );
          expect(files.find((row) => row['id'] === doc)).toMatchObject({
            canDownload: true,
          });
        }
        const workspace = body(
          await actor.agent.get(`${base}/workspace`).expect(200),
        );
        expect(workspace['documentsSummary']).toMatchObject({
          counts: { reviewRequiredCount: side === 'provider' ? 1 : 0 },
          currentRequests: [
            expect.objectContaining({
              requestId,
              canDownload: true,
              canReview: side === 'provider',
            }),
          ],
        });
      }
      const attention = body(
        await h.provider.agent.get(`${path(id)}/attention`).expect(200),
      );
      expect(attention['pendingActions']).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'REVIEW_DOCUMENT' }),
        ]),
      );
      await h.otherApplicant.agent
        .get(`${path(id, 'applicant')}/document-requests`)
        .expect(404);
      await h.foreignProvider.agent
        .get(`${path(id)}/document-requests`)
        .expect(404);
      expect(evidence).not.toHaveBeenCalled();
      expect(download).not.toHaveBeenCalled();
      expect(put).not.toHaveBeenCalled();
    },
  );

  it('acknowledges through the DB policy and projects review/cancel command results during a storage outage', async () => {
    const { application } = await h.fixture();
    const id = application.id;
    const { requestId, fileId } = await published(id);
    const evidence = jest
      .spyOn(storage(), 'evidence')
      .mockClear()
      .mockRejectedValue(new Error('Synthetic storage outage'));
    const reviewed = body(
      await h.send(
        h.provider,
        'post',
        `${path(id)}/documents/${fileId}/review`,
        { status: 'REVIEWED' },
        201,
      ),
    );
    expect(reviewed).toMatchObject({ canDownload: true, canReview: false });
    const workspace = body(
      await h.provider.agent.get(`${path(id)}/workspace`).expect(200),
    );
    expect(workspace['documentsSummary']).toMatchObject({
      counts: { reviewRequiredCount: 0 },
    });
    const attention = body(
      await h.provider.agent.get(`${path(id)}/attention`).expect(200),
    );
    expect(attention['pendingActions']).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'REVIEW_DOCUMENT' }),
      ]),
    );
    const cancelled = body(
      await h.send(
        h.provider,
        'patch',
        `${path(id)}/document-requests/${requestId}/cancel`,
        {},
      ),
    );
    expect(cancelled).toMatchObject({
      status: 'CANCELLED',
      documents: [
        expect.objectContaining({
          id: fileId,
          canDownload: true,
          canReview: false,
        }),
      ],
    });
    expect(evidence).not.toHaveBeenCalled();
    await h.send(
      h.provider,
      'post',
      `${path(id)}/documents/${fileId}/review`,
      { status: 'REVIEWED' },
      404,
    );
    expect(evidence).not.toHaveBeenCalled();
  });
});

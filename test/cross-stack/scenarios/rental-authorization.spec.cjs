const { test, expect } = require('@playwright/test');
const {
  login,
  get,
  mutate,
  workspace,
  checkpoint,
  diagnose,
} = require('../support/actors.cjs');
const { createJourney } = require('../support/journey.cjs');
const { rent } = require('../support/application-journey.cjs');
const { terminal, history } = require('../support/rental-proof.cjs');
const { publish } = require('../support/listing-journey.cjs');
const { apply } = require('../support/application-journey.cjs');
test('phase2: authorization and tenant isolation', async ({ browser }) => {
  test.setTimeout(300000);
  const contexts = [];
  try {
    const j = await createJourney(browser, 'authorization', contexts);
    const foreign = await login(browser, j.accounts.foreign);
    contexts.push(foreign.context);
    const foreignListing = await publish(foreign, 'foreign-authorization');
    const foreignApplicant = await login(browser, j.accounts.a8);
    contexts.push(foreignApplicant.context);
    const foreignApplication = await apply(
      foreignApplicant,
      foreignListing,
      'ACTIVE',
      'foreign-authorization',
    );
    const anonymous = { context: await browser.newContext(), account: {} };
    contexts.push(anonymous.context);
    const route = `/provider/listings/${j.listing.id}/rent`,
      valid = { selectedApplicationId: j.applications[2].id };
    const baseline = await Promise.all(
      j.applications.map((a, i) => history(j.applicants[i], a.id)),
    );
    const attempts = [
      [
        'unauthenticated',
        anonymous,
        valid,
        j.provider.account.workspaceId,
        401,
      ],
      [
        'applicant',
        j.applicants[0],
        valid,
        j.provider.account.workspaceId,
        404,
      ],
      ['foreign-workspace', foreign, valid, foreign.account.workspaceId, 404],
      [
        'spoofed-workspace',
        foreign,
        valid,
        j.provider.account.workspaceId,
        404,
      ],
      [
        'waiting-candidate',
        j.provider,
        { selectedApplicationId: j.applications[6].id },
        j.provider.account.workspaceId,
        409,
      ],
      [
        'unknown-candidate',
        j.provider,
        { selectedApplicationId: '00000000-0000-4000-8000-000000000099' },
        j.provider.account.workspaceId,
        409,
      ],
      [
        'foreign-candidate',
        j.provider,
        { selectedApplicationId: foreignApplication.id },
        j.provider.account.workspaceId,
        409,
      ],
    ];
    for (const [kind, actor, body, scope, status] of attempts) {
      expect(
        (await mutate(actor, route, body, 'patch', scope)).status(),
        kind,
      ).toBe(status);
      checkpoint(j.name, 'authorization-rejection', { kind, status });
    }
    await foreign.page.goto(
      workspace(
        foreign,
        `/provider/applications/${j.applications[0].id}?listingId=${j.listing.id}`,
      ),
    );
    await expect(
      foreign.page.getByRole('button', {
        name: 'Als Mieter auswählen',
        exact: true,
      }),
    ).toHaveCount(0);
    expect(
      await Promise.all(
        j.applications.map((a, i) => history(j.applicants[i], a.id)),
      ),
    ).toEqual(baseline);
    expect(
      (await get(j.provider, `/provider/listings/${j.listing.id}`)).status,
    ).toBe('PUBLISHED');
    await get(j.provider, `/provider/listings/${foreignListing.id}`, 404);
    for (const app of j.applications.slice(5))
      await get(j.provider, `/provider/applications/${app.id}/workspace`, 404);
    await rent(j.provider, j.listing, j.applications[2]);
    await terminal(j, j.applications[2].id);
  } finally {
    diagnose(contexts, test.info());
    await Promise.all(contexts.map((c) => c.close()));
  }
});

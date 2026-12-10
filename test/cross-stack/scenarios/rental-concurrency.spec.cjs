const { test, expect } = require('@playwright/test');
const { login, checkpoint, diagnose } = require('../support/actors.cjs');
const { createJourney } = require('../support/journey.cjs');
const { selectionDialog } = require('../support/application-journey.cjs');
const { terminal } = require('../support/rental-proof.cjs');
for (const name of ['same-candidate', 'different-candidates']) {
  test(`phase2: concurrent completion ${name}`, async ({ browser }) => {
    test.setTimeout(300000);
    const contexts = [];
    try {
      const j = await createJourney(browser, name, contexts);
      const second = await login(browser, j.accounts.provider);
      contexts.push(second.context);
      const selected = [
        j.applications[2],
        j.applications[name === 'same-candidate' ? 2 : 3],
      ];
      const providers = [j.provider, second];
      const dialogs = await Promise.all(
        providers.map((p, i) => selectionDialog(p, j.listing, selected[i])),
      );
      let release;
      const barrier = new Promise((resolve) => {
        release = resolve;
      });
      let arrived = 0;
      const pattern = `**/provider/listings/${j.listing.id}/rent`;
      for (const p of providers)
        await p.page.route(pattern, async (route) => {
          arrived++;
          await barrier;
          await route.continue();
        });
      const responses = providers.map((p) =>
        p.page.waitForResponse(
          (r) =>
            r.url().endsWith(`/provider/listings/${j.listing.id}/rent`) &&
            r.request().method() === 'PATCH',
        ),
      );
      const clicks = dialogs.map((d) =>
        d.getByRole('button', { name: 'Auswählen', exact: true }).click(),
      );
      try {
        await expect.poll(() => arrived).toBe(2);
      } finally {
        release();
      }
      await Promise.all(clicks);
      const results = await Promise.all(responses);
      expect(results.map((r) => r.status()).sort()).toEqual([200, 409]);
      const winner = results.findIndex((r) => r.status() === 200);
      checkpoint(name, 'competing-real-ui-requests', {
        statuses: results.map((r) => r.status()),
        selectedId: selected[winner].id,
      });
      await terminal(j, selected[winner].id);
    } finally {
      diagnose(contexts, test.info());
      await Promise.all(contexts.map((c) => c.close()));
    }
  });
}

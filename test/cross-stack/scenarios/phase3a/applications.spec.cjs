const { test, expect } = require('@playwright/test');
const {
  setup,
  actor,
  watch,
  delivery,
  save,
  response,
} = require('../../support/phase3a.cjs');
const {
  withdraw,
  withdrawDialog,
  reject,
  rejectDialog,
  restore,
  profile,
} = require('../../support/application-transitions.cjs');
const { get } = require('../../support/actors.cjs');
const { apply } = require('../../support/application-journey.cjs');
async function promoted(a) {
  await expect(
    a.page.getByRole('heading', {
      name: 'Du bist auf der Warteliste',
      exact: true,
    }),
  ).toHaveCount(0);
  await a.page.getByRole('button', { name: /^Benachrichtigungen/ }).click();
  await expect(
    a.page.getByText('Bewerbung ist aktiv', { exact: true }),
  ).toBeVisible();
}
for (const name of [
  'withdraw-active',
  'withdraw-waiting',
  'reject-promote',
  'restore-active',
  'restore-waiting',
  'eligibility-reapply',
  'withdraw-reject-race',
]) {
  test(`phase3a: ${name}`, async ({ browser }) => {
    test.setTimeout(120000);
    const j = await setup(browser, name);
    try {
      const [first, , , , , next, waiting] = j.applications;
      const changes = {},
        extra = { promotions: [], effects: [] };
      const effect = (id, type, count = 1) =>
        extra.effects.push({ applicationId: id, type, count });
      if (name === 'withdraw-waiting') {
        const a = await actor(j, browser, 6);
        await withdraw(a, waiting.id);
        changes[waiting.id] = { status: 'WITHDRAWN', activeAtNull: true };
        effect(waiting.id, 'APPLICATION_WITHDRAWN');
        await get(
          j.provider,
          `/provider/applications/${waiting.id}/workspace`,
          404,
        );
        const state = await get(
          a,
          `/applicant/applications/${waiting.id}/workspace`,
        );
        expect(state.application.withdrawnAt).toBeNull();
      } else if (name === 'restore-active' || name === 'restore-waiting') {
        const w = await watch(
          j.applicant,
          first.id,
          name === 'restore-active' ? 'ACTIVE' : 'WAITING',
        );
        await restore(j);
        extra.events = await delivery(w);
        changes[first.id] = {
          status: name === 'restore-active' ? 'ACTIVE' : 'WAITING',
          reason: null,
          activeAtNull: name === 'restore-waiting',
        };
        extra.closedWorkflow = first.id;
        effect(first.id, 'APPLICATION_RESTORED');
        const workflow = await get(
          j.applicant,
          `/applicant/applications/${first.id}/viewing-workflow`,
        );
        expect(workflow.confirmedAppointment).toBeNull();
        if (name === 'restore-waiting')
          await get(
            j.provider,
            `/provider/applications/${first.id}/workspace`,
            404,
          );
      } else {
        const queued = await actor(j, browser, 5);
        const w = await watch(queued, next.id, 'ACTIVE');
        if (name === 'withdraw-active') {
          await withdraw(j.applicant, first.id);
          changes[first.id] = { status: 'WITHDRAWN' };
          effect(first.id, 'APPLICATION_WITHDRAWN');
        } else if (name === 'reject-promote') {
          await reject(j);
          changes[first.id] = { status: 'REJECTED', reason: 'NOT_SELECTED' };
          effect(first.id, 'APPLICATION_REJECTED');
          await j.applicant.page.goto(`/listings/${j.listing.id}`);
          await expect(
            j.applicant.page.getByRole('button', {
              name: 'Bewerben',
              exact: true,
            }),
          ).toHaveCount(0);
          const admission = await get(j.applicant, `/listings/${j.listing.id}`);
          expect(JSON.stringify(admission)).toContain(
            'APPLICATION_REAPPLICATION_COOLDOWN',
          );
        } else if (name === 'eligibility-reapply') {
          await profile(j.applicant, 1000);
          changes[first.id] = {
            status: 'REJECTED',
            reason: 'PROFILE_NO_LONGER_ELIGIBLE',
          };
          effect(first.id, 'APPLICATION_REJECTED');
          await profile(j.applicant, 5000);
          const old = await get(
            j.applicant,
            `/applicant/applications/${first.id}/workspace`,
          );
          expect(old.application.status).toBe('REJECTED');
          const fresh = await apply(j.applicant, j.listing, 'WAITING', name, {
            openDirectly: true,
          });
          expect(fresh.id).not.toBe(first.id);
          j.applications.push(fresh);
        } else {
          const wd = await withdrawDialog(j.applicant, first.id),
            rd = await rejectDialog(j);
          let release;
          const barrier = new Promise((r) => (release = r));
          let arrived = 0;
          for (const a of [j.applicant, j.provider])
            await a.page.route(
              new RegExp(`/applications/${first.id}(?:/reject)?$`),
              async (route) => {
                if (!['DELETE', 'PATCH'].includes(route.request().method()))
                  return route.continue();
                arrived++;
                await barrier;
                await route.continue();
              },
            );
          const results = [
            response(
              j.applicant.page,
              `/applicant/applications/${first.id}`,
              'DELETE',
            ),
            response(j.provider.page, `/applications/${first.id}/reject`),
          ];
          const clicks = [
            wd
              .getByRole('button', {
                name: 'Bewerbung zurückziehen',
                exact: true,
              })
              .click(),
            rd.getByRole('button', { name: /ablehnen/i }).click(),
          ];
          try {
            await expect.poll(() => arrived).toBe(2);
          } finally {
            release();
          }
          await Promise.all(clicks);
          const statuses = (await Promise.all(results)).map((r) => r.status());
          expect([...statuses].sort()).toEqual([200, 409]);
          changes[first.id] =
            statuses[0] === 200
              ? { status: 'WITHDRAWN' }
              : { status: 'REJECTED', reason: 'NOT_SELECTED' };
          effect(
            first.id,
            statuses[0] === 200
              ? 'APPLICATION_WITHDRAWN'
              : 'APPLICATION_REJECTED',
          );
        }
        extra.events = await delivery(w);
        await promoted(queued);
        changes[next.id] = { status: 'ACTIVE' };
        extra.promotions = [next.id];
      }
      await save(j, changes, extra);
    } finally {
      await j.close(test.info());
    }
  });
}

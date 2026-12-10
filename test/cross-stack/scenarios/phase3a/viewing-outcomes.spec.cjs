const { test, expect } = require('@playwright/test');
const {
  setup,
  actor,
  watch,
  delivery,
  save,
  mutation,
} = require('../../support/phase3a.cjs');
const { outcome } = require('../../support/viewing-transitions.cjs');
const { get } = require('../../support/actors.cjs');
for (const name of [
  'interest-positive',
  'interest-negative',
  'noshow-applicant',
  'noshow-provider',
  'noshow-both',
]) {
  test(`phase3a: ${name}`, async ({ browser }) => {
    test.setTimeout(90000);
    const j = await setup(browser, name);
    try {
      const first = j.applications[0],
        extra = { appointment: j.appointment.id, promotions: [] },
        changes = {};
      const w = await watch(j.applicant, first.id);
      const who = name.split('-')[1].toUpperCase();
      const choice = name.startsWith('interest-')
        ? 'Hat stattgefunden'
        : {
            APPLICANT: 'Bewerber nicht da',
            PROVIDER: 'Ich war nicht da',
            BOTH: 'Beide nicht da',
          }[who];
      await outcome(j, choice);
      extra.events = await delivery(w);
      if (name.startsWith('interest-')) {
        extra.outcomes = [
          { revision: 1, outcome: 'COMPLETED', absenceSide: null },
        ];
        if (name === 'interest-positive') {
          await mutation(
            j.applicant.page,
            `/appointments/${j.appointment.id}/interest`,
            () =>
              j.applicant.page
                .getByRole('button', {
                  name: 'Weiter interessiert',
                  exact: true,
                })
                .click(),
            'POST',
          );
          extra.interest = 'STILL_INTERESTED';
        } else {
          const next = await actor(j, browser, 5),
            promote = await watch(next, j.applications[5].id, 'ACTIVE');
          await j.applicant.page
            .getByRole('button', {
              name: 'Nicht mehr interessiert',
              exact: true,
            })
            .click();
          const before = await get(
            j.applicant,
            `/applicant/applications/${first.id}/workspace`,
          );
          expect(before.application.status).toBe('ACTIVE');
          await mutation(
            j.applicant.page,
            `/appointments/${j.appointment.id}/interest`,
            () =>
              j.applicant.page
                .getByRole('button', { name: 'Bewerbung beenden', exact: true })
                .click(),
            'POST',
          );
          extra.events.push(...(await delivery(promote)));
          changes[first.id] = { status: 'WITHDRAWN' };
          changes[j.applications[5].id] = { status: 'ACTIVE' };
          extra.promotions = [j.applications[5].id];
          extra.interest = 'NOT_INTERESTED';
          extra.closedWorkflow = first.id;
        }
      } else {
        extra.outcomes = [
          { revision: 1, outcome: 'NO_SHOW', absenceSide: who },
        ];
        const active = await get(
          j.provider,
          `/provider/listings/${j.listing.id}/active-applications`,
        );
        expect(active).toHaveLength(5);
        await expect(
          j.provider.page.getByRole('button', {
            name: 'Als Mieter auswählen',
            exact: true,
          }),
        ).toBeEnabled();
        if (who === 'APPLICANT') {
          expect(active.at(-1).id).toBe(first.id);
          await outcome(j, 'Hat stattgefunden', true);
          extra.outcomes.push({
            revision: 2,
            outcome: 'COMPLETED',
            absenceSide: null,
          });
          extra.consequence = 'corrected';
          extra.positionRestored = j.positions.find(
            (p) => p.applicationId === first.id,
          ).position;
        } else extra.consequence = 'none';
      }
      await save(j, changes, extra);
    } finally {
      await j.close(test.info());
    }
  });
}

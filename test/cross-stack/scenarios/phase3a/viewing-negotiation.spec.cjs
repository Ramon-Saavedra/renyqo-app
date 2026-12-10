const { test, expect } = require('@playwright/test');
const {
  setup,
  save,
  mutation,
  response,
  watch,
  delivery,
} = require('../../support/phase3a.cjs');
const { propose, accept } = require('../../support/viewing-journey.cjs');
const {
  fillSchedule,
  cancel,
  cancelDialog,
} = require('../../support/viewing-transitions.cjs');
const { get } = require('../../support/actors.cjs');
test('phase3a: viewing-negotiation', async ({ browser }) => {
  test.setTimeout(90000);
  const j = await setup(browser, 'viewing-negotiation');
  try {
    const app = j.applications[0],
      future = Math.ceil((Date.now() + 3 * 86400000) / 60000) * 60000;
    const observed = await watch(j.applicant, app.id);
    const first = await propose(j.provider, app, future);
    const events = await delivery(observed);
    await j.openApplicant();
    await j.applicant.page
      .getByRole('button', { name: 'Ablehnen', exact: true })
      .click();
    await mutation(
      j.applicant.page,
      `/proposals/${first.proposalId}/reject`,
      () =>
        j.applicant.page
          .getByRole('button', { name: 'Termin ablehnen', exact: true })
          .click(),
      'POST',
    );
    const second = await propose(j.provider, app, future + 3600000);
    await j.openApplicant();
    await j.applicant.page
      .getByRole('button', { name: 'Andere Zeit vorschlagen', exact: true })
      .click();
    await fillSchedule(j.applicant.page, future + 7200000);
    await mutation(
      j.applicant.page,
      `/proposals/${second.proposalId}/alternative`,
      () =>
        j.applicant.page
          .getByRole('button', { name: 'Vorschlag senden', exact: true })
          .click(),
      'POST',
    );
    let w = await get(
      j.provider,
      `/provider/applications/${app.id}/viewing-workflow`,
    );
    expect(w.pendingProposal.proposerSide).toBe('APPLICANT');
    const alternative = w.pendingProposal.proposalId;
    await j.openProvider();
    await j.provider.page
      .getByRole('button', { name: 'Gegenvorschlag', exact: true })
      .click();
    await fillSchedule(j.provider.page, future + 10800000);
    await mutation(
      j.provider.page,
      `/proposals/${alternative}/counterproposal`,
      () =>
        j.provider.page
          .getByRole('button', { name: 'Vorschlag senden', exact: true })
          .click(),
      'POST',
    );
    w = await get(
      j.provider,
      `/provider/applications/${app.id}/viewing-workflow`,
    );
    expect(w.pendingProposal.proposerSide).toBe('PROVIDER');
    const appointment = await accept(j.applicant, app, w.pendingProposal);
    w = await get(
      j.provider,
      `/provider/applications/${app.id}/viewing-workflow`,
    );
    expect(w.pendingProposal).toBeNull();
    expect(w.confirmedAppointment.appointmentId).toBe(
      appointment.appointmentId,
    );
    expect(w.workflowRevision).toBe(6);
    await save(
      j,
      {},
      {
        appointment: appointment.appointmentId,
        workflowRevision: 6,
        proposalResolutions: ['DECLINED', 'SUPERSEDED', 'DECLINED', 'ACCEPTED'],
        events,
      },
    );
  } finally {
    await j.close(test.info());
  }
});
test('phase3a: viewing-replacement-race', async ({ browser }) => {
  test.setTimeout(90000);
  const j = await setup(browser, 'viewing-replacement-race');
  try {
    const app = j.applications[0],
      future = Math.ceil((Date.now() + 3 * 86400000) / 60000) * 60000;
    const initialWatch = await watch(j.applicant, app.id);
    const p = await propose(j.provider, app, future);
    const events = await delivery(initialWatch);
    const original = await accept(j.applicant, app, p);
    await j.openProvider();
    await j.provider.page
      .getByRole('button', { name: 'Ersatztermin vorschlagen', exact: true })
      .click();
    await fillSchedule(j.provider.page, future + 3600000);
    const replacementWatch = await watch(j.applicant, app.id);
    await mutation(
      j.provider.page,
      `/appointments/${original.appointmentId}/replacement`,
      () =>
        j.provider.page
          .getByRole('button', { name: 'Vorschlag senden', exact: true })
          .click(),
      'POST',
    );
    events.push(...(await delivery(replacementWatch)));
    const pending = await get(
      j.applicant,
      `/applicant/applications/${app.id}/viewing-workflow`,
    );
    expect(pending.confirmedAppointment.appointmentId).toBe(
      original.appointmentId,
    );
    expect(pending.pendingProposal.baseAppointmentId).toBe(
      original.appointmentId,
    );
    await expect(
      j.applicant.page.getByText(
        'Dieser Termin bleibt gültig, bis der neue Vorschlag angenommen wird.',
        { exact: true },
      ),
    ).toBeVisible();
    const a = await accept(j.applicant, app, pending.pendingProposal);
    expect(a.appointmentId).not.toBe(original.appointmentId);
    await j.openProvider();
    await j.provider.page
      .getByRole('button', { name: 'Ersatztermin vorschlagen', exact: true })
      .click();
    await fillSchedule(j.provider.page, future + 7200000);
    await j.openApplicant();
    const cancelButton = await cancelDialog(j.applicant);
    const unchanged = await get(
      j.provider,
      `/provider/applications/${app.id}/viewing-workflow`,
    );
    expect(unchanged.confirmedAppointment.appointmentId).toBe(a.appointmentId);
    let release;
    let arrived = 0;
    const barrier = new Promise((r) => (release = r));
    for (const person of [j.provider, j.applicant])
      await person.page.route(/\/(replacement|cancel)$/, async (route) => {
        arrived++;
        await barrier;
        await route.continue();
      });
    const results = [
      response(
        j.provider.page,
        `/appointments/${a.appointmentId}/replacement`,
        'POST',
      ),
      response(
        j.applicant.page,
        `/appointments/${a.appointmentId}/cancel`,
        'POST',
      ),
    ];
    const clicks = [
      j.provider.page
        .getByRole('button', { name: 'Vorschlag senden', exact: true })
        .click(),
      cancelButton.click(),
    ];
    try {
      await expect.poll(() => arrived).toBe(2);
    } finally {
      release();
    }
    await Promise.all(clicks);
    const statuses = (await Promise.all(results)).map((r) => r.status());
    expect([...statuses].sort()).toEqual([200, 409]);
    for (const person of [j.provider, j.applicant])
      await person.page.unroute(/\/(replacement|cancel)$/);
    if (statuses[0] === 200) {
      const still = await get(
        j.provider,
        `/provider/applications/${app.id}/viewing-workflow`,
      );
      expect(still.confirmedAppointment.appointmentId).toBe(a.appointmentId);
      expect(still.pendingProposal).not.toBeNull();
      await j.openApplicant();
      await cancel(j.applicant, a.appointmentId);
    }
    const final = await get(
      j.provider,
      `/provider/applications/${app.id}/viewing-workflow`,
    );
    expect(final.confirmedAppointment).toBeNull();
    expect(final.pendingProposal).toBeNull();
    await save(
      j,
      {},
      {
        appointment: a.appointmentId,
        emptyWorkflow: app.id,
        supersededAppointment: original.appointmentId,
        events,
        workflowRevision: statuses[0] === 200 ? 6 : 5,
        proposalResolutions:
          statuses[0] === 200
            ? ['ACCEPTED', 'ACCEPTED', 'CLOSED']
            : ['ACCEPTED', 'ACCEPTED'],
        effects: [
          { applicationId: app.id, type: 'VIEWING_CANCELLED', count: 1 },
        ],
      },
    );
  } finally {
    await j.close(test.info());
  }
});

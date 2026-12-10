const fs = require('node:fs');
const { expect } = require('@playwright/test');
const { get, mutate, checkpoint } = require('./actors.cjs');
function saveProof(scenario) {
  const file = '/private/rental-proof.json';
  const { run } = JSON.parse(fs.readFileSync('/fixture/actors.json', 'utf8'));
  const proof = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, 'utf8'))
    : { run, scenarios: [] };
  scenario.phase ||= 'complete';
  const index = proof.scenarios.findIndex((s) => s.name === scenario.name);
  if (index >= 0) {
    const previous = proof.scenarios[index];
    if (
      previous.phase !== 'offline' ||
      scenario.phase !== 'complete' ||
      previous.listingId !== scenario.listingId ||
      previous.selectedId !== scenario.selectedId
    )
      throw new Error('DUPLICATE_SCENARIO_PROOF');
    proof.scenarios[index] = scenario;
  } else proof.scenarios.push(scenario);
  fs.writeFileSync(file, JSON.stringify(proof, null, 2));
}
async function history(actor, applicationId) {
  return (
    await get(
      actor,
      `/applicant/applications/${applicationId}/activity?limit=100`,
    )
  ).items;
}
async function terminal(journey, selectedId, extras = {}) {
  const { provider, listing, applicants, applications, name } = journey;
  const state = await get(provider, `/provider/listings/${listing.id}`);
  expect(state.status).toBe('RENTED');
  expect(state.rentedAt).toBeTruthy();
  for (let i = 0; i < applications.length; i++) {
    const app = applications[i],
      actor = applicants[i];
    const projection = await get(
      actor,
      `/applicant/applications/${app.id}/workspace`,
    );
    expect(projection.application.status).toBe(
      app.id === selectedId ? 'ACCEPTED' : 'REJECTED',
    );
    if (app.id !== selectedId)
      expect(projection.application.publicReason).toBe('LISTING_RENTED');
    if (app.status === 'WAITING')
      expect(projection.application.activeAt).toBeNull();
    const items = await history(actor, app.id);
    expect(
      items.filter((a) =>
        ['APPLICATION_ACCEPTED', 'APPLICATION_REJECTED'].includes(a.type),
      ),
    ).toHaveLength(1);
    expect(
      items.filter((a) => a.type === 'APPLICATION_PROMOTED_TO_ACTIVE'),
    ).toHaveLength(0);
  }
  const before = await Promise.all(
    applications.map((a, i) => history(applicants[i], a.id)),
  );
  for (const candidate of [
    selectedId,
    applications.find((a) => a.id !== selectedId).id,
  ]) {
    const repeated = await mutate(
      provider,
      `/provider/listings/${listing.id}/rent`,
      { selectedApplicationId: candidate },
    );
    expect(repeated.status()).toBe(409);
  }
  expect(
    await Promise.all(applications.map((a, i) => history(applicants[i], a.id))),
  ).toEqual(before);
  saveProof({
    name,
    listingId: listing.id,
    providerId: provider.account.id,
    selectedId,
    applications: applications.map((a, i) => ({
      id: a.id,
      applicantId: applicants[i].account.id,
      initialStatus: a.status,
    })),
    ...extras,
  });
  checkpoint(name, 'terminal-api-and-replay-proven', {
    listingId: listing.id,
    selectedId,
  });
}
module.exports = { saveProof, terminal, history };

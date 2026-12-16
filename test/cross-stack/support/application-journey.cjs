const { expect } = require('@playwright/test');
const { get, workspace, checkpoint } = require('./actors.cjs');
async function apply(
  actor,
  listing,
  expected,
  scenario,
  { openDirectly = false } = {},
) {
  const page = actor.page;
  if (openDirectly) await page.goto(`/listings/${listing.id}`);
  else {
    await page.goto('/listings');
    await page.getByRole('link', { name: listing.title, exact: true }).click();
  }
  await expect(page).toHaveURL(new RegExp(`/listings/${listing.id}`));
  const submitted = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/listings/${listing.id}/apply`) &&
      r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Bewerben', exact: true }).click();
  const response = await submitted;
  expect(response.status()).toBe(201);
  const application = await response.json();
  expect(application.status).toBe(expected);
  await expect(page.getByRole('status')).toContainText(
    expected === 'ACTIVE'
      ? 'Bewerbung erfolgreich gesendet.'
      : 'Deine Bewerbung steht auf der Warteliste.',
  );
  await page.goto(`/applicant/applications/${application.id}`);
  await expect(
    page.getByText(listing.title, { exact: true }).first(),
  ).toBeVisible();
  checkpoint(scenario, 'applied-through-ui', {
    applicationId: application.id,
    applicantId: actor.account.id,
    status: expected,
  });
  return application;
}
async function selectionDialog(provider, listing, application) {
  const page = provider.page;
  await page.goto(
    workspace(
      provider,
      `/provider/applications/${application.id}?listingId=${listing.id}`,
    ),
  );
  await page
    .getByRole('button', { name: 'Als Mieter auswählen', exact: true })
    .click();
  return page.getByRole('dialog', { name: 'Als Mieter auswählen?' });
}
async function rent(provider, listing, application) {
  const dialog = await selectionDialog(provider, listing, application);
  await expect.poll(() => provider.evidence.connected).toBe(true);
  const result = provider.page.waitForResponse(
    (r) =>
      r.url().endsWith(`/provider/listings/${listing.id}/rent`) &&
      r.request().method() === 'PATCH',
  );
  await dialog.getByRole('button', { name: 'Auswählen', exact: true }).click();
  const response = await result;
  expect(response.status()).toBe(200);
  return response.json();
}
async function assertPrivacy(provider, listing, actors, applications) {
  const route = `/provider/listings/${listing.id}`;
  const active = await get(provider, route + '/active-applications');
  expect(active.map((a) => a.id)).toEqual(
    applications.slice(0, 5).map((a) => a.id),
  );
  expect(await get(provider, route + '/waiting-count')).toEqual({
    waitingCount: 2,
  });
  const exposed = JSON.stringify(active);
  for (const key of ['a6', 'a7'])
    for (const value of [actors[key].id, actors[key].email, actors[key].name])
      expect(exposed).not.toContain(value);
  await provider.page.goto(
    workspace(provider, `/provider/dashboard?listingId=${listing.id}`),
  );
  for (const key of ['a6', 'a7'])
    await expect(
      provider.page.getByText(actors[key].name, { exact: true }),
    ).toHaveCount(0);
  for (const app of applications.slice(0, 5)) {
    await provider.page.goto(
      workspace(
        provider,
        `/provider/applications/${app.id}?listingId=${listing.id}`,
      ),
    );
    await expect(
      provider.page.getByRole('button', {
        name: 'Als Mieter auswählen',
        exact: true,
      }),
    ).toBeEnabled();
  }
}
module.exports = { apply, selectionDialog, rent, assertPrivacy };

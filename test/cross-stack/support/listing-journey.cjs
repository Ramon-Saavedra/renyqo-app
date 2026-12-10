const { expect } = require('@playwright/test');
const { workspace, checkpoint } = require('./actors.cjs');
async function verifyWorkspace(actor, foreignWorkspaceId) {
  const { page } = actor;
  await page.goto('/provider/dashboard');
  await expect(page).toHaveURL(
    new RegExp(`workspaceId=${actor.account.workspaceId}`),
  );
  await page
    .locator('header')
    .getByRole('link', { name: 'Neues Mietobjekt', exact: true })
    .click();
  await expect(page.locator('#street')).toBeVisible();
  await expect(page).toHaveURL(/\/provider\/listings\/new\?/);
  await page.goto(`/provider/listings/new?workspaceId=${foreignWorkspaceId}`);
  await expect(
    page.getByText('Dieser Arbeitsbereich ist nicht verfügbar.', {
      exact: false,
    }),
  ).toBeVisible();
  await expect(page.locator('#street')).toHaveCount(0);
  checkpoint('lifecycle', 'provider-redirect-fixed-workspace-isolated', {
    workspaceId: actor.account.workspaceId,
  });
}
async function publish(actor, scenario) {
  const page = actor.page;
  await page.goto(workspace(actor, '/provider/listings/new'));
  const values = {
    street: 'Cross Stack Straße 1',
    zip: '10115',
    city: 'Berlin',
    area: '60',
    price: '900',
    'available-from': '2027-06-01',
    'min-income': '2000',
  };
  for (const [id, value] of Object.entries(values))
    await page.locator(`#${id}`).fill(value);
  await page.locator('#rooms').selectOption('2');
  await page.locator('#bedrooms').selectOption('1');
  const title = `Cross rental ${scenario} ${actor.account.workspaceId.slice(0, 8)}`;
  await page.locator('#title-override input').fill(title);
  await page.locator('label[for="legal-accepted"]').click();
  await expect(page.locator('#legal-accepted')).toBeChecked();
  const completed = page.waitForResponse(
    (response) =>
      /\/provider\/listings\/[^/]+\/publish$/.test(response.url()) &&
      response.request().method() === 'PATCH',
  );
  await page
    .getByRole('button', { name: 'Veröffentlichen', exact: true })
    .last()
    .click();
  const response = await completed;
  expect(response.status()).toBe(200);
  const listing = await response.json();
  expect(listing.status).toBe('PUBLISHED');
  expect(listing.title).toBe(title);
  checkpoint(scenario, 'published-through-ui', { listingId: listing.id });
  return { ...listing, title };
}
module.exports = { publish, verifyWorkspace };

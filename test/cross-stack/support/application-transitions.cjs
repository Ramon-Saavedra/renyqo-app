const { mutation } = require('./phase3a.cjs');
const { workspace, get } = require('./actors.cjs');
const { expect } = require('@playwright/test');
async function withdrawDialog(a, id) {
  await a.page.goto(`/applicant/applications/${id}`);
  await a.page
    .getByRole('button', { name: 'Bewerbung zurückziehen', exact: true })
    .click();
  return a.page.getByRole('dialog', { name: 'Bewerbung zurückziehen?' });
}
async function withdraw(a, id) {
  const d = await withdrawDialog(a, id);
  return mutation(
    a.page,
    `/applicant/applications/${id}`,
    () =>
      d
        .getByRole('button', { name: 'Bewerbung zurückziehen', exact: true })
        .click(),
    'DELETE',
  );
}
async function rejectDialog(j) {
  await j.openProvider();
  await j.provider.page
    .getByRole('button', { name: 'Bewerbung ablehnen', exact: true })
    .click();
  return j.provider.page.getByRole('dialog');
}
async function reject(j) {
  const d = await rejectDialog(j);
  return mutation(
    j.provider.page,
    `/applications/${j.applications[0].id}/reject`,
    () => d.getByRole('button', { name: /ablehnen/i }).click(),
  );
}
async function restore(j) {
  const p = j.provider.page;
  const exits = await get(
    j.provider,
    `/provider/listings/${j.listing.id}/exited-applications`,
  );
  expect(
    exits.items.find((a) => a.id === j.applications[0].id)?.canRestore,
    JSON.stringify(exits),
  ).toBe(true);
  await p.goto(
    workspace(j.provider, `/provider/dashboard?listingId=${j.listing.id}`),
  );
  await p
    .getByRole('button', {
      name: `Wiederherstellen — ${j.accounts.a1.name}`,
      exact: true,
    })
    .click();
  const d = p.getByRole('dialog');
  return mutation(p, `/applications/${j.applications[0].id}/restore`, () =>
    d.getByRole('button', { name: 'Wieder aufnehmen', exact: true }).click(),
  );
}
async function profile(a, income) {
  const p = a.page;
  await p.goto('/applicant/profile');
  await p.locator('#household-income').fill(String(income));
  return mutation(p, '/applicant/profile', () =>
    p
      .getByRole('button', { name: /speichern/i })
      .last()
      .click(),
  );
}
module.exports = {
  withdraw,
  withdrawDialog,
  reject,
  rejectDialog,
  restore,
  profile,
};

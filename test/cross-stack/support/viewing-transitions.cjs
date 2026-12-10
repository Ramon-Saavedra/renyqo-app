const { mutation } = require('./phase3a.cjs');
const { localFields } = require('./viewing-journey.cjs');
async function fillSchedule(page, instant) {
  const s = localFields(instant),
    e = localFields(instant + 1800000);
  await page.getByLabel('Datum', { exact: true }).fill(s.date);
  await page.getByLabel('Beginn', { exact: true }).fill(s.time);
  await page.getByLabel('Ende', { exact: true }).fill(e.time);
}
async function outcome(j, choice, correct = false) {
  await j.openProvider();
  const p = j.provider.page;
  await p.getByRole('button', { name: choice, exact: true }).click();
  if (correct)
    await p
      .getByLabel('Grund der Korrektur', { exact: true })
      .fill('Synthetic correction after reviewing attendance');
  return mutation(
    p,
    `/appointments/${j.appointment.id}/outcome`,
    () =>
      p
        .getByRole('button', {
          name: correct ? 'Korrektur speichern' : 'Ergebnis speichern',
          exact: true,
        })
        .click(),
    'POST',
  );
}
async function cancelDialog(a) {
  await a.page
    .getByRole('button', { name: 'Termin absagen', exact: true })
    .click();
  return a.page.getByRole('button', { name: 'Termin absagen', exact: true });
}
async function cancel(a, id) {
  const button = await cancelDialog(a);
  return mutation(
    a.page,
    `/appointments/${id}/cancel`,
    () => button.click(),
    'POST',
  );
}
module.exports = { fillSchedule, outcome, cancel, cancelDialog };

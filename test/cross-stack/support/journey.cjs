const { fixture, login } = require('./actors.cjs');
const { publish, verifyWorkspace } = require('./listing-journey.cjs');
const { apply } = require('./application-journey.cjs');
async function createJourney(browser, name, contexts) {
  require('./client-network.cjs').beginClientCohort(name);
  const accounts = fixture(name);
  const provider = await login(browser, accounts.provider);
  contexts.push(provider.context);
  if (name === 'lifecycle')
    await verifyWorkspace(provider, accounts.foreign.workspaceId);
  const listing = await publish(provider, name);
  const applicants = [],
    applications = [];
  for (let i = 1; i <= 7; i++) {
    const actor = await login(browser, accounts[`a${i}`]);
    contexts.push(actor.context);
    applicants.push(actor);
    applications.push(
      await apply(actor, listing, i <= 5 ? 'ACTIVE' : 'WAITING', name),
    );
  }
  return { name, accounts, provider, listing, applicants, applications };
}
module.exports = { createJourney };

const fs = require('node:fs');
const { expect } = require('@playwright/test');
const { fixture, login, checkpoint, diagnose } = require('./actors.cjs');

async function setup(browser, name) {
  require('./client-network.cjs').beginClientCohort(name);
  const accounts = fixture(name);
  const contexts = [];
  const provider = await login(browser, accounts.provider);
  const agent = await login(browser, accounts.agent);
  const applicant = await login(browser, accounts.a1);
  contexts.push(provider.context, agent.context, applicant.context);
  let foreign;
  if (name === 'messaging-tenant-isolation') {
    foreign = await login(browser, accounts.foreign);
    contexts.push(foreign.context);
  }
  const data = accounts.preconditions;
  const j = {
    name,
    accounts,
    provider,
    agent,
    applicant,
    foreign,
    contexts,
    ...data,
  };
  j.application = data.applications[0];
  j.close = async (info) => {
    diagnose(contexts, info);
    await Promise.all(contexts.map((c) => c.close()));
  };
  return j;
}

async function save(j, extra = {}) {
  const proof = {
    name: j.name,
    listingId: j.listing.id,
    conversationId: j.conversationId,
    applicationId: j.application.id,
    providerId: j.provider.account.id,
    agentId: j.agent.account.id,
    workspaceId: j.provider.account.workspaceId,
    providerMembershipId: j.provider.account.membershipId,
    agentMembershipId: j.agent.account.membershipId,
  };
  const file = '/private/phase3b-proof.json';
  const run = JSON.parse(fs.readFileSync('/fixture/actors.json')).run;
  const manifest = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file))
    : { run, scenarios: [] };
  expect(manifest.scenarios.some((s) => s.name === j.name)).toBe(false);
  manifest.scenarios.push({ ...proof, ...extra });
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
  checkpoint(j.name, 'phase3b-browser-proven', { listingId: j.listing.id });
}

module.exports = { setup, save };

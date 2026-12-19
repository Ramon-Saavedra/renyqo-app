const applicationScenarios = [
  'withdraw-active',
  'withdraw-waiting',
  'reject-promote',
  'restore-active',
  'restore-waiting',
  'eligibility-reapply',
  'withdraw-reject-race',
];
const viewingScenarios = [
  'viewing-negotiation',
  'viewing-replacement-race',
  'interest-positive',
  'interest-negative',
  'noshow-applicant',
  'noshow-provider',
  'noshow-both',
];
const phase3aScenarios = [...applicationScenarios, ...viewingScenarios];
const phase3bScenarios = [
  'team-messaging-thread',
  'personal-review-dual-member',
  'realtime-fanout-online',
  'messaging-tenant-isolation',
  'membership-revocation',
  'applicant-privacy',
  'lifecycle-conversation-sync',
  'listing-reassignment-recipient',
  'multi-session-devices',
  'reconnect-http-resync',
  'lifecycle-viewing-invalidation',
];
const rentalScenarios = [
  'lifecycle',
  'authorization',
  'same-candidate',
  'different-candidates',
];
const rentalTitles = [
  'phase1: trusted browser authentication, CSRF and actual WebSocket',
  'phase2: rental lifecycle, privacy, viewings and online/offline delivery',
  'phase2: authorization and tenant isolation',
  'phase2: concurrent completion same-candidate',
  'phase2: concurrent completion different-candidates',
];
const rentalMatch = ['infrastructure.spec.cjs', 'rental-*.spec.cjs'];
function suite(name = 'infrastructure') {
  const definitions = {
    infrastructure: {
      match: ['infrastructure.spec.cjs'],
      required: rentalTitles.slice(0, 1),
      scenarios: [],
      timeoutMs: 240000,
    },
    rental: {
      match: rentalMatch,
      required: rentalTitles,
      scenarios: rentalScenarios,
      timeoutMs: 900000,
    },
    phase3a: {
      match: [...rentalMatch, 'phase3a/*.spec.cjs'],
      required: [
        ...rentalTitles,
        ...phase3aScenarios.map((id) => `phase3a: ${id}`),
      ],
      scenarios: [...rentalScenarios, ...phase3aScenarios],
      timeoutMs: 1200000,
    },
    'phase3a-focused': {
      match: ['phase3a/*.spec.cjs'],
      required: phase3aScenarios.map((id) => `phase3a: ${id}`),
      scenarios: phase3aScenarios,
      timeoutMs: 900000,
    },
    'phase3a-realtime-repro': {
      match: ['phase3a/applications.spec.cjs'],
      grep: 'phase3a: withdraw-active$',
      required: ['phase3a: withdraw-active'],
      scenarios: ['withdraw-active'],
      timeoutMs: 240000,
    },
    phase3b: {
      match: [...rentalMatch, 'phase3a/*.spec.cjs', 'phase3b/*.spec.cjs'],
      required: [
        ...rentalTitles,
        ...phase3aScenarios.map((id) => `phase3a: ${id}`),
        ...phase3bScenarios.map((id) => `phase3b: ${id}`),
      ],
      scenarios: [...rentalScenarios, ...phase3aScenarios, ...phase3bScenarios],
      timeoutMs: 1_800_000,
    },
    'phase3b-focused': {
      match: ['phase3b/*.spec.cjs'],
      required: phase3bScenarios.map((id) => `phase3b: ${id}`),
      scenarios: phase3bScenarios,
      timeoutMs: 1200000,
    },
  };
  if (!Object.hasOwn(definitions, name)) throw new Error('INVALID_SUITE');
  return definitions[name];
}
module.exports = {
  suite,
  rentalTitles,
  rentalScenarios,
  phase3aScenarios,
  phase3bScenarios,
  applicationScenarios,
  viewingScenarios,
};

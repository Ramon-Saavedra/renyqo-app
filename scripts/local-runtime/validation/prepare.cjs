const assert = require('node:assert/strict');
const c = require('./context.cjs');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const api = `${c.config.LOCAL_PROJECT}-api-1`;
const readiness = `${c.config.LOCAL_PROJECT}-readiness-1`;
const resume = process.argv.includes('--resume-fixture');
if (!resume) {
  execFileSync(
    process.execPath,
    ['scripts/local-runtime/validation/migrations.cjs', c.profile],
    { stdio: 'inherit' },
  );
  execFileSync(
    process.execPath,
    ['scripts/local-runtime/validation/startup.cjs', c.profile],
    { stdio: 'inherit' },
  );
  c.compose('up', '-d', '--wait', '--wait-timeout', '120', 'api');
  const image = JSON.parse(
    c.docker(['exec', '-i', api, 'node'], {
      input: c.fs.readFileSync(
        'scripts/local-runtime/validation/image-check.cjs',
      ),
    }),
  );
  assert(image.nonrootProductionUser && image.prismaCLIExcluded);
  for (const [file, digest] of Object.entries(image.permanentScriptHashes))
    assert.equal(
      createHash('sha256')
        .update(
          c.fs.readFileSync(c.path.join(c.root, 'scripts/local-runtime', file)),
        )
        .digest('hex'),
      digest,
    );
  assert.equal(c.compose('exec', '-T', 'migration', 'id', '-u'), '1001');
  assert.equal(
    c.compose(
      'exec',
      '-T',
      'migration',
      'node',
      '-e',
      "console.log(require('fs').existsSync('/app/node_modules/prisma') && !require('fs').existsSync('/app/.local-runtime') && !require('fs').existsSync('/app/.env'))",
    ),
    'true',
  );
  c.save('production-image-check', image);
} else {
  for (const name of [
    'startup-results',
    'production-image-check',
    'seed-results',
  ])
    assert(c.fs.existsSync(c.path.join(c.directory, name + '.json')));
}
c.docker([
  'exec',
  readiness,
  'mkdir',
  '-p',
  '/app/scripts/local-runtime/validation',
]);
c.docker([
  'cp',
  'scripts/local-runtime/validation/.',
  `${readiness}:/app/scripts/local-runtime/validation/`,
]);
if (!resume) {
  const fixture = c.docker([
    'exec',
    readiness,
    'node',
    'scripts/local-runtime/validation/seed.cjs',
  ]);
  c.save('seed-results', JSON.parse(fixture));
}
c.docker([
  'cp',
  c.path.join(c.directory, 'seed-results.json'),
  `${readiness}:/tmp/runtime-fixture.json`,
]);
for (const script of ['http-baseline']) {
  const output = c.docker([
    'exec',
    readiness,
    'node',
    `scripts/local-runtime/validation/${script}.cjs`,
    ...(process.argv.includes('--resume-requests')
      ? ['--resume-requests']
      : []),
  ]);
  c.save(`${script}-results`, JSON.parse(output));
}
for (const [remote, local] of [
  ['runtime-fixture.json', 'synthetic-fixture.json'],
  ['http-state.json', 'http-state.json'],
])
  c.docker([
    'cp',
    `${readiness}:/tmp/${remote}`,
    c.path.join(c.directory, local),
  ]);
const before = JSON.parse(
  c.docker([
    'exec',
    readiness,
    'node',
    'scripts/local-runtime/validation/storage-snapshot.cjs',
  ]),
);
c.save('storage-before', before);
console.log(
  'Real Applicant/Provider fixture, exact/historical versions and clean production image: PASS.',
);

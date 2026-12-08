const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const c = require('./context.cjs');
const resume = process.argv.includes('--resume');
const resultPath = c.path.join(c.directory, 'hardening-results.json');
const results =
  resume && c.fs.existsSync(resultPath)
    ? JSON.parse(c.fs.readFileSync(resultPath))
    : [];
const container = (service) => `${c.config.LOCAL_PROJECT}-${service}-1`;
const node = (code) =>
  c.docker(['exec', container('readiness'), 'node', '-e', code]);
const serviceState = () =>
  JSON.parse(
    node(
      "require('http').get('http://readiness:8099/',r=>{let b='';r.on('data',x=>b+=x);r.on('end',()=>console.log(b))})",
    ),
  );
const workerPaused = () =>
  c.docker([
    'exec',
    container('worker'),
    'node',
    '-e',
    "console.log(require('fs').existsSync('/tmp/renyqo-worker-ready'))",
  ]) === 'false';
async function until(predicate, timeout = 100000) {
  const limit = Date.now() + timeout;
  for (;;) {
    try {
      if (await predicate()) return;
    } catch {
      /* Dependency restart is under test. */
    }
    if (Date.now() > limit) throw new Error('Bounded validation wait expired');
    await delay(1000);
  }
}
const probe = (file, ...args) =>
  JSON.parse(
    c.docker([
      'exec',
      container('readiness'),
      'node',
      `scripts/local-runtime/validation/${file}.cjs`,
      ...args,
    ]),
  );
function install() {
  c.docker([
    'exec',
    container('readiness'),
    'mkdir',
    '-p',
    '/app/scripts/local-runtime/validation',
  ]);
  c.docker([
    'cp',
    'scripts/local-runtime/validation/.',
    `${container('readiness')}:/app/scripts/local-runtime/validation/`,
  ]);
  c.docker([
    'cp',
    c.path.join(c.directory, 'http-state.json'),
    `${container('readiness')}:/tmp/http-state.json`,
  ]);
}
async function record(name, work) {
  const previous = results.find((row) => row.name === name && row.passed);
  if (previous) {
    console.log(`${name}: previously verified`);
    return previous.evidence;
  }
  const started = Date.now();
  const evidence = await work();
  results.push({
    name,
    passed: true,
    elapsedMs: Date.now() - started,
    evidence,
  });
  c.save('hardening-results', results);
  console.log(`${name}: PASS`);
  return evidence;
}
function assertCurrentImage() {
  const expected = c.docker([
    'image',
    'inspect',
    '--format',
    '{{.Id}}',
    c.config.LOCAL_IMAGE,
  ]);
  for (const service of ['api', 'worker', 'readiness'])
    assert.equal(
      c.docker(['inspect', '--format', '{{.Image}}', container(service)]),
      expected,
    );
}
module.exports = {
  ...c,
  c,
  resume,
  results,
  container,
  node,
  serviceState,
  workerPaused,
  until,
  probe,
  install,
  record,
  assertCurrentImage,
};

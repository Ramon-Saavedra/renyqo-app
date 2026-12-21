const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { revise } = require('./revise.cjs');
const { serviceNames } = require('./client-networks.cjs');
const { verifySuiteExecutionSource } = require('./execution-source.cjs');
const { guardFiles } = require('./linux-guard.cjs');
const {
  assertExecutionSource,
} = require('../../test/cross-stack/execution-preflight.cjs');
test('initial and revision linux guards share all execution infrastructure gates', () => {
  for (const name of [
    'client-networks',
    'client-proxy',
    'execution-source',
    'execution-preflight',
    'overlay-preflight',
    'runner-node',
    'revise',
  ])
    assert.ok(
      guardFiles().includes(
        `/verification/scripts/cross-stack/${name}.test.cjs`,
      ),
    );
  for (const file of ['build.cjs', 'run.cjs'])
    assert.match(
      fs.readFileSync(path.join(__dirname, file), 'utf8'),
      /require\('\.\/linux-guard\.cjs'\)\.guardFiles\(\)/,
    );
});
function fixture(t, suite) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cross-revise-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.mkdirSync(path.join(directory, 'private'));
  fs.mkdirSync(path.join(directory, 'evidence'));
  fs.writeFileSync(
    path.join(directory, 'private/compose.env'),
    'LOCAL_PROJECT=renyqo-cross-unit\n',
  );
  fs.writeFileSync(
    path.join(directory, 'evidence/execution-source.json'),
    '{"original":true}',
  );
  for (const file of ['gateway.cjs', 'client-proxy.cjs'])
    fs.copyFileSync(
      path.join(__dirname, '../../infra/cross-stack', file),
      path.join(directory, 'private', file),
    );
  return {
    directory,
    suite,
    project: 'renyqo-cross-unit',
    networkSubnet: '10.253.89.0/24',
  };
}
for (const suite of ['phase3a-realtime-repro', 'phase3a-focused', 'phase3b']) {
  test(`revision retains all selected client services and isolated source: ${suite}`, (t) => {
    const state = fixture(t, suite);
    const entry = revise(state, { containers: [] });
    const overlay = fs.readFileSync(state.activeOverlay, 'utf8');
    for (const service of serviceNames(suite))
      assert.match(overlay, new RegExp(`^  ${service}:`, 'm'));
    assert.equal(
      (overlay.match(/^ {2}client-/gm) || []).length,
      serviceNames(suite).length,
    );
    assert.match(overlay, /subnet: 10\.253\.89\.0\/24/);
    for (const name of ['fixture', 'runner', 'observer'])
      assert.match(overlay, new RegExp(`^  ${state.jobs[name]}:`, 'm'));
    assert.equal(
      fs.readFileSync(
        path.join(state.directory, 'evidence/execution-source.json'),
        'utf8',
      ),
      '{"original":true}',
    );
    const env = require('dotenv').parse(
      fs.readFileSync(path.join(state.directory, 'private/compose.env')),
    );
    assert.equal(
      env.CROSS_EXECUTION_SOURCE,
      entry.executionSourceFile.replaceAll('\\', '/'),
    );
    const expected = JSON.parse(fs.readFileSync(entry.executionSourceFile));
    verifySuiteExecutionSource(
      path.join(entry.directory, 'suite'),
      expected,
      suite,
    );
    const verified = assertExecutionSource(
      suite,
      path.join(entry.directory, 'suite'),
      entry.executionSourceFile,
    );
    assert.match(verified.manifestSha256, /^[a-f0-9]{64}$/);
    assert.throws(
      () =>
        assertExecutionSource(
          suite,
          path.join(entry.directory, 'suite'),
          path.join(state.directory, 'evidence/execution-source.json'),
        ),
      /EXECUTION_SOURCE_CONFIG_MISMATCH/,
    );
    for (const file of ['client-proxy.cjs', 'Dockerfile.runner'])
      assert.ok(
        fs.existsSync(
          path.join(entry.directory, 'verification/infra/cross-stack', file),
        ),
      );
    for (const file of ['env-file.cjs', 'storage-config.cjs'])
      assert.ok(
        fs.existsSync(
          path.join(
            entry.directory,
            'verification/scripts/local-runtime',
            file,
          ),
        ),
      );
  });
}
test('revision refuses running resources and preserves earlier revision inputs', (t) => {
  const state = fixture(t, 'phase3a-realtime-repro');
  assert.throws(
    () => revise(state, { containers: [{ running: true }] }),
    /STOPPED/,
  );
  const first = revise(state, { containers: [] });
  const original = fs.readFileSync(first.executionSourceFile);
  const second = revise(state, { containers: [] });
  assert.notEqual(second.directory, first.directory);
  assert.deepEqual(fs.readFileSync(first.executionSourceFile), original);
});

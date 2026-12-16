const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { applyOverlay } = require('./source-overlay.cjs');
const { networkOverlay } = require('./network-subnet.cjs');
test('explicit validation subnet is bounded private IPv4 data and leaves default configuration intact', () => {
  assert.equal(networkOverlay(undefined), '');
  assert.match(
    networkOverlay('10.254.224.0/24'),
    /subnet: 10\.254\.224\.0\/24/,
  );
  for (const value of [
    '0.0.0.0/0',
    '8.8.8.0/24',
    '10.256.0.0/24',
    '10.01.0.0/24',
    '10.1.1.0/16',
    '10.1.1.0/24\nextra',
  ])
    assert.throws(
      () => networkOverlay(value),
      /PRIVATE_VALIDATION_SUBNET_REQUIRED/,
    );
});
test('explicit product overlay copies exact source and records new migrations; rejects unrelated paths', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cross-source-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source'),
    target = path.join(root, 'target');
  fs.mkdirSync(path.join(source, 'src'), { recursive: true });
  fs.mkdirSync(path.join(target, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(source, 'src/test.ts'),
    'actual uncommitted source',
  );
  fs.writeFileSync(path.join(target, 'src/obsolete.ts'), 'removed');
  const result = applyOverlay(source, target, [
    'src/test.ts',
    'src/obsolete.ts',
  ]);
  assert.equal(
    fs.readFileSync(path.join(target, 'src/test.ts'), 'utf8'),
    'actual uncommitted source',
  );
  assert.match(result[0].sha256, /^[a-f0-9]{64}$/);
  assert.equal(result[1].deleted, true);
  for (const name of ['.env', 'src/../.env', '../src/test.ts', 'package.json'])
    assert.throws(() => applyOverlay(source, target, [name]), /PATH_REFUSED/);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { command, resetCancellation } = require('./process.cjs');

const script = (body) => ['-e', body];

test('structured stdout stays parseable when stderr carries warnings', async () => {
  resetCancellation();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'renyqo-process-'));
  const log = path.join(directory, 'command.log');
  try {
    const result = await command(
      process.execPath,
      script(
        'process.stdout.write(\'{"id":"abc123","ok":true}\\n\');process.stderr.write(\'WARNING: legacy daemon\\n{"id":"not-stdout"}\\n\');',
      ),
      { log },
    );
    assert.equal(result.code, 0);
    assert.deepEqual(JSON.parse(result.output), { id: 'abc123', ok: true });
    assert.equal(result.output.includes('WARNING'), false);
    assert.equal(result.output.includes('not-stdout'), false);
    assert.match(result.stderr, /WARNING: legacy daemon/);
    const logged = fs.readFileSync(log, 'utf8');
    assert.match(logged, /abc123/);
    assert.match(logged, /WARNING: legacy daemon/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('container id is taken from stdout and a stderr warning is not an id', async () => {
  resetCancellation();
  const result = await command(
    process.execPath,
    script(
      "process.stdout.write('sha256:0123456789abcdef\\n');process.stderr.write('WARNING: platform mismatch\\n');",
    ),
  );
  assert.equal(result.code, 0);
  assert.equal(result.output.trim(), 'sha256:0123456789abcdef');
  assert.match(result.stderr, /WARNING: platform mismatch/);
});

test('failed execution preserves the exit code and stderr diagnostic', async () => {
  resetCancellation();
  await assert.rejects(
    command(
      process.execPath,
      script(
        "process.stdout.write('{\"partial\":true}\\n');process.stderr.write('boom\\n');process.exit(3);",
      ),
    ),
    (error) => {
      assert.equal(error.message, 'CROSS_COMMAND_FAILED');
      assert.equal(error.exitCode, 3);
      assert.equal(error.program, process.execPath);
      assert.match(error.stderr, /^boom\n$/);
      return true;
    },
  );
  const allowed = await command(
    process.execPath,
    script(
      "process.stdout.write('deadbeef\\n');process.stderr.write('WARNING: failed create\\n');process.exit(1);",
    ),
    { allowFailure: true },
  );
  assert.equal(allowed.code, 1);
  assert.equal(allowed.output.trim(), 'deadbeef');
  assert.match(allowed.stderr, /WARNING: failed create/);
});

test('docker and compose read commands keep machine output on stdout', async () => {
  resetCancellation();
  const ids = await command('docker', [
    'ps',
    '-aq',
    '--no-trunc',
    '--filter',
    'label=io.renyqo.process-separation=absent',
  ]);
  assert.equal(ids.code, 0);
  for (const id of ids.output.trim().split(/\s+/).filter(Boolean))
    assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(ids.output.includes(ids.stderr), ids.stderr.length === 0);

  const version = await command('docker', [
    'version',
    '--format',
    '{{json .Client.Version}}',
  ]);
  assert.equal(typeof JSON.parse(version.output), 'string');
  assert.equal(version.stderr.includes(JSON.parse(version.output)), false);

  const compose = await command('docker', [
    'compose',
    'version',
    '--format',
    'json',
  ]);
  const parsed = JSON.parse(compose.output);
  assert.equal(typeof parsed.version, 'string');
  assert.equal(compose.output.includes(compose.stderr), compose.stderr === '');

  await assert.rejects(
    command('docker', [
      'inspect',
      'renyqo-process-separation-missing-container',
    ]),
    (error) => {
      assert.equal(error.message, 'CROSS_COMMAND_FAILED');
      assert.equal(error.exitCode, 1);
      assert.match(error.stderr, /No such object|not found|error/i);
      return true;
    },
  );
});

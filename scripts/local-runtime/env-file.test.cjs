const { test: nodeTest } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const dotenv = require('dotenv');
const { serializeEnv, writeEnv } = require('./env-file.cjs');

nodeTest(
  'dotenv preserves Windows and Linux paths and generated env values',
  () => {
    const values = {
      NODE_EXTRA_CA_CERTS: path.win32.join(
        'C:\\Users\\runtime user',
        'renyqo',
        'certs',
        'ca.crt',
      ),
      LINUX_CA: path.posix.join(
        '/home/runtime user',
        'renyqo',
        'certs',
        'ca.crt',
      ),
      UNC_PATH: '\\\\server\\runtime\\new-folder\\ca.crt',
      TRAILING_SLASH: 'C:\\runtime\\',
      SECRET: 'literal\\n\\r\\t # $HOME ${PASSWORD} "quoted"',
      APOSTROPHE: "runtime user's value # retained",
      JSON: '{"name":"local","path":"C:\\runtime\\new"}',
      MULTILINE: 'line one\nline two',
      EMPTY: '',
      DATABASE_URL: 'postgresql://api:p%22%27%5C@localhost:5433/renyqo_dev',
      PORT: '4567',
      LOCAL_DISPOSABLE: 'false',
    };
    const serialized = serializeEnv(values);
    assert.deepEqual(dotenv.parse(serialized), values);
    assert.deepEqual(dotenv.parse(serialized, { fast: true }), values);
    // Demonstrate the production regression with the actual parser.
    assert.notEqual(
      dotenv.parse(
        `NODE_EXTRA_CA_CERTS=${JSON.stringify(values.NODE_EXTRA_CA_CERTS)}\n`,
      ).NODE_EXTRA_CA_CERTS,
      values.NODE_EXTRA_CA_CERTS,
    );
  },
);

nodeTest(
  'env writers reject lossy values without leaking them or overwriting files',
  () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'renyqo-env-test-'),
    );
    try {
      const file = path.join(directory, 'api.env');
      for (const value of [
        'private\rvalue',
        'private\0value',
        'private\'"value',
      ]) {
        assert.throws(() => writeEnv(file, { SECRET: value }), {
          message: 'ENV_VALUE_NOT_REPRESENTABLE',
        });
        assert.equal(fs.existsSync(file), false);
      }
      assert.throws(
        () => serializeEnv({ 'INVALID\nKEY': 'private' }),
        /ENV_KEY_INVALID/,
      );
      writeEnv(file, { SECRET: 'original' });
      assert.throws(() => writeEnv(file, { SECRET: 'replacement' }), {
        code: 'EEXIST',
      });
      assert.deepEqual(dotenv.parse(fs.readFileSync(file)), {
        SECRET: 'original',
      });
      assert.equal(require('./backup-files.cjs').writeEnv, writeEnv);
    } finally {
      assert.equal(path.dirname(directory), os.tmpdir());
      fs.rmSync(directory, { recursive: true });
    }
  },
);

nodeTest(
  'initialization generates a usable native CA path without replacing an existing profile',
  () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "renyqo-runtime user's env-"),
    );
    try {
      const scripts = path.join(directory, 'scripts', 'local-runtime');
      fs.mkdirSync(scripts, { recursive: true });
      for (const file of [
        'initialize.cjs',
        'env-file.cjs',
        'storage-config.cjs',
      ])
        fs.copyFileSync(path.join(__dirname, file), path.join(scripts, file));
      const initialize = () =>
        execFileSync(
          process.execPath,
          [
            '-e',
            "require('./scripts/local-runtime/initialize.cjs').initialize('regression', true)",
          ],
          {
            cwd: directory,
            env: {
              ...process.env,
              NODE_PATH: path.resolve(__dirname, '../../node_modules'),
            },
            stdio: 'pipe',
          },
        );
      initialize();
      const profile = path.join(directory, '.local-runtime', 'regression');
      const ca = path.join(profile, 'certs', 'ca.crt');
      fs.writeFileSync(ca, 'synthetic CA path fixture');
      const apiFile = path.join(profile, 'api.env');
      const api = dotenv.parse(fs.readFileSync(apiFile));
      assert.equal(api.NODE_EXTRA_CA_CERTS, ca.replaceAll('\\', '/'));
      assert.equal(
        fs.readFileSync(api.NODE_EXTRA_CA_CERTS, 'utf8'),
        'synthetic CA path fixture',
      );
      assert.equal(api.NODE_TLS_REJECT_UNAUTHORIZED, undefined);
      for (const name of [
        'worker.env',
        'verifier.env',
        'migration.env',
        'compose.env',
        'storage.env',
      ]) {
        const env = dotenv.parse(fs.readFileSync(path.join(profile, name)));
        assert.deepEqual(dotenv.parse(serializeEnv(env)), env);
        if (name === 'worker.env' || name === 'verifier.env')
          assert.equal(env.NODE_EXTRA_CA_CERTS, '/local-ca.crt');
      }
      const original = fs.readFileSync(apiFile);
      const key = fs.readFileSync(path.join(profile, 'storage.env'));
      assert.throws(initialize, /Profile already initialized/);
      assert.deepEqual(fs.readFileSync(apiFile), original);
      assert.deepEqual(fs.readFileSync(path.join(profile, 'storage.env')), key);
    } finally {
      assert.equal(path.dirname(directory), os.tmpdir());
      fs.rmSync(directory, { recursive: true });
    }
  },
);

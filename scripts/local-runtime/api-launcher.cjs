const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { X509Certificate } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const dotenv = require('dotenv');
const { acquire } = require('./startup-lock.cjs');

function apiEnvironment(directory, config, ambient = process.env) {
  const env = dotenv.parse(fs.readFileSync(path.join(directory, 'api.env')));
  try {
    const database = new URL(env.DATABASE_URL);
    if (
      config.LOCAL_DISPOSABLE !== 'false' ||
      env.NODE_ENV !== 'development' ||
      !['localhost', '127.0.0.1'].includes(database.hostname) ||
      database.port !== '5433' ||
      database.pathname !== '/renyqo_dev' ||
      !database.password ||
      !database.username ||
      Object.keys(env).some((key) =>
        /^(MIGRATION_|DOCUMENT_WORKER_DATABASE|APPLICATION_DATABASE|E2E_|NODE_OPTIONS|NODE_TLS_REJECT_UNAUTHORIZED|AWS_PROFILE|AWS_CONFIG_FILE|AWS_SHARED_CREDENTIALS_FILE|AWS_SESSION_TOKEN)/.test(
          key,
        ),
      ) ||
      env.AWS_ENDPOINT_URL_S3 !==
        `https://127.0.0.1:${config.LOCAL_STORAGE_PORT}` ||
      env.LOCAL_S3_ENDPOINT !== env.AWS_ENDPOINT_URL_S3 ||
      !/^renyqo-local-[a-f0-9]{16}$/.test(env.AWS_ACCESS_KEY_ID || '') ||
      !/^[a-f0-9]{64}$/.test(env.AWS_SECRET_ACCESS_KEY || '') ||
      !path.isAbsolute(env.NODE_EXTRA_CA_CERTS) ||
      !new X509Certificate(fs.readFileSync(env.NODE_EXTRA_CA_CERTS)).ca ||
      !/^\d+$/.test(env.PORT || '') ||
      !Number.isInteger(Number(env.PORT)) ||
      Number(env.PORT) < 1 ||
      Number(env.PORT) > 65535 ||
      fs.existsSync(path.join(directory, '.env'))
    )
      throw new Error('invalid');
  } catch {
    throw new Error('API_CONFIGURATION_INVALID');
  }
  const inherited = Object.fromEntries(
    Object.entries(ambient).filter(([key]) =>
      /^(PATH|SystemRoot|WINDIR|TEMP|TMP|HOME|USERPROFILE|COMSPEC)$/i.test(key),
    ),
  );
  return { ...inherited, ...env, PORT: String(Number(env.PORT)) };
}

function assertPortAvailable(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(new Error('API_PORT_IN_USE')));
    server.listen({ port: Number(port), exclusive: true }, () =>
      server.close(resolve),
    );
  });
}

async function stopChild(child, timeout = 15000, confirmationTimeout = 5000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  return new Promise((resolve, reject) => {
    let graceTimer, confirmationTimer;
    const finished = () => child.exitCode !== null || child.signalCode !== null;
    const cleanup = () => {
      clearTimeout(graceTimer);
      clearTimeout(confirmationTimer);
      child.removeListener('exit', onExit);
      child.removeListener('error', onError);
    };
    const onExit = () => {
      cleanup();
      resolve();
    };
    // A failed send/kill is not proof of process death. Keep waiting for exit,
    // bounded by the deadlines, rather than releasing ownership on 'error'.
    const onError = () => {};
    child.on('exit', onExit);
    child.on('error', onError);
    graceTimer = setTimeout(() => {
      if (finished()) return onExit();
      console.error(
        `API shutdown exceeded ${timeout} ms; force-terminating the owned API child.`,
      );
      confirmationTimer = setTimeout(() => {
        if (finished()) return onExit();
        cleanup();
        reject(new Error('API_TERMINATION_UNCONFIRMED'));
      }, confirmationTimeout);
      // SIGKILL cannot be caught on POSIX and also force-terminates on Windows.
      // Use this ChildProcess handle only, never a process group/tree or PID list.
      try {
        child.kill('SIGKILL');
      } catch {
        /* Await exit or fail closed. */
      }
    }, timeout);
    try {
      if (child.connected) child.send('shutdown', () => {});
    } catch {
      /* The same bounded termination path handles a failed IPC send. */
    }
  });
}

function createReloadController({
  stop,
  start,
  onError,
  onSettled = () => {},
}) {
  let latest,
    current,
    closed = false,
    chain = Promise.resolve();
  return {
    accept(entry) {
      latest = entry;
      chain = chain
        .then(async () => {
          if (closed || !latest || latest === current) return;
          await stop();
          // A newer failed compilation cancels the queued build. If shutdown had
          // already begun, restart the last complete working snapshot instead.
          const target = latest || current;
          if (!closed && target) {
            start(target);
            current = target;
          }
        })
        .catch(onError)
        .finally(() => onSettled([current, latest]));
    },
    invalidate() {
      latest = undefined;
    },
    idle() {
      return chain;
    },
    async close() {
      closed = true;
      await chain;
      await stop();
    },
  };
}

async function launchApi({ root, directory, config, profile, watch, debug }) {
  let release,
    watcher,
    compiler,
    reload,
    child,
    stopping = false,
    restarting = false;
  let env;
  const report = (error) => {
    const help = {
      RUNTIME_STARTUP_LOCKED: `Another native API launcher owns port ${env?.PORT}. Stop it first. After verifying no launcher/API remains, use npm run local:runtime -- api-unlock ${profile} --confirm-idle.`,
      API_PORT_IN_USE: `Port ${env?.PORT} is already occupied. Gracefully stop the existing backend before launching another.`,
      DEBUG_PORT_IN_USE:
        'Debug port 127.0.0.1:9229 is occupied. Stop the existing debugger before starting another.',
      API_CONFIGURATION_INVALID:
        'Invalid API profile. Check api.env, the CA and storage endpoint; do not regenerate keys or use root .env.',
      API_TERMINATION_UNCONFIRMED: `API termination could not be confirmed (owned pid ${child?.pid}). The exclusive lock is retained. Inspect the process/permissions and retry Ctrl+C; do not unlock while an API or launcher remains.`,
    };
    console.error(
      help[error.message] ||
        'API startup failed. Check compiler/API diagnostics and run npm run local:runtime -- health ' +
          profile +
          '.',
    );
    process.exitCode = 1;
  };
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    watcher?.close();
    try {
      if (reload) await reload.close();
      else await stopChild(child);
      compiler?.close();
      release?.();
      release = undefined;
      process.removeListener('SIGINT', shutdown);
      process.removeListener('SIGTERM', shutdown);
      process.removeListener('SIGHUP', shutdown);
    } catch (error) {
      // Retain both ownership and the running API's files if exit is unconfirmed.
      // Keep the signal handlers so the operator can retry after fixing the cause.
      report(error);
      stopping = false;
    }
  };
  const start = (entry) => {
    const args = ['--enable-source-maps'];
    if (debug) args.push('--inspect=127.0.0.1:9229');
    args.push(path.join(__dirname, 'api-process.cjs'));
    if (entry) args.push(entry);
    child = spawn(process.execPath, args, {
      env,
      cwd: directory,
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      windowsHide: true,
    });
    console.log(`Native API started (pid ${child.pid}, profile ${profile}).`);
    child.on('error', report);
    child.on('exit', (code) => {
      if (!restarting && !stopping) {
        process.exitCode = code || 1;
        void shutdown();
      }
    });
  };
  try {
    env = apiEnvironment(directory, config);
    release = acquire(`native-api:${env.PORT}`);
    await assertPortAvailable(env.PORT);
    if (debug) {
      try {
        await assertPortAvailable(9229);
      } catch {
        throw new Error('DEBUG_PORT_IN_USE');
      }
    }
    const preflight = spawnSync(
      process.execPath,
      [path.join(__dirname, 'api-process.cjs'), '--check'],
      {
        env,
        cwd: directory,
        stdio: 'inherit',
        windowsHide: true,
        timeout: 20000,
      },
    );
    if (preflight.status !== 0) throw new Error('API_PREFLIGHT_FAILED');
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
      process.on(signal, shutdown);
    if (!watch) {
      start();
      return;
    }
    const ts = require('typescript');
    compiler = require('./api-compiler.cjs').createApiCompiler(root, directory);
    reload = createReloadController({
      stop: async () => {
        restarting = true;
        try {
          await stopChild(child);
          child = undefined;
        } finally {
          restarting = false;
        }
      },
      start,
      onError: report,
      onSettled: (entries) => compiler.prune(entries),
    });
    const host = ts.createWatchCompilerHost(
      path.join(root, 'tsconfig.build.json'),
      { noEmitOnError: true },
      ts.sys,
      ts.createEmitAndSemanticDiagnosticsBuilderProgram,
      (diagnostic) =>
        console.error(
          ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
        ),
      (diagnostic) =>
        console.log(
          ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
        ),
    );
    host.afterProgramCreate = (program) => {
      reload.invalidate();
      try {
        const entry = compiler.emit(
          program,
          ts.createDiagnosticReporter(ts.sys, true),
        );
        if (entry) {
          console.log('Compilation and asset publication succeeded.');
          reload.accept(entry);
        } else
          console.log(
            'Compilation not published; keeping the last working API.',
          );
      } catch (error) {
        report(error);
      }
    };
    watcher = ts.createWatchProgram(host);
  } catch (error) {
    report(error);
    await shutdown();
  }
}

module.exports = {
  apiEnvironment,
  assertPortAvailable,
  stopChild,
  createReloadController,
  launchApi,
};

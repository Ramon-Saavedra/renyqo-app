const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const dotenv = require('dotenv');
const root = path.resolve(__dirname, '../../..');
const profile = process.argv[2];
if (!/^[a-z0-9-]+$/.test(profile || ''))
  throw new Error('Isolated profile required');
const directory = path.join(root, '.local-runtime', profile);
const config = dotenv.parse(
  fs.readFileSync(path.join(directory, 'compose.env')),
);
if (
  config.LOCAL_DISPOSABLE !== 'true' ||
  !config.LOCAL_PROJECT.startsWith('renyqo-val-') ||
  config.LOCAL_DB_VOLUME !== `${config.LOCAL_PROJECT}-data`
)
  throw new Error('Disposable volume/profile required');
const docker = (args, options = {}) =>
  execFileSync('docker', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 240000,
    ...options,
  }).trim();
const composeArgs = [
  'compose',
  '--env-file',
  path.join(directory, 'compose.env'),
  '-f',
  'infra/local/compose.yml',
  '-f',
  'infra/local/validation.yml',
  '--profile',
  'validation',
];
const compose = (...args) => docker([...composeArgs, ...args]);
function save(name, value) {
  fs.writeFileSync(
    path.join(directory, name + '.json'),
    JSON.stringify(value, null, 2),
  );
}
function labelled(args) {
  return [
    ...args,
    '--label',
    'io.renyqo.project=renyqo-app',
    '--label',
    `io.renyqo.run=${config.LOCAL_PROJECT}`,
    '--label',
    'io.renyqo.purpose=validation',
    '--label',
    'io.renyqo.disposable=true',
  ];
}
module.exports = {
  fs,
  path,
  root,
  profile,
  directory,
  config,
  docker,
  compose,
  save,
  labelled,
};

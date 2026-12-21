const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('cross-stack runner image pins Node.js 22.24.0', () => {
  const dockerfilePath = [
    path.join(__dirname, '../../infra/cross-stack/Dockerfile.runner'),
    path.join(__dirname, '../../../suite/Dockerfile'),
  ].find((candidate) => fs.existsSync(candidate));
  assert.ok(dockerfilePath, 'Dockerfile.runner snapshot is unavailable');
  const dockerfile = fs.readFileSync(dockerfilePath, 'utf8');
  assert.match(
    dockerfile,
    /^FROM node:22\.24\.0-bookworm@sha256:[a-f0-9]{64}/m,
  );
  assert.doesNotMatch(dockerfile, /playwright:v1\.65\.2-noble/);
  assert.match(dockerfile, /ARG NSS_VERSION=2:3\.87\.1-1\+deb12u4/);
  assert.match(dockerfile, /libnss3-tools=\$NSS_VERSION/);
  assert.match(dockerfile, /libnss3=\$NSS_VERSION/);
  assert.match(dockerfile, /apt-cache policy libnss3-tools/);
});

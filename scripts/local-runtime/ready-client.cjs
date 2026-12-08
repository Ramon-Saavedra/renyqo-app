const http = require('node:http');
const fs = require('node:fs');

function ready() {
  return new Promise((resolve, reject) => {
    const request = http.get(
      'http://readiness:8099/',
      { timeout: 2000 },
      (response) => {
        response.resume();
        response.on('end', () =>
          response.statusCode === 200
            ? resolve()
            : reject(new Error('LOCAL_RUNTIME_NOT_READY')),
        );
      },
    );
    request.on('timeout', () =>
      request.destroy(new Error('LOCAL_RUNTIME_NOT_READY')),
    );
    request.on('error', reject);
  });
}
if (require.main === module)
  void ready()
    .then(() => {
      if (process.argv[2] === 'worker') {
        const stamp = Number(
          fs.readFileSync('/tmp/renyqo-worker-ready', 'utf8'),
        );
        if (Date.now() - stamp > 45000) throw new Error('WORKER_NOT_READY');
      }
    })
    .catch(() => {
      process.exitCode = 1;
    });
module.exports = { ready };

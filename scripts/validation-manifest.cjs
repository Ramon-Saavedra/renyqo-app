// Reproducible evidence for an uncommitted tree, including new files.
// Usage: snapshot <file> | verify <snapshot> | seal <snapshot> <file> <results...>
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const git = args => execFileSync('git', args, { encoding: 'utf8' }).trim();
function output(file, value) {
  const target = path.resolve(file);
  if (!target.startsWith(path.resolve('.tmp') + path.sep))
    throw new Error('Manifest output must be under .tmp');
  fs.writeFileSync(target, JSON.stringify(value, null, 2) + '\n');
}
function tree() {
  const names = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
    .split('\0').filter(name => name && fs.existsSync(name)).sort();
  const files = Object.fromEntries(names.map(name => [name, hash(fs.readFileSync(name))]));
  // Documentation is finalized from results after execution; all executable
  // inputs, CI/config, migrations, tests and scripts must remain identical.
  const inputs = Object.fromEntries(Object.entries(files).filter(([name]) =>
    !name.startsWith('docs/') && !name.endsWith('.md')));
  return { files, inputDigest: hash(JSON.stringify(inputs)), treeDigest: hash(JSON.stringify(files)) };
}
const [mode, snapshot, target, ...results] = process.argv.slice(2);
try {
  const current = tree();
  if (mode === 'snapshot') {
    output(snapshot, { createdAt: new Date().toISOString(), head: git(['rev-parse', 'HEAD']),
      branch: git(['branch', '--show-current']), node: process.version, ...current });
    console.log(`Validation inputs: ${current.inputDigest}`);
  } else {
    const baseline = JSON.parse(fs.readFileSync(snapshot, 'utf8'));
    if (baseline.inputDigest !== current.inputDigest)
      throw new Error('Executable validation inputs changed since snapshot');
    if (mode === 'verify') console.log(`Unchanged validation inputs: ${current.inputDigest}`);
    else if (mode === 'seal') {
      const evidence = results.map(file => {
        const bytes = fs.readFileSync(file);
        let summary;
        try {
          const value = JSON.parse(bytes);
          summary = value.testResults ? {
            success: value.success, startTime: value.startTime,
            suites: value.numPassedTestSuites, tests: value.numPassedTests,
            failedTests: value.numFailedTests, pendingTests: value.numPendingTests,
            openHandles: value.openHandles?.length,
          } : value;
        } catch { summary = 'See hashed log'; }
        return { file, sha256: hash(bytes), summary };
      });
      output(target, { sealedAt: new Date().toISOString(), baseline, finalTree: current, evidence });
      console.log(`Sealed ${evidence.length} evidence files; tree ${current.treeDigest}`);
    } else throw new Error('Expected snapshot, verify or seal');
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }

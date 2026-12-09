const { test: nodeTest } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const { createApiCompiler } = require('./api-compiler.cjs');

function fixture(work) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'renyqo-compiler-'));
  const cwd = process.cwd();
  let compiler;
  try {
    process.chdir(root);
    fs.mkdirSync('src/worker', { recursive: true });
    fs.mkdirSync('profile');
    fs.mkdirSync('dist');
    fs.writeFileSync('src/main.ts', "export { value } from './value';\n");
    fs.writeFileSync('src/value.ts', 'export const value = 1;\n');
    fs.writeFileSync('src/worker/check.sql', 'SELECT 1;\n');
    fs.writeFileSync('dist/stale.js', 'throw Error("stale");');
    fs.writeFileSync(
      'nest-cli.json',
      JSON.stringify({
        sourceRoot: 'src',
        compilerOptions: { deleteOutDir: true, assets: ['worker/*.sql'] },
      }),
    );
    const options = {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
      rootDir: path.join(root, 'src'),
      outDir: path.join(root, 'dist'),
      types: [],
      incremental: true,
      tsBuildInfoFile: path.join(root, 'dist/.tsbuildinfo'),
      sourceMap: true,
      declaration: true,
      skipLibCheck: true,
    };
    let previous;
    const build = (overrides = {}) => {
      const currentOptions = { ...options, ...overrides };
      const names = [
        'src/main.ts',
        ...(fs.existsSync('src/value.ts') ? ['src/value.ts'] : []),
      ].map((f) => path.join(root, f));
      previous = ts.createEmitAndSemanticDiagnosticsBuilderProgram(
        names,
        currentOptions,
        ts.createIncrementalCompilerHost(currentOptions),
        previous,
      );
      return previous;
    };
    compiler = createApiCompiler(root, path.join(root, 'profile'));
    work({ compiler, build, root });
  } finally {
    compiler?.close();
    process.chdir(cwd);
    assert.equal(path.dirname(root), os.tmpdir());
    fs.rmSync(root, { recursive: true });
  }
}

nodeTest(
  'complete emit snapshots preserve assets/maps/declarations, incremental updates and source deletion',
  () =>
    fixture(({ compiler, build, root }) => {
      // Warm the ordinary output/cache first, as a preceding Nest build would.
      build().emit();
      let entry = compiler.emit(build(), () => {});
      assert(entry);
      assert.equal(require(entry).value, 1);
      assert.equal(
        fs.existsSync(path.join(path.dirname(entry), 'stale.js')),
        false,
      );
      assert.equal(
        fs.readFileSync(
          path.join(path.dirname(entry), 'worker/check.sql'),
          'utf8',
        ),
        'SELECT 1;\n',
      );
      assert(fs.existsSync(path.join(path.dirname(entry), 'main.d.ts')));
      const map = JSON.parse(fs.readFileSync(entry + '.map'));
      assert.equal(
        path.resolve(path.dirname(entry), map.sources[0]),
        path.join(root, 'src/main.ts'),
      );
      const previous = entry;
      fs.writeFileSync('src/value.ts', 'export const value = 2;\n');
      entry = compiler.emit(build(), () => {});
      assert.equal(require(entry).value, 2);
      assert.equal(require(previous).value, 1);
      fs.writeFileSync('src/main.ts', 'export const value = 3;\n');
      fs.unlinkSync('src/value.ts');
      entry = compiler.emit(build(), () => {});
      assert.equal(require(entry).value, 3);
      assert.equal(
        fs.existsSync(path.join(path.dirname(entry), 'value.js')),
        false,
      );
      // An unreferenced root deletion can otherwise emit only build info.
      fs.writeFileSync('src/value.ts', 'export const value = 5;\n');
      entry = compiler.emit(build(), () => {});
      assert(fs.existsSync(path.join(path.dirname(entry), 'value.js')));
      fs.unlinkSync('src/value.ts');
      entry = compiler.emit(build(), () => {});
      assert(entry);
      assert.equal(
        fs.existsSync(path.join(path.dirname(entry), 'value.js')),
        false,
      );
      compiler.prune([entry]);
      assert.equal(fs.existsSync(previous), false);
    }),
);

nodeTest(
  'diagnostic errors, skipped/failed emit, noEmit and declaration-only builds cannot publish; corrections recover',
  () =>
    fixture(({ compiler, build }) => {
      const working = compiler.emit(build(), () => {});
      fs.writeFileSync(
        'src/value.ts',
        'export const value: number = "invalid";\n',
      );
      const errors = [];
      assert.equal(
        compiler.emit(build(), (d) => errors.push(d)),
        undefined,
      );
      assert(errors.length);
      assert.equal(require(working).value, 1);
      fs.writeFileSync('src/value.ts', 'export const value = 2;\n');
      for (const result of [
        { emitSkipped: true, diagnostics: [] },
        { emitSkipped: false, diagnostics: [] },
        {
          emitSkipped: false,
          diagnostics: [
            {
              category: ts.DiagnosticCategory.Error,
              code: 9999,
              messageText: 'synthetic emit failure',
            },
          ],
        },
      ]) {
        const builder = build();
        const program = builder.getProgram(),
          emit = program.emit;
        // Force the full-emission path to inspect the actual EmitResult gate.
        const fresh = createApiCompiler(process.cwd(), path.resolve('profile'));
        try {
          program.emit = () => result;
          assert.equal(
            fresh.emit(builder, () => {}),
            undefined,
          );
        } finally {
          program.emit = emit;
          fresh.close();
        }
      }
      assert.equal(
        compiler.emit(build({ noEmit: true }), () => {}),
        undefined,
      );
      assert.equal(
        compiler.emit(build({ emitDeclarationOnly: true }), () => {}),
        undefined,
      );
      const recovered = compiler.emit(build(), () => {});
      assert.equal(require(recovered).value, 2);
    }),
);

nodeTest(
  'partial snapshot write failure cannot affect the running output and the next compilation recovers',
  (t) =>
    fixture(({ compiler, build }) => {
      const working = compiler.emit(build(), () => {});
      fs.writeFileSync('src/value.ts', 'export const value = 4;\n');
      const write = fs.writeFileSync;
      const mock = t.mock.method(fs, 'writeFileSync', (file, ...args) => {
        if (
          String(file).includes('generation-') &&
          String(file).endsWith('value.js')
        )
          throw new Error('synthetic write failure');
        return write(file, ...args);
      });
      try {
        assert.throws(
          () => compiler.emit(build(), () => {}),
          /synthetic write failure/,
        );
      } finally {
        mock.mock.restore();
      }
      assert.equal(require(working).value, 1);
      const recovered = compiler.emit(build(), () => {});
      assert.equal(require(recovered).value, 4);
    }),
);

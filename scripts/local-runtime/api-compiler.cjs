const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { AssetsManager } = require('@nestjs/cli/lib/compiler/assets-manager');
const { BaseCompiler } = require('@nestjs/cli/lib/compiler/base-compiler');
const {
  PluginsLoader,
} = require('@nestjs/cli/lib/compiler/plugins/plugins-loader');
const {
  tsconfigPathsBeforeHookFactory,
} = require('@nestjs/cli/lib/compiler/hooks/tsconfig-paths.hook');

// Reuse Nest's plugin/path transforms and asset copier. Publish only complete
// snapshots: a running API must never read files from a compilation in progress.
function createApiCompiler(root, directory) {
  const configuration = JSON.parse(
    fs.readFileSync(path.join(root, 'nest-cli.json')),
  );
  const plugins = new BaseCompiler(new PluginsLoader()).loadPlugins(
    configuration,
    path.join(root, 'tsconfig.build.json'),
  );
  const owned = fs.mkdtempSync(path.join(directory, 'api-build-'));
  let outputs = new Map(),
    fullEmit = true;
  const remove = (target) => {
    if (path.dirname(target) !== owned)
      throw new Error('UNSAFE_API_BUILD_PATH');
    fs.rmSync(target, { recursive: true });
  };
  return {
    emit(builder, reportDiagnostic) {
      const program = builder.getProgram();
      const options = program.getCompilerOptions();
      const diagnostics = ts.getPreEmitDiagnostics(program);
      diagnostics.forEach(reportDiagnostic);
      if (
        diagnostics.some((d) => d.category === ts.DiagnosticCategory.Error) ||
        options.noEmit ||
        options.emitDeclarationOnly
      )
        return;
      const next = fullEmit ? new Map() : new Map(outputs);
      const sources = new Set(
        program.getSourceFiles().map((f) => path.resolve(f.fileName)),
      );
      let removed = false;
      for (const [file, value] of next) {
        if (
          value.sources.length &&
          !value.sources.some((source) => sources.has(source))
        ) {
          next.delete(file);
          removed = true;
        }
      }
      const paths = tsconfigPathsBeforeHookFactory(options);
      const transforms = {
        before: [paths, ...plugins.beforeHooks.map((h) => h(program))],
        after: plugins.afterHooks.map((h) => h(program)),
        afterDeclarations: [
          paths,
          ...plugins.afterDeclarationsHooks.map((h) => h(program)),
        ],
      };
      let written = 0;
      const write = (file, text, bom, _onError, sourceFiles) => {
        if (file.endsWith('.tsbuildinfo')) return;
        written++;
        next.set(path.resolve(file), {
          text: (bom ? '\uFEFF' : '') + text,
          sources: (sourceFiles || []).map((f) => path.resolve(f.fileName)),
        });
      };
      let snapshot;
      try {
        const result = (fullEmit || removed ? program : builder).emit(
          undefined,
          write,
          undefined,
          undefined,
          transforms,
        );
        result.diagnostics.forEach(reportDiagnostic);
        if (
          result.emitSkipped ||
          result.diagnostics.some(
            (d) => d.category === ts.DiagnosticCategory.Error,
          )
        ) {
          fullEmit = true;
          return;
        }
        if (!written) return;
        const outDir = path.resolve(options.outDir || path.join(root, 'dist'));
        const entry = path.join(
          outDir,
          `${configuration.entryFile || 'main'}.js`,
        );
        if (!next.has(entry)) {
          fullEmit = true;
          return;
        }
        snapshot = fs.mkdtempSync(path.join(owned, 'generation-'));
        for (const [file, value] of next) {
          const relative = path.relative(outDir, file);
          if (relative.startsWith('..') || path.isAbsolute(relative))
            throw new Error('API_EMIT_OUTSIDE_OUTPUT');
          const destination = path.join(snapshot, relative);
          let text = value.text;
          if (file.endsWith('.map')) {
            const map = JSON.parse(text);
            map.sources = map.sources.map((source) =>
              path
                .relative(
                  path.dirname(destination),
                  path.resolve(
                    path.dirname(file),
                    map.sourceRoot || '',
                    source,
                  ),
                )
                .replaceAll('\\', '/'),
            );
            map.sourceRoot = '';
            text = JSON.stringify(map);
          }
          fs.mkdirSync(path.dirname(destination), { recursive: true });
          fs.writeFileSync(destination, text);
        }
        new AssetsManager().copyAssets(
          configuration,
          undefined,
          snapshot,
          false,
        );
        outputs = next;
        fullEmit = false;
        return path.join(snapshot, path.relative(outDir, entry));
      } catch (error) {
        fullEmit = true;
        if (snapshot) remove(snapshot);
        throw error;
      }
    },
    prune(entries) {
      const keep = new Set(
        entries.filter(Boolean).map((entry) => path.dirname(entry)),
      );
      for (const item of fs.readdirSync(owned)) {
        const target = path.join(owned, item);
        if (!keep.has(target)) remove(target);
      }
    },
    close() {
      for (const item of fs.readdirSync(owned)) remove(path.join(owned, item));
      fs.rmdirSync(owned);
    },
  };
}

module.exports = { createApiCompiler };

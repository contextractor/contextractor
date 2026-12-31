import { access, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { defineConfig } from 'tsup';

/** Bundle private workspace packages; public runtime dependencies remain external. */
export default defineConfig({
  entry: { cli: 'src/cli.ts', index: 'src/index.ts' },
  format: 'esm',
  platform: 'node',
  target: 'node22',
  // Typings are produced by `tsc -p tsconfig.dts.json` + api-extractor (see
  // the build script): tsup's dts pipelines cannot inline the internal
  // @contextractor/* packages into a self-contained dist/index.d.ts.
  dts: false,
  clean: true,
  sourcemap: false,
  // Splitting dedupes the code shared by the two entries into chunks emitted
  // into the dist/ root (without it, cli.js and index.js each carry the full
  // bundle). cli.ts's own top-level code — the `isMainEntry(import.meta.url)`
  // check — stays in the dist/cli.js entry chunk, so the bin-path comparison
  // still works.
  splitting: true,
  noExternal: [/^@contextractor\//],
  banner: {
    // Bundled code may reach CJS-only externals (turndown, domino) at runtime;
    // ESM output has no `require` without this shim. The aliased import avoids
    // colliding with source-level createRequire imports.
    js: "import { createRequire as __bundleCreateRequire } from 'node:module'; const require = __bundleCreateRequire(import.meta.url);",
  },
  async onSuccess() {
    // The npm files allowlist includes dist; Python stages the same built tree.
    // Legal inputs are authored at the engine root, two levels above this package.
    const resolveDoc = async (name: string) => {
      const candidate = path.join(__dirname, '..', '..', name); // workspace root
      try {
        await access(candidate);
        return candidate;
      } catch {
        throw new Error(`tsup: could not locate ${name} at the workspace root (${candidate})`);
      }
    };
    await copyFile(await resolveDoc('NOTICE'), path.join(__dirname, 'dist', 'NOTICE'));
    await copyFile(await resolveDoc('LICENSE'), path.join(__dirname, 'dist', 'LICENSE'));
    await copyFile(
      await resolveDoc('THIRD-PARTY-NOTICES.txt'),
      path.join(__dirname, 'dist', 'THIRD-PARTY-NOTICES.txt'),
    );
  },
});

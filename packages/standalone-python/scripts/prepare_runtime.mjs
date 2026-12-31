import { existsSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Inspect every physical dependency copy before removing any reviewed dashboard. */
export function prepareRuntime(directory, mode = 'prepare') {
  if (!['inspect', 'check', 'prepare'].includes(mode)) throw new Error('Unknown runtime preparation mode');
  const root = realpathSync(directory);
  const seen = new Set();
  const dashboards = [];
  let copies = 0;
  function visit(directory) {
    const real = realpathSync(directory);
    const relative = path.relative(root, real);
    const outside = relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative);
    if (seen.has(real)) return;
    seen.add(real);
    const manifest = path.join(real, 'package.json');
    if (existsSync(manifest)) {
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      if (pkg.name === 'playwright-core') {
        if (outside) throw new Error('Playwright dependency directory escapes the deployment');
        copies++;
        if (pkg.version !== '1.63.0') throw new Error('Unreviewed playwright-core version');
        const dashboard = path.join(real, 'lib/vite/dashboard');
        if (existsSync(dashboard)) {
          if (realpathSync(dashboard) !== dashboard || !statSync(dashboard).isDirectory()
            || !existsSync(path.join(dashboard, 'index.html'))
            || !existsSync(path.join(dashboard, 'assets'))) {
            throw new Error('Unrecognized Playwright dashboard layout');
          }
          dashboards.push(dashboard);
        }
      }
    }
    for (const entry of readdirSync(real, { withFileTypes: true })) {
      const child = path.join(real, entry.name);
      if (entry.isDirectory() || (entry.isSymbolicLink() && statSync(child).isDirectory())) visit(child);
    }
  }
  visit(root);
  if (!copies) throw new Error('Runtime is missing playwright-core');
  if (mode === 'check' && dashboards.length) throw new Error('Runtime contains unprepared Playwright dashboard assets');
  if (mode === 'prepare') for (const dashboard of dashboards) rmSync(dashboard, { recursive: true });
  return { copies, removed: mode === 'prepare' ? dashboards.length : 0 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, directory] = process.argv.slice(2);
  if (!directory) throw new Error('Usage: node prepare_runtime.mjs <inspect|check|prepare> <deployment>');
  process.stdout.write(`${JSON.stringify(prepareRuntime(directory, mode))}\n`);
}

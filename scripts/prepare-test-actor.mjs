import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const engine = fileURLToPath(new URL('..', import.meta.url));
const git = (args) => execFileSync('git', args, { cwd: engine, encoding: 'utf8' }).trim();
const root = git(['rev-parse', '--show-toplevel']);
const relative = path.relative(root, engine).replaceAll(path.sep, '/').replace(/\/$/, '');
if (relative !== 'solutions/contextractor/engine') throw new Error('Run only from the legacy engine checkout');
if (git(['status', '--porcelain'])) throw new Error('Commit the reviewed source before preparing a test build');
const revision = git(['rev-parse', 'HEAD']);
mkdirSync(path.join(root, 'temp'), { recursive: true });
const target = path.join(root, 'temp', `readability-actor-${revision.slice(0,12)}`);
mkdirSync(target);
const archive = execFileSync('git', ['archive', `HEAD:${relative}`], { cwd: root, maxBuffer: 30_000_000 });
execFileSync('tar', ['-xf', '-', '-C', target], { input: archive });
const actor = path.join(target, 'packages/apify-actor');
const config = JSON.parse(readFileSync(path.join(actor, '.actor/actor.json'), 'utf8'));
if (config.name !== 'contextractor') throw new Error('Unexpected source Actor');
config.name = 'contextractor-test';
mkdirSync(path.join(target, '.actor'));
for (const filename of ['input_schema.json', 'output_schema.json', 'dataset_schema.json', 'key_value_store_schema.json']) {
  copyFileSync(path.join(actor, '.actor', filename), path.join(target, '.actor', filename));
}
copyFileSync(path.join(actor, 'Dockerfile'), path.join(target, '.actor/Dockerfile'));
copyFileSync(path.join(actor, 'README.md'), path.join(target, '.actor/README.md'));
config.dockerContextDir = '..';
config.dockerfile = './Dockerfile';
config.readme = './README.md';
config.meta = { ...config.meta, sourceCommit: revision };
writeFileSync(path.join(target, '.actor/actor.json'), `${JSON.stringify(config, null, 2)}\n`);
console.log(JSON.stringify({ directory: target, sourceCommit: revision, actor: 'glueo/contextractor-test', version: config.version }));

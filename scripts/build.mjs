import { mkdir, cp, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const req = createRequire(import.meta.url);
let gitCommit;
try { gitCommit = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim(); } catch { /* exported source tree */ }
const supplied = process.env.FIXPROOF_BUILD_COMMIT || process.env.VERCEL_GIT_COMMIT_SHA;
if ((supplied && (!/^[0-9a-f]{40}$/.test(supplied) || (gitCommit && gitCommit !== supplied))) || (process.env.VERCEL === '1' && !supplied && !gitCommit)) {
  throw new Error('BUILD_COMMIT_UNVERIFIED');
}
await mkdir('dist', { recursive: true });
await cp('site', 'dist', { recursive: true });
await cp('fixtures', 'dist/fixtures', { recursive: true });
await cp(req.resolve('axe-core/axe.min.js'), 'dist/axe.min.js');
await build({ stdin: { contents: 'export {computeAccessibleName,computeAccessibleDescription,getRole} from "dom-accessibility-api";', resolveDir: process.cwd() }, bundle: true, format: 'esm', outfile: 'dist/dom-accessibility.js' });
await writeFile('dist/version.json', JSON.stringify({ commit: supplied ?? gitCommit ?? null, builtAt: new Date().toISOString() }) + '\n');

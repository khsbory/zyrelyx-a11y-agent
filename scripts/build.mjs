import { mkdir, cp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const req = createRequire(import.meta.url);
await mkdir('dist', { recursive: true });
await cp('site', 'dist', { recursive: true });
await cp('fixtures', 'dist/fixtures', { recursive: true });
await cp(req.resolve('axe-core/axe.min.js'), 'dist/axe.min.js');
await build({ stdin: { contents: 'export {computeAccessibleName,computeAccessibleDescription,getRole} from "dom-accessibility-api";', resolveDir: process.cwd() }, bundle: true, format: 'esm', outfile: 'dist/dom-accessibility.js' });

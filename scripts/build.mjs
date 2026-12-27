import { buildStudio } from './build-studios.mjs';
import { buildReader } from './build-reader.mjs';
import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
// Historical map regression fixtures run only in a disposable test checkout.
const legacy = process.argv.includes('--legacy-fixture');
if (legacy && process.env.SECRETARY_TEST_MODE !== '1') throw new Error('Synthetic test host required');
const entry = legacy ? 'tests/legacy-client.jsx' : 'src/client.jsx';
await mkdir(join(root, 'dist'), { recursive: true });
const flowCss = legacy ? await readFile(join(root, 'node_modules/@xyflow/react/dist/style.css'), 'utf8') : '';
const cssFiles = ['styles.css','notebook.css','studio-controls.css','hub.css','flow.css'];
const css = [flowCss,...await Promise.all(cssFiles.map(file=>readFile(join(root,'src',file),'utf8')))].join('\n');
const worker = legacy ? await readFile(join(root, 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs'), 'utf8') : '';
const template = await buildReader(root);
const result = await build({ entryPoints: [join(root, entry)], bundle: true, write: false, format: 'cjs', platform: 'browser', jsx: 'transform', target: 'es2022', external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client'], define: { __CS_READER__: JSON.stringify(template), __CS_CSS__: JSON.stringify(css), __CS_PDF_WORKER__: JSON.stringify(worker), 'process.env.NODE_ENV': '"production"' }, minify: false });
const bundle = `window.__ModuleLoader__.load({id:'dsh-cognitive-secretary',factory(require){const module={exports:{}};const exports=module.exports;\n${result.outputFiles[0].text}\nreturn module.exports;}});\n`;
await Promise.all(['markmap','simple'].map(mode=>buildStudio(root,mode)));
await writeFile(join(root, 'dist/client.js'), bundle);
console.log('Built dsh-cognitive-secretary client');

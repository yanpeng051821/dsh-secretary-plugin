import { spawn } from 'node:child_process';
import { mkdir, open, readFile, writeFile, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createServer } from 'node:net';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const runtime = join(root, '.runtime'), pidFile = join(runtime, 'server.json'), logFile = join(runtime, 'server.log');
const action = process.argv[2] ?? 'status';
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
let previous; try { previous = JSON.parse(await readFile(pidFile, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
const printUrl = async () => { const text = await readFile(logFile, 'utf8'); const url = text.match(/dsh web: (http:\/\/[^\s]+)/)?.[1]; if (url) console.log(url); return url; };
if (action === 'stop') {
  if (previous && alive(previous.pid)) { process.kill(previous.pid, 'SIGTERM'); for (let i = 0; i < 50 && alive(previous.pid); i++) await new Promise(r => setTimeout(r, 100)); if (alive(previous.pid)) throw new Error('Server still stopping; no force kill performed'); }
  await unlink(pidFile).catch(e => { if (e.code !== 'ENOENT') throw e; }); console.log('Secretary development server stopped.');
} else if (action === 'status') {
  if (previous && alive(previous.pid)) { console.log(`Running pid ${previous.pid}`); await printUrl(); } else console.log('Not running.');
} else if (action === 'start') {
  if (previous && alive(previous.pid)) { await printUrl(); process.exit(0); }
  await mkdir(runtime, { recursive: true, mode: 0o700 });
  const probe = port => new Promise(resolve => { const server = createServer(); server.once('error', () => resolve(false)); server.listen(port, '127.0.0.1', () => server.close(() => resolve(true))); });
  let port = Number(process.env.SECRETARY_PORT ?? 3081);
  if (!Number.isInteger(port) || port < 1024 || port > 65000) throw new Error('Invalid port');
  while (!await probe(port)) { port++; if (port > 65000) throw new Error('No available port'); }
  const log = await open(logFile, 'w', 0o600);
  const child = spawn(process.execPath, ['scripts/dev.mjs'], { cwd: root, detached: true, env: { ...process.env, SECRETARY_PORT: String(port), SECRETARY_TEST_MODE: '0' }, stdio: ['ignore', log.fd, log.fd] });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  child.unref(); await log.close(); await writeFile(pidFile, JSON.stringify({ pid: child.pid, port, startedAt: new Date().toISOString() }), { mode: 0o600 });
  let url;
  for (let i = 0; i < 120; i++) { await new Promise(r => setTimeout(r, 250)); if (!alive(child.pid)) throw new Error(`Server exited; inspect ${logFile}`); const logText = await readFile(logFile, 'utf8'); url = logText.match(/dsh web: (http:\/\/[^\s]+)/)?.[1]; if (url) break; }
  if (!url) { process.kill(child.pid, 'SIGTERM'); throw new Error(`Startup timeout; inspect ${logFile}`); }
  console.log(url);
} else throw new Error('Use start, stop, or status');

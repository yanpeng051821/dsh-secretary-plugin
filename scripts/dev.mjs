import { access, mkdir, writeFile, symlink, lstat, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const paired = process.argv.includes('--pair');
const profileName = paired ? 'notes-pair' : 'secretary-dev';
const home = resolve(process.env.SECRETARY_DEV_HOME || join(root, paired ? '.runtime/pair-home' : '.runtime/dsh-home'));
const plugins = { 'dsh-cognitive-secretary': root };
if (paired) {
  const importer = resolve(root, '../dsh-session-importer-plugin');
  for (const file of [join(importer, 'dist/host.mjs'), join(importer, 'dist/client.js'), join(root, 'dist/client.js')]) {
    try { await access(file); }
    catch { throw new Error('Build both sibling plugins first (npm ci && npm run build). Missing ' + file); }
  }
  plugins['dsh-session-importer'] = importer;
}
const original = join(homedir(), '.dsh');
const canonical = async path => { try { return await realpath(path); } catch (error) { if (error.code !== 'ENOENT') throw error; return path; } };
if (await canonical(home) === await canonical(original)) throw new Error('Development launcher refuses the original ~/.dsh; use an isolated directory.');
const profile = join(home, 'profiles', profileName);
await mkdir(profile, { recursive: true, mode: 0o700 });
// This owned development profile is separate from the user's normal DSH_HOME.
await mkdir(join(profile, 'node_modules'), { recursive: true });
const dependencies = {};
for (const [name, dir] of Object.entries(plugins)) {
  const link = join(profile, 'node_modules', name);
  try { await lstat(link); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await symlink(dir, link, process.platform === 'win32' ? 'junction' : 'dir');
  }
  if (await realpath(link) !== await realpath(dir)) throw new Error('Unexpected plugin location: ' + link);
  dependencies[name] = 'link:' + dir;
}
const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', ...Object.keys(plugins)];
await writeFile(join(profile, 'package.json'), JSON.stringify({
  name: 'dsh-profile-' + profileName, private: true, dependencies, dsh: { profile: { bundles } },
}, null, 2));
const fixture = process.env.SECRETARY_TEST_MODE === '1' ? `- insert:\n    - id: secretary-synthetic-test\n      name: ${JSON.stringify(join(root, 'tests/mock-plugin.mjs'))}\n` : '';
await writeFile(join(profile, 'cordis.patch.yml'), `- id: session-log-deepseek\n  config:\n    enabled: false\n- id: session-telemetry-otel\n  disabled: true\n${fixture}`);
const safe = Object.fromEntries(['HOME', 'PATH', 'TMPDIR', 'LANG', 'SHELL', 'TERM'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
const child = spawn('dsh', ['--profile', profileName, '--host', '127.0.0.1', '--port', process.env.SECRETARY_PORT ?? (paired ? '3091' : '3081'), '--no-open'], { cwd: home, env: { ...safe, DSH_HOME: home, DSH_TELEMETRY_MODE: 'DISABLED' }, stdio: 'inherit' });
for (const name of ['SIGINT', 'SIGTERM']) process.on(name, () => child.kill(name));
child.on('exit', code => { process.exitCode = code ?? 1; });

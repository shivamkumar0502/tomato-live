// Runs the server with Node's CPU profiler under the load test, then prints where
// the CPU time went: per request, per package, and the busiest functions.
//
//   node scripts/profile.js            (needs Redis on localhost:6379)
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { runLoad } from './load.js';

const dir = 'prof';
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir);

const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
const port = 3456;
const server = spawn(process.execPath, ['--cpu-prof', `--cpu-prof-dir=${dir}`, 'src/server.js'], {
  env: {
    ...process.env, PORT: String(port), MONGO_URL: mongo.getUri('tomato'), REDIS_URL: 'redis://localhost:6379',
    JWT_SECRET: 'x'.repeat(40), WEBHOOK_SECRET: 'whsec_aiopen_r2_test', EVAL_ENABLED: 'true',
  },
  stdio: ['ignore', 'inherit', 'inherit'],
});
const base = `http://localhost:${port}`;
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`${base}/health`)).ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 200));
}

const cpuBefore = await (await fetch(`${base}/health`)).ok;
const result = await runLoad(base, {
  riders: Number(process.env.RIDERS ?? 100), orders: Number(process.env.ORDERS ?? 300),
  minutes: Number(process.env.MINUTES ?? 2), pollMs: 1000, finishWithinMs: 120_000,
  log: (line) => console.log(line),
});
console.log(JSON.stringify(result), cpuBefore);

server.kill('SIGTERM');
await new Promise((r) => server.on('exit', r));
await mongo.stop();

// Read the profile: self time per function, grouped by where the code lives.
const file = readdirSync(dir).find((f) => f.endsWith('.cpuprofile'));
const profile = JSON.parse(readFileSync(join(dir, file), 'utf8'));
const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const self = new Map();
const gaps = profile.timeDeltas;
profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (gaps[i] ?? 0)));

const where = (url) => {
  if (!url) return '(native / idle)';
  const pkg = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(url);
  if (pkg) return pkg[1];
  if (url.includes('/src/')) return 'our code: ' + url.split('/src/')[1].split('/').slice(0, 2).join('/');
  if (url.startsWith('node:')) return 'node core';
  return url.split('/').pop();
};
const groups = new Map();
const fns = new Map();
let busy = 0;
for (const [id, us] of self) {
  const { callFrame } = byId.get(id);
  if (['(idle)', '(program)', '(garbage collector)'].includes(callFrame.functionName)) {
    groups.set(callFrame.functionName, (groups.get(callFrame.functionName) ?? 0) + us);
    if (callFrame.functionName !== '(idle)') busy += us;
    continue;
  }
  busy += us;
  const g = where(callFrame.url);
  groups.set(g, (groups.get(g) ?? 0) + us);
  const f = `${callFrame.functionName || '(anonymous)'} ${where(callFrame.url)}:${callFrame.lineNumber + 1}`;
  fns.set(f, (fns.get(f) ?? 0) + us);
}
const ms = (us) => (us / 1000).toFixed(0).padStart(7) + ' ms';
const pct = (us) => ((100 * us) / busy).toFixed(1).padStart(5) + '%';
console.log(`\nbusy CPU: ${ms(busy)} over the run`);
console.log('\n== by package ==');
[...groups].filter(([g]) => g !== '(idle)').sort((a, b) => b[1] - a[1]).slice(0, 20).forEach(([g, us]) => console.log(`${ms(us)} ${pct(us)}  ${g}`));
console.log('\n== top functions ==');
[...fns].sort((a, b) => b[1] - a[1]).slice(0, 30).forEach(([f, us]) => console.log(`${ms(us)} ${pct(us)}  ${f}`));
process.exit(0);

import { buildApp } from './app.ts';
import { config } from './config.ts';
import { pool } from './db.ts';
import { stopJobs, tick } from './jobs.ts';

const app = await buildApp();
await app.listen({ port: config.port, host: config.host });
console.log(`Listening on http://${config.host}:${config.port}`);

let ticking = false;
const run = () => {
  if (ticking) return;
  ticking = true;
  tick().catch((e) => console.error(JSON.stringify({ level: 'error', job: 'tick', code: e.code }))).finally(() => (ticking = false));
};
const timer = process.env.JOBS === 'off' ? undefined : setInterval(run, 60_000);
if (timer) run();

for (const s of ['SIGTERM', 'SIGINT'] as const)
  process.once(s, async () => {
    clearInterval(timer);
    await app.close();
    await stopJobs();
    await pool.end();
    process.exit(0);
  });

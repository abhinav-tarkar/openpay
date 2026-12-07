import { buildApp } from "./app.js";
import { config } from "./config.js";
import { pool } from "./db/pool.js";
import { migrate } from "./db/migrate.js";
import { redis } from "./lib/redis.js";

const app = await buildApp();

if (process.env.AUTO_MIGRATE !== "false") await migrate((m) => app.log.info(m));

await app.listen({ port: config.port, host: config.host });

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    app.log.info(`${sig} received, shutting down`);
    await app.close();
    await pool.end();
    redis.disconnect();
    process.exit(0);
  });
}

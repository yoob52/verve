import { loadConfig } from "./config.js";
import { ShareStore } from "./store.js";
import { createApp } from "./app.js";
import { UserStore } from "./users.js";

const config = loadConfig();
const store = new ShareStore(config.dataDir);
await store.init();
const users = new UserStore(config.dataDir);
await users.init();

const app = createApp(config, store, users);
const server = app.listen(config.port, config.host, () => {
  console.log(`Verve listening on http://${config.host}:${config.port} (public URL ${config.publicUrl})`);
});

const sweep = setInterval(() => {
  store.purgeExpired().catch((err) => console.error("purge failed", err));
}, 10 * 60 * 1000);
sweep.unref();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}

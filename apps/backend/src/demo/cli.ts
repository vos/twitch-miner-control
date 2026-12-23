/** `pnpm demo`: the app on simulated data, beside a real one if need be. */
import { resolve } from "node:path";
import { startDemo } from "./launch.js";

const root = resolve(import.meta.dirname, "..", "..", "..", "..");

const starting = startDemo({
  distDir: resolve(import.meta.dirname, ".."),
  dataDir: resolve(root, ".devdata-demo"),
  staticRoot: resolve(root, "apps", "frontend", "dist"),
  port: Number(process.env.PORT ?? 8090),
});
// Before the wait: a demo stopped while it starts must not leave its processes behind.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void starting.then((demo) => demo.stop(), () => {}).then(() => process.exit(0));
  });
}
const demo = await starting;
console.log(`Demo running at ${demo.url.replace("127.0.0.1", "localhost")} (password: ${demo.password})`);
console.log("Everything in it is simulated. Press Ctrl+C to stop.");

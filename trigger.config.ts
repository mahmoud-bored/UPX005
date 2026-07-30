// trigger.config.ts
import { defineConfig } from "@trigger.dev/sdk";

export default defineConfig({
  project: "proj_pkujifziigtfkucwtmyw", // from the Trigger.dev dashboard, looks like proj_xxxxxxxx
  dirs: ["./src/trigger"],
  runtime: "node",
  retries: {
    enabledInDev: false,
    default: {
      maxAttempts: 5,
      minTimeoutInMs: 2_000,
      maxTimeoutInMs: 30_000,
      factor: 2,
      randomize: true,
    },
  },
  maxDuration: 10 * 60
});

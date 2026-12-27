import { generateKeyPairSync, randomUUID } from "node:crypto";
import { defineConfig } from "@playwright/test";

/** Several servers from one production build: sample data, fake live sources, and nothing connected. */
const PASSWORD = "e2e-only-not-a-real-password";
process.env.E2E_PASSWORD = PASSWORD;
// A fresh pair for every run. Workers load this file too, so the first one is passed on.
if (!process.env.E2E_SIGNING_KEY) {
  const pair = generateKeyPairSync("ed25519");
  process.env.E2E_SIGNING_KEY = pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  process.env.E2E_PUBLIC_KEY = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
}

const buttonSetup: Record<string, string> = {};
for (const name of ["NOD", "OPENMAUSBOT"]) {
  if (!process.env[`E2E_${name}_SIGN`]) {
    const pair = generateKeyPairSync("ed25519");
    process.env[`E2E_${name}_SIGN`] = pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
    process.env[`E2E_${name}_PUB`] = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
  }
  buttonSetup[`LIVEOS_BUTTON_${name}_PUBLIC`] = process.env[`E2E_${name}_PUB`]!;
  buttonSetup[`LIVEOS_BUTTON_${name}_OWNER`] = "lab-actor";
  buttonSetup[`LIVEOS_BUTTON_${name}_CHAT`] = `lab-${name}`;
}

const workRead = randomUUID();
const repairRead = randomUUID();
const SHARED_DB = `./test-results/db-approvals-${Date.now()}.db`;
const app = (port: number, extra: Record<string, string>) => ({
  command: `node tests/e2e/serve.mjs ${port}`,
  url: `http://localhost:${port}/api/health`,
  reuseExistingServer: false,
  env: {
    LIVEOS_ORIGIN: `http://localhost:${port}`,
    LIVEOS_PASSWORD: PASSWORD,
    LIVEOS_DB_PATH: `./test-results/db-${port}-${Date.now()}.db`,
    ...extra,
  },
});

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 45_000,
  retries: 0,
  workers: 2,
  // On GitHub a failed test is also written on the run page and next to its line in the pull request.
  reporter: process.env.GITHUB_ACTIONS ? [["list"], ["github"]] : [["list"]],
  use: { baseURL: "http://localhost:3101", locale: "bg-BG", timezoneId: "Europe/Sofia", trace: "retain-on-failure" },
  webServer: [
    // Isolate the five-minute graph timeline from the other private storage tests.
    { command: "node tests/e2e/fake-source.mjs 3199", url: "http://localhost:3199/ready", reuseExistingServer: false },
    app(3129, { LIVEOS_DATA_MODE: "live", ARCHESTRA_STATUS_URL: "http://localhost:3199/status", ARCHESTRA_READ_KEY: "e2e-read-key", LIVEOS_BOARD_ORIGIN: "https://board.invalid" }),
    // Owner preferences must not leak into any other spec's database or source.
    { command: "node tests/e2e/fake-source.mjs 3197", url: "http://localhost:3197/ready", reuseExistingServer: false },
    app(3127, { LIVEOS_DATA_MODE: "live", ARCHESTRA_STATUS_URL: "http://localhost:3197/status", ARCHESTRA_READ_KEY: "e2e-read-key" }),
    // Quiet alarms are kept on the server, so their test has a source and a server of its own.
    { command: "node tests/e2e/fake-source.mjs 3198", url: "http://localhost:3198/ready", reuseExistingServer: false },
    app(3128, { LIVEOS_DATA_MODE: "live", ARCHESTRA_STATUS_URL: "http://localhost:3198/status", ARCHESTRA_READ_KEY: "e2e-read-key" }),
    { command: "node tests/e2e/fake-source.mjs", url: "http://localhost:3190/ready", reuseExistingServer: false },
    app(3101, { LIVEOS_DATA_MODE: "mock" }),
    app(3102, {
      LIVEOS_DATA_MODE: "live",
      ARCHESTRA_STATUS_URL: "http://localhost:3190/status",
      ARCHESTRA_READ_KEY: "e2e-read-key",
      NOTIFY_FEED_URL: "http://localhost:3190/feed",
      NOTIFY_READ_KEY: "e2e-read-key",
    }),
    { command: "node tests/e2e/fake-source.mjs 3191 long", url: "http://localhost:3191/ready", reuseExistingServer: false },
    app(3104, {
      LIVEOS_DATA_MODE: "live",
      ARCHESTRA_STATUS_URL: "http://localhost:3191/status",
      ARCHESTRA_READ_KEY: "e2e-read-key",
    }),
    { command: "node tests/e2e/fake-source.mjs 3192", url: "http://localhost:3192/ready", reuseExistingServer: false },
    app(3105, {
      LIVEOS_DATA_MODE: "live",
      ARCHESTRA_STATUS_URL: "http://localhost:3192/status",
      ARCHESTRA_READ_KEY: "e2e-read-key",
      NOTIFY_FEED_URL: "http://localhost:3192/feed",
      NOTIFY_READ_KEY: "e2e-read-key",
    }),
    app(3103, { LIVEOS_DATA_MODE: "live" }),
    { command: "node tests/e2e/fake-source.mjs 3193", url: "http://localhost:3193/ready", reuseExistingServer: false },
    // A separate read-only fixture: planted events must never depend on other specs or a live service.
    { command: "node tests/e2e/fake-source.mjs 3194", url: "http://localhost:3194/ready", env: { E2E_WORK_READ: workRead, E2E_REPAIR: repairRead }, reuseExistingServer: false },
    app(3108, {
      LIVEOS_DATA_MODE: "live",
      LIVEOS_REPAIR_URL: "http://localhost:3194/repairs", LIVEOS_REPAIR_KEY: repairRead, LIVEOS_BOARD_ORIGIN: "https://board.invalid",
      ARCHESTRA_WORKERS_URL: `http://localhost:3194/v2/a2a/${randomUUID()}`,
      ARCHESTRA_WORKERS_MODEL_ID: randomUUID(), ARCHESTRA_WORKERS_KEY: randomUUID(),
      ARCHESTRA_STATUS_URL: "http://localhost:3194/status", ARCHESTRA_READ_KEY: workRead,
      NOTIFY_FEED_URL: "http://localhost:3194/feed", NOTIFY_READ_KEY: workRead,
      APPROVALS_URL: "http://localhost:3194/approvals", APPROVALS_READ_KEY: workRead,
      LIVEOS_SIGNING_KEY: process.env.E2E_SIGNING_KEY!, LIVEOS_DECISIONS_KEY: randomUUID(),
    }),
    app(3109, {
      ...buttonSetup, LIVEOS_DATA_MODE: "live", LIVEOS_APPROVABLE_TOOLS: "lab__view=read",
      APPROVALS_URL: "http://localhost:3194/native-approvals", APPROVALS_READ_KEY: workRead,
      NOTIFY_FEED_URL: "http://localhost:3194/native-feed", NOTIFY_READ_KEY: workRead,
      LIVEOS_SIGNING_KEY: process.env.E2E_SIGNING_KEY!, LIVEOS_DECISIONS_KEY: randomUUID(),
    }),
    // Two processes on one database file, as during a rolling deploy.
    ...[3106, 3107].map((port) => app(port, {
      LIVEOS_DATA_MODE: "live",
      LIVEOS_DB_PATH: SHARED_DB,
      LIVEOS_APPROVABLE_TOOLS: "exa__search=read,github__push_files=write",
      ARCHESTRA_STATUS_URL: "http://localhost:3193/status",
      ARCHESTRA_READ_KEY: "e2e-read-key",
      APPROVALS_URL: "http://localhost:3193/approvals",
      APPROVALS_READ_KEY: "e2e-read-key",
      LIVEOS_SIGNING_KEY: process.env.E2E_SIGNING_KEY!,
      LIVEOS_DECISIONS_KEY: "e2e-decisions-key-not-a-real-one-000",
    })),
  ],
});

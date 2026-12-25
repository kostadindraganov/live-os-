// Runs the same standalone output that the Docker image runs.
import { cpSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(".next/standalone");
if (!existsSync(root)) throw new Error("Run `npm run build` first");
cpSync(".next/static", `${root}/.next/static`, { recursive: true });
process.env.LIVEOS_DB_PATH = resolve(process.env.LIVEOS_DB_PATH);
process.env.PORT = process.argv[2];
process.env.HOSTNAME = "0.0.0.0";
await import(`${root}/server.js`);

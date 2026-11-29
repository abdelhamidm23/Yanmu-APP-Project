/**
 * Start command of the production image (deploy/Dockerfile). Checks the settings that would make the
 * server unsafe, refuses to start if one is wrong, then runs the Next.js standalone server.
 *
 * The checks (spec §15.2, §16, CLAUDE.md rules 2 and 3):
 * - APP_ENV is "production" or "staging".
 * - Production never runs with made-up data: DEMO_MODE must not be "true" there.
 * - The app must log in as the limited `yanmu_app` role, never as the database owner, or row-level
 *   security (branch isolation) would not apply.
 * - BETTER_AUTH_SECRET is long and not one of the example values; BETTER_AUTH_URL is https.
 */
import { spawn } from "node:child_process";
import { checkServerEnv } from "./env-check.mjs";

const problems = checkServerEnv(process.env);
if (problems.length > 0) {
  console.error("The server will not start until these settings in .env are fixed:");
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}

const server = spawn(process.execPath, [".next/standalone/server.js"], { stdio: "inherit", env: process.env });
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => server.kill(sig));
server.on("exit", (code) => process.exit(code ?? 0));

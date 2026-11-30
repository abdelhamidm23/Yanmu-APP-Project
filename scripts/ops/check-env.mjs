// Prints what is unsafe in the server's settings and exits 1, or exits 0 when all is well.
// Used by deploy/deploy.sh before anything is changed on the server.
import { checkServerEnv } from "./env-check.mjs";

const problems = checkServerEnv(process.env);
if (problems.length > 0) {
  console.error("Fix these settings in .env first:");
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log("Settings look safe.");

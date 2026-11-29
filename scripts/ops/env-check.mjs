/**
 * Checks a server's settings before it starts (scripts/ops/start-server.mjs, deploy/deploy.sh).
 * Returns a list of problems in plain words; empty means safe to start. Unit-tested.
 */
const EXAMPLE_SECRETS = ["change-me-to-a-long-random-string", "dev-only-secret-change-me-0123456789abcdef"];

export function checkServerEnv(env) {
  const problems = [];
  const appEnv = env.APP_ENV;
  if (appEnv !== "production" && appEnv !== "staging") {
    problems.push('APP_ENV must be "production" or "staging".');
  }
  if (appEnv === "production" && env.DEMO_MODE === "true") {
    problems.push("DEMO_MODE=true is not allowed in production: made-up data belongs on staging only.");
  }
  if (appEnv === "staging" && env.DEMO_MODE !== "true") {
    problems.push("Staging must run with DEMO_MODE=true (made-up data only; never real children's data on staging).");
  }

  const dbUser = userOf(env.DATABASE_URL);
  if (!dbUser) problems.push("DATABASE_URL is missing or not a postgres:// address.");
  else if (dbUser !== "yanmu_app") {
    problems.push(`DATABASE_URL must log in as yanmu_app (found "${dbUser}"). The owner login skips branch isolation.`);
  }
  if (!userOf(env.MIGRATION_DATABASE_URL)) problems.push("MIGRATION_DATABASE_URL is missing or not a postgres:// address.");
  if (!env.APP_DB_PASSWORD || env.APP_DB_PASSWORD.length < 16) {
    problems.push("APP_DB_PASSWORD must be at least 16 characters (deploy/setup-server.sh makes one).");
  } else if (dbUser === "yanmu_app" && passwordOf(env.DATABASE_URL) !== env.APP_DB_PASSWORD) {
    problems.push("The password in DATABASE_URL must be the same as APP_DB_PASSWORD.");
  }

  const secret = env.BETTER_AUTH_SECRET ?? "";
  if (secret.length < 32 || EXAMPLE_SECRETS.includes(secret)) {
    problems.push("BETTER_AUTH_SECRET must be a random value of at least 32 characters (openssl rand -base64 32).");
  }
  const url = env.BETTER_AUTH_URL ?? "";
  if (!/^https:\/\/[^/]+/.test(url)) problems.push("BETTER_AUTH_URL must be the site's https:// address, e.g. https://app.example.eg");
  if (env.AUTH_RATE_LIMIT === "off") problems.push("AUTH_RATE_LIMIT=off is for automated tests only; remove it.");
  if (env.DEV_USER_PASSWORD && appEnv === "production") {
    problems.push("DEV_USER_PASSWORD is for staging demo accounts only; remove it from production.");
  }
  return problems;
}

function parse(raw) {
  try {
    const u = new URL(raw ?? "");
    return /^postgres(ql)?:$/.test(u.protocol) ? u : null;
  } catch {
    return null;
  }
}
const userOf = (raw) => (parse(raw) ? decodeURIComponent(parse(raw).username) : null);
const passwordOf = (raw) => (parse(raw) ? decodeURIComponent(parse(raw).password) : null);

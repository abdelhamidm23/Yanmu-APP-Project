import { describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript module shared with the production start script
import { checkServerEnv } from "../../scripts/ops/env-check.mjs";

const good = {
  APP_ENV: "production",
  DATABASE_URL: "postgres://yanmu_app:s3cret-s3cret-s3cret@db:5432/yanmu",
  MIGRATION_DATABASE_URL: "postgres://yanmu:owner-pass@db:5432/yanmu",
  APP_DB_PASSWORD: "s3cret-s3cret-s3cret",
  BETTER_AUTH_SECRET: "x".repeat(44),
  BETTER_AUTH_URL: "https://app.example.eg",
};

describe("server settings check", () => {
  it("accepts a correct production setup", () => {
    expect(checkServerEnv(good)).toEqual([]);
  });

  it("refuses made-up data in production and real data on staging", () => {
    expect(checkServerEnv({ ...good, DEMO_MODE: "true" }).join()).toMatch(/not allowed in production/);
    expect(checkServerEnv({ ...good, APP_ENV: "staging" }).join()).toMatch(/Staging must run with DEMO_MODE=true/);
    expect(checkServerEnv({ ...good, APP_ENV: "staging", DEMO_MODE: "true", DEV_USER_PASSWORD: "x" })).toEqual([]);
  });

  it("refuses the database owner as the app's login (branch isolation would not apply)", () => {
    const problems = checkServerEnv({ ...good, DATABASE_URL: "postgres://yanmu:owner-pass@db:5432/yanmu" });
    expect(problems.join()).toMatch(/must log in as yanmu_app/);
  });

  it("refuses weak or example secrets, plain http and test switches", () => {
    expect(checkServerEnv({ ...good, BETTER_AUTH_SECRET: "change-me-to-a-long-random-string" }).length).toBe(1);
    expect(checkServerEnv({ ...good, BETTER_AUTH_URL: "http://app.example.eg" }).length).toBe(1);
    expect(checkServerEnv({ ...good, AUTH_RATE_LIMIT: "off" }).length).toBe(1);
    expect(checkServerEnv({ ...good, DEV_USER_PASSWORD: "x" }).length).toBe(1);
    expect(checkServerEnv({ ...good, APP_DB_PASSWORD: "different-password-123" }).join()).toMatch(/same as APP_DB_PASSWORD/);
    expect(checkServerEnv({ ...good, APP_ENV: undefined }).join()).toMatch(/APP_ENV/);
  });
});

/**
 * Server-only recovery when the owner (or a company manager) has lost both the phone with the
 * authenticator app and the backup codes. In the app only the owner can reset those accounts
 * (drizzle/0017), so nobody could otherwise let the owner back in.
 *
 *   pnpm user:reset-two-step --email owner@example.eg [--password]
 *   (on the server: deploy/reset-two-step.sh --email … [--password])
 *
 * Turns two-step sign-in off for that person and signs them out everywhere; at the next sign-in the
 * app asks them to set it up again. With --password it also gives a new temporary password, shown
 * once on this screen. Written to the audit log with the reason, as "the system".
 * Only do this after confirming the person's identity face to face.
 */
import "dotenv/config";
import { randomInt } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { hashPassword } from "better-auth/crypto";
import * as schema from "../src/db/schema";

const i = process.argv.indexOf("--email");
const email = i >= 0 ? process.argv[i + 1]?.trim().toLowerCase() : undefined;
const withPassword = process.argv.includes("--password");
if (!email) {
  console.error("Usage: pnpm user:reset-two-step --email person@example.eg [--password]");
  process.exit(1);
}
const url = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error("MIGRATION_DATABASE_URL is not set");
const client = postgres(url, { max: 1, onnotice: () => {} });
const db = drizzle(client, { schema });

function strongPassword(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXYZ2346789";
  const chars = Array.from({ length: 20 }, () => alphabet[randomInt(alphabet.length)]);
  return [0, 5, 10, 15].map((n) => chars.slice(n, n + 5).join("")).join("-");
}

try {
  const [user] = await db.select({ id: schema.appUser.id, name: schema.appUser.name }).from(schema.appUser).where(eq(schema.appUser.email, email));
  if (!user) {
    console.error("Nobody has this email.");
    process.exit(1);
  }
  const password = withPassword ? strongPassword() : null;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.audit_reason', 'two-step sign-in reset on the server (identity checked in person)', true)`);
    await tx.delete(schema.authTwoFactor).where(eq(schema.authTwoFactor.userId, user.id));
    await tx.update(schema.appUser).set({ twoFactorEnabled: false, credentialsResetAt: new Date(), updatedAt: new Date() }).where(eq(schema.appUser.id, user.id));
    if (password) {
      await tx
        .update(schema.authAccount)
        .set({ password: await hashPassword(password), updatedAt: new Date() })
        .where(and(eq(schema.authAccount.userId, user.id), eq(schema.authAccount.providerId, "credential")));
    }
    await tx.delete(schema.authSession).where(eq(schema.authSession.userId, user.id));
  });
  console.log(`\nTwo-step sign-in is off for ${user.name} <${email}>; they were signed out everywhere.`);
  if (password) console.log(`Temporary password (shown once): ${password}`);
  console.log("At the next sign-in the app asks them to set up two-step sign-in again.\n");
} finally {
  await client.end();
}

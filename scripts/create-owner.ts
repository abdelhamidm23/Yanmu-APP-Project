/**
 * Creates the first owner account on a new server (there is no sign-up page, spec §14).
 * Everyone else is then added by the owner in Settings → Users and roles.
 *
 *   pnpm user:create-owner --email owner@example.eg --name "Khaled ..."
 *   (on the server: deploy/create-owner.sh --email … --name …)
 *
 * Prints a one-time temporary password on the screen only (never in a file, a log or a URL).
 * At the first sign-in the owner is asked to set up two-step sign-in (spec §14).
 * Refuses if an owner already exists, unless --another is given.
 */
import "dotenv/config";
import { randomInt } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { hashPassword } from "better-auth/crypto";
import { z } from "zod";
import * as schema from "../src/db/schema";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const input = z
  .object({ email: z.email(), name: z.string().trim().min(2), locale: z.enum(["ar", "en"]) })
  .safeParse({ email: arg("email")?.trim().toLowerCase(), name: arg("name"), locale: arg("locale") ?? "ar" });
if (!input.success) {
  console.error('Usage: pnpm user:create-owner --email owner@example.eg --name "Full name" [--locale ar|en] [--another]');
  process.exit(1);
}

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error("MIGRATION_DATABASE_URL is not set");
const client = postgres(url, { max: 1, onnotice: () => {} });
const db = drizzle(client, { schema });

/** 20 characters from an alphabet without look-alikes, in groups of 5: about 100 bits. */
function strongPassword(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXYZ2346789";
  const chars = Array.from({ length: 20 }, () => alphabet[randomInt(alphabet.length)]);
  return [0, 5, 10, 15].map((i) => chars.slice(i, i + 5).join("")).join("-");
}

try {
  const owners = await db
    .select({ id: schema.userBranchRole.id })
    .from(schema.userBranchRole)
    .where(and(eq(schema.userBranchRole.role, "owner"), isNull(schema.userBranchRole.branchId)));
  if (owners.length > 0 && !process.argv.includes("--another")) {
    console.error("An owner already exists. Add people in the app (Settings → Users and roles), or pass --another.");
    process.exit(1);
  }
  const [taken] = await db.select({ id: schema.appUser.id }).from(schema.appUser).where(eq(schema.appUser.email, input.data.email));
  if (taken) {
    console.error("Someone with this email already exists.");
    process.exit(1);
  }

  const password = strongPassword();
  await db.transaction(async (tx) => {
    const [user] = await tx
      .insert(schema.appUser)
      .values({ email: input.data.email, name: input.data.name, locale: input.data.locale, emailVerified: true, credentialsResetAt: new Date() })
      .returning({ id: schema.appUser.id });
    await tx.insert(schema.authAccount).values({ userId: user.id, accountId: user.id, providerId: "credential", password: await hashPassword(password) });
    await tx.insert(schema.userBranchRole).values({ userId: user.id, role: "owner", branchId: null });
  });

  console.log("");
  console.log(`Owner account created for ${input.data.email}.`);
  console.log(`Temporary password (shown once, write it down now): ${password}`);
  console.log("At the first sign-in the app asks to set up two-step sign-in with an authenticator app.");
  console.log("");
} finally {
  await client.end();
}

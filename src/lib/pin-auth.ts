import "server-only";
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { db } from "@/db";
import { appUser, deviceLogin } from "@/db/schema";
import { DEVICE_COOKIE, MAX_PIN_ATTEMPTS, SHARED_IDLE_MINUTES, readDeviceTokens, tokenHash, verifyPin } from "./pin";

/**
 * Quick sign-in with a PIN on a shared class phone (spec §7.2 pin_hash, §14). Only for people who
 * set it up on this phone (its cookie holds their token) and who do not need two-step sign-in.
 * The session it creates is marked shared and ends after 30 minutes without use.
 */
export function pinLogin() {
  return {
    id: "pin-login",
    endpoints: {
      pinSignIn: createAuthEndpoint(
        "/pin/sign-in",
        { method: "POST", body: z.object({ loginId: z.uuid(), pin: z.string().max(12) }) },
        async (ctx) => {
          const hashes = readDeviceTokens(ctx.getCookie(DEVICE_COOKIE)).map(tokenHash);
          if (!hashes.length) throw new APIError("UNAUTHORIZED", { message: "not_set_up" });
          const [login] = await db
            .select({ id: deviceLogin.id, userId: deviceLogin.userId, pinHash: appUser.pinHash, endDate: appUser.endDate })
            .from(deviceLogin)
            .innerJoin(appUser, eq(appUser.id, deviceLogin.userId))
            .where(and(eq(deviceLogin.id, ctx.body.loginId), inArray(deviceLogin.tokenHash, hashes), isNull(deviceLogin.revokedAt)));
          if (!login) throw new APIError("UNAUTHORIZED", { message: "not_set_up" });
          if (login.endDate && new Date(login.endDate).getTime() <= Date.now()) throw new APIError("UNAUTHORIZED", { message: "ended" });

          // Nobody is signed in yet, so row security would show no roles: ask the database directly
          // (security review 2026-11-29). Getting such a role also ends PIN sign-ins (drizzle/0017).
          const [mfa] = (await db.execute(sql`select app_user_requires_mfa(${login.userId}::uuid) as needs`)) as unknown as { needs: boolean }[];
          if (mfa?.needs) throw new APIError("FORBIDDEN", { message: "needs_mfa" });

          // Count the attempt before checking the PIN, in one step, so tries sent at the same moment
          // cannot get past the limit of MAX_PIN_ATTEMPTS.
          const [attempt] = await db
            .update(deviceLogin)
            .set({ failedAttempts: sql`${deviceLogin.failedAttempts} + 1` })
            .where(and(eq(deviceLogin.id, login.id), isNull(deviceLogin.revokedAt), lt(deviceLogin.failedAttempts, MAX_PIN_ATTEMPTS)))
            .returning({ failed: deviceLogin.failedAttempts });
          if (!attempt) {
            await db.update(deviceLogin).set({ revokedAt: new Date() }).where(and(eq(deviceLogin.id, login.id), isNull(deviceLogin.revokedAt)));
            throw new APIError("UNAUTHORIZED", { message: "locked" });
          }
          if (!(await verifyPin(ctx.body.pin, login.pinHash))) {
            if (attempt.failed >= MAX_PIN_ATTEMPTS) {
              await db.update(deviceLogin).set({ revokedAt: new Date() }).where(eq(deviceLogin.id, login.id));
              throw new APIError("UNAUTHORIZED", { message: "locked" });
            }
            throw new APIError("UNAUTHORIZED", { message: "wrong_pin" });
          }
          await db.update(deviceLogin).set({ failedAttempts: 0, lastUsedAt: new Date() }).where(eq(deviceLogin.id, login.id));

          const user = await ctx.context.internalAdapter.findUserById(login.userId);
          if (!user) throw new APIError("UNAUTHORIZED", { message: "not_set_up" });
          const now = new Date();
          const session = await ctx.context.internalAdapter.createSession(
            login.userId,
            true,
            { expiresAt: new Date(now.getTime() + 12 * 3600_000), sharedDevice: true, lastActiveAt: now },
            true,
          );
          // A browser-session cookie; the server ends the session after 30 idle minutes (src/lib/session.ts).
          await setSessionCookie(ctx, { session, user }, true);
          return ctx.json({ ok: true, idleMinutes: SHARED_IDLE_MINUTES });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}

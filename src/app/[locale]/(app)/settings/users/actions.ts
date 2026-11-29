"use server";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { hashPassword } from "better-auth/crypto";
import { withUserDb, dbErrorCode } from "@/db/rls";
import { appUser, authAccount, authSession, authTwoFactor, room, userBranchRole, userRoom } from "@/db/schema";
import { runAndReturn } from "@/lib/action-result";
import { requireSettings } from "@/lib/require-user";
import { isOwner } from "@/lib/permissions";
import type { CurrentUser } from "@/lib/session";
import { grantKey, parseGrants, temporaryPassword } from "./grants";

const loc = (fd: FormData) => z.enum(["ar", "en"]).catch("ar").parse(fd.get("locale"));

const details = z.object({
  name: z.string().trim().min(2).max(120),
  phone: z
    .string()
    .trim()
    .max(30)
    .transform((v) => v || null),
  locale: z.enum(["ar", "en"]),
});

type Tx = Parameters<Parameters<typeof withUserDb>[1]>[0];

/**
 * The owner's and company managers' accounts: only the owner may reset their password or two-step
 * sign-in, end their access or change their roles (security review 2026-11-29). The database enforces
 * the same rule (drizzle/0017_phase8_security.sql); this check gives a clear message first.
 */
async function mayManage(tx: Tx, me: CurrentUser, targetId: string): Promise<boolean> {
  if (isOwner(me)) return true;
  const rows = await tx
    .select({ id: userBranchRole.id })
    .from(userBranchRole)
    .where(and(eq(userBranchRole.userId, targetId), isNull(userBranchRole.branchId), inArray(userBranchRole.role, ["owner", "company_manager"])));
  return rows.length === 0;
}

export type CreateUserState = { status: "idle" } | { status: "ok"; userId: string; password: string } | { status: "error"; code: string };

/** Creates a staff account with a temporary password (returned once, never put in a URL). */
export async function createUser(_prev: CreateUserState, fd: FormData): Promise<CreateUserState> {
  const user = await requireSettings(loc(fd));
  try {
    const d = details.extend({ email: z.email().transform((e) => e.toLowerCase()) }).parse({
      name: fd.get("name"),
      email: fd.get("email"),
      phone: fd.get("phone") ?? "",
      locale: fd.get("userLocale"),
    });
    const grants = parseGrants(fd.getAll("grant"));
    if (grants.some((g) => g.role === "owner" || g.role === "company_manager") && !isOwner(user)) return { status: "error", code: "forbidden" };
    const password = temporaryPassword();
    const hash = await hashPassword(password);
    const userId = await withUserDb(user.id, async (tx) => {
      const [u] = await tx
        .insert(appUser)
        .values({ name: d.name, email: d.email, phone: d.phone, locale: d.locale, emailVerified: true })
        .returning({ id: appUser.id });
      await tx.insert(authAccount).values({ userId: u.id, accountId: u.id, providerId: "credential", password: hash });
      if (grants.length) await tx.insert(userBranchRole).values(grants.map((g) => ({ ...g, userId: u.id })));
      return u.id;
    });
    return { status: "ok", userId, password };
  } catch (e) {
    return { status: "error", code: e instanceof z.ZodError ? "invalid" : dbErrorCode(e) };
  }
}

export async function updateUser(fd: FormData) {
  const locale = loc(fd);
  const user = await requireSettings(locale);
  const id = z.uuid().parse(fd.get("id"));
  await runAndReturn(locale, `/settings/users/${id}`, async () => {
    const d = details
      .extend({ endDate: z.string().trim().transform((v) => v || null).pipe(z.iso.date().nullable()) })
      .parse({ name: fd.get("name"), phone: fd.get("phone") ?? "", locale: fd.get("userLocale"), endDate: fd.get("endDate") ?? "" });
    const wanted = parseGrants(fd.getAll("grant"));
    const isSelf = id === user.id;

    if (!isSelf && !isOwner(user) && wanted.some((g) => g.role === "owner" || g.role === "company_manager")) return { error: "ownerOnly" };
    return await withUserDb(user.id, async (tx) => {
      if (!isSelf && !(await mayManage(tx, user, id))) return { error: "ownerOnly" };
      await tx.update(appUser).set({ name: d.name, phone: d.phone, locale: d.locale, endDate: isSelf ? undefined : d.endDate, updatedAt: new Date() }).where(eq(appUser.id, id));
      if (isSelf) return; // Nobody edits their own roles (also enforced by the database).
      const current = await tx.select().from(userBranchRole).where(eq(userBranchRole.userId, id));
      const wantedKeys = new Set(wanted.map(grantKey));
      const currentKeys = new Set(current.map((c) => grantKey({ role: c.role, branchId: c.branchId })));
      for (const c of current) {
        if (!wantedKeys.has(grantKey({ role: c.role, branchId: c.branchId }))) {
          const del = await tx.delete(userBranchRole).where(eq(userBranchRole.id, c.id)).returning({ id: userBranchRole.id });
          if (del.length === 0) throw Object.assign(new Error("not allowed"), { code: "42501" });
        }
      }
      const toAdd = wanted.filter((g) => !currentKeys.has(grantKey(g)));
      if (toAdd.length) await tx.insert(userBranchRole).values(toAdd.map((g) => ({ ...g, userId: id })));
      if (d.endDate) await tx.delete(authSession).where(eq(authSession.userId, id));
      return undefined;
    });
  });
}

export type ResetPasswordState = { status: "idle" } | { status: "ok"; password: string } | { status: "error"; code: string };

/** New temporary password; signs the person out everywhere. */
export async function resetPassword(_prev: ResetPasswordState, fd: FormData): Promise<ResetPasswordState> {
  const user = await requireSettings(loc(fd));
  try {
    const id = z.uuid().parse(fd.get("id"));
    if (id === user.id) return { status: "error", code: "self" };
    const password = temporaryPassword();
    const hash = await hashPassword(password);
    const allowed = await withUserDb(
      user.id,
      async (tx) => {
        if (!(await mayManage(tx, user, id))) return false;
        await tx.update(authAccount).set({ password: hash, updatedAt: new Date() }).where(and(eq(authAccount.userId, id), eq(authAccount.providerId, "credential")));
        await tx.delete(authSession).where(eq(authSession.userId, id));
        // Recorded on the user row so the reset appears in the audit log (the password itself never is).
        await tx.update(appUser).set({ credentialsResetAt: new Date(), updatedAt: new Date() }).where(eq(appUser.id, id));
        return true;
      },
      { reason: "password reset by manager" },
    );
    if (!allowed) return { status: "error", code: "ownerOnly" };
    return { status: "ok", password };
  } catch (e) {
    return { status: "error", code: dbErrorCode(e) };
  }
}

/** For a lost phone: turns two-step sign-in off; privileged roles must set it up again at next sign-in. */
export async function resetMfa(fd: FormData) {
  const locale = loc(fd);
  const user = await requireSettings(locale);
  const id = z.uuid().parse(fd.get("id"));
  await runAndReturn(locale, `/settings/users/${id}`, async () => {
    if (id === user.id) return { error: "self" };
    return await withUserDb(
      user.id,
      async (tx) => {
        if (!(await mayManage(tx, user, id))) return { error: "ownerOnly" };
        await tx.delete(authTwoFactor).where(eq(authTwoFactor.userId, id));
        await tx.update(appUser).set({ twoFactorEnabled: false, updatedAt: new Date() }).where(eq(appUser.id, id));
        await tx.delete(authSession).where(eq(authSession.userId, id));
        return undefined;
      },
      { reason: "two-step sign-in reset by manager" },
    );
  });
}

/** Rooms a teacher looks after (spec §5 "room" scope): they see only those children. */
export async function saveTeacherRooms(fd: FormData) {
  const locale = loc(fd);
  const user = await requireSettings(locale);
  const id = z.uuid().parse(fd.get("id"));
  const rooms = z.array(z.uuid()).parse(fd.getAll("roomIds"));
  await runAndReturn(locale, `/settings/users/${id}`, async () => {
    await withUserDb(user.id, async (tx) => {
      const current = await tx.select({ roomId: userRoom.roomId }).from(userRoom).where(eq(userRoom.userId, id));
      const keep = new Set(rooms);
      for (const r of current) if (!keep.has(r.roomId)) await tx.delete(userRoom).where(and(eq(userRoom.userId, id), eq(userRoom.roomId, r.roomId)));
      const have = new Set(current.map((r) => r.roomId));
      for (const roomId of rooms) {
        if (have.has(roomId)) continue;
        const [r] = await tx.select({ branchId: room.branchId }).from(room).where(eq(room.id, roomId));
        if (r) await tx.insert(userRoom).values({ userId: id, roomId, branchId: r.branchId });
      }
    });
  });
}

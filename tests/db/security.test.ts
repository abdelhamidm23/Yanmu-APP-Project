/**
 * Phase 8 security review (drizzle/0017_phase8_security.sql), against a real PostgreSQL.
 * - Only the owner changes the owner's and company managers' accounts and the company manager role.
 * - A role that needs two-step sign-in ends that person's quick-PIN sign-ins.
 * - PIN fingerprints never reach the audit log.
 */
import "dotenv/config";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Role } from "@/lib/roles";

const owner = postgres(process.env.MIGRATION_DATABASE_URL!, { max: 2, onnotice: () => {} });
const app = postgres(process.env.DATABASE_URL!, { max: 4, onnotice: () => {} });
type Sql = postgres.TransactionSql;
const run = `sec-${Date.now()}`;
const users: Record<string, string> = {};
let branchA: string;

async function makeUser(label: string, grants: [Role, string | null][]) {
  const [u] = await owner`insert into app_user (full_name, email) values (${label}, ${`${label}.${run}@test.invalid`}) returning id`;
  await owner`insert into auth_account (user_id, account_id, provider_id, password) values (${u.id}, ${u.id}, 'credential', 'x')`;
  for (const [role, branch] of grants) await owner`insert into user_branch_role (user_id, branch_id, role) values (${u.id}, ${branch}, ${role})`;
  return u.id as string;
}

async function as<T>(userId: string | null, fn: (tx: Sql) => Promise<T>): Promise<T> {
  let result: T;
  const rollback = new Error("rollback");
  try {
    await app.begin(async (tx) => {
      if (userId) await tx`select set_config('app.user_id', ${userId}, true)`;
      result = await fn(tx);
      throw rollback;
    });
  } catch (e) {
    if (e !== rollback) throw e;
  }
  return result!;
}

async function expectDenied(tx: Sql, statement: (sp: Sql) => Promise<unknown>) {
  await expect(tx.savepoint((sp) => statement(sp))).rejects.toMatchObject({ code: "42501" });
}

beforeAll(async () => {
  const [{ id: orgId }] = await owner`select id from organization limit 1`;
  [{ id: branchA }] = await owner`insert into branch (org_id, name_ar, name_en, code) values (${orgId}, 'س', 'Sec A', ${`${run}-A`}) returning id`;
  users.owner = await makeUser("owner", [["owner", null]]);
  users.cm = await makeUser("cm", [["company_manager", null]]);
  users.cm2 = await makeUser("cm2", [["company_manager", null]]);
  users.teacher = await makeUser("teacher", [["teacher", branchA]]);
  for (const id of [users.owner, users.cm2]) {
    await owner`insert into auth_two_factor (user_id, secret, backup_codes) values (${id}, 's', 'b')`;
    await owner`update app_user set mfa_enabled = true where id = ${id}`;
  }
});

afterAll(async () => {
  await app.end();
  await owner.end();
});

describe("only the owner changes the owner's and company managers' accounts", () => {
  it("a company manager cannot reset the owner's or another company manager's password, two-step or end date", async () => {
    await as(users.cm, async (tx) => {
      for (const target of [users.owner, users.cm2]) {
        await expectDenied(tx, (sp) => sp`update auth_account set password = 'stolen' where user_id = ${target}`);
        await expectDenied(tx, (sp) => sp`delete from auth_two_factor where user_id = ${target}`);
        await expectDenied(tx, (sp) => sp`update auth_two_factor set secret = 'mine' where user_id = ${target}`);
        await expectDenied(tx, (sp) => sp`insert into auth_two_factor (user_id, secret, backup_codes) values (${target}, 's', 'b')`);
        await expectDenied(tx, (sp) => sp`update app_user set end_date = '2020-01-01' where id = ${target}`);
        await expectDenied(tx, (sp) => sp`update app_user set mfa_enabled = false where id = ${target}`);
        await expectDenied(tx, (sp) => sp`update app_user set email = 'x@evil.invalid' where id = ${target}`);
      }
    });
  });

  it("a company manager still manages other staff, and their own account", async () => {
    await as(users.cm, async (tx) => {
      const r = await tx`update auth_account set password = 'new' where user_id = ${users.teacher} returning user_id`;
      expect(r.length).toBe(1);
      await tx`update app_user set end_date = '2031-01-01' where id = ${users.teacher}`;
      await tx`update app_user set full_name = 'CM renamed' where id = ${users.cm}`;
      await tx`update auth_account set password = 'mine' where user_id = ${users.cm}`;
    });
  });

  it("the owner can change company managers' accounts", async () => {
    await as(users.owner, async (tx) => {
      const r = await tx`update auth_account set password = 'reset' where user_id = ${users.cm} returning user_id`;
      expect(r.length).toBe(1);
      await tx`update app_user set end_date = '2031-01-01' where id = ${users.cm}`;
    });
  });

  it("only the owner gives or removes the company manager role", async () => {
    await as(users.cm, async (tx) => {
      await expectDenied(tx, (sp) => sp`insert into user_branch_role (user_id, branch_id, role) values (${users.teacher}, null, 'company_manager')`);
      const removed = await tx`delete from user_branch_role where user_id = ${users.cm2} returning id`;
      expect(removed.length).toBe(0);
      // Ordinary roles are still the company manager's to give.
      await tx`insert into user_branch_role (user_id, branch_id, role) values (${users.teacher}, ${branchA}, 'front_desk')`;
    });
    await as(users.owner, async (tx) => {
      await tx`insert into user_branch_role (user_id, branch_id, role) values (${users.teacher}, null, 'company_manager')`;
    });
  });

  it("the sign-in library itself (no person set) still works on every account", async () => {
    await as(null, async (tx) => {
      const r = await tx`update auth_account set password = 'own-change' where user_id = ${users.owner} returning user_id`;
      expect(r.length).toBe(1);
    });
  });
});

describe("quick PIN and roles that need two-step sign-in", () => {
  it("giving such a role ends the person's PIN sign-ins and removes their PIN", async () => {
    const person = await makeUser("pin-person", [["teacher", branchA]]);
    await owner`update app_user set pin_hash = 'scrypt:salt:hash' where id = ${person}`;
    await owner`insert into device_login (user_id, token_hash) values (${person}, ${`tok-${run}`})`;
    const [before] = await app`select app_user_requires_mfa(${person}::uuid) as needs`;
    expect(before.needs).toBe(false);

    await owner`insert into user_branch_role (user_id, branch_id, role) values (${person}, ${branchA}, 'accountant')`;
    const [login] = await owner`select revoked_at from device_login where user_id = ${person}`;
    const [u] = await owner`select pin_hash from app_user where id = ${person}`;
    expect(login.revoked_at).not.toBeNull();
    expect(u.pin_hash).toBeNull();
    // The PIN sign-in asks the database directly, because nobody is signed in yet.
    const [after] = await app`select app_user_requires_mfa(${person}::uuid) as needs`;
    expect(after.needs).toBe(true);
  });

  it("PIN fingerprints never reach the audit log", async () => {
    await owner`update app_user set pin_hash = 'scrypt:secret-salt:secret-hash' where id = ${users.teacher}`;
    const rows = await owner`
      select before, after from audit_event where table_name = 'app_user' and row_id = ${users.teacher} order by at desc limit 1`;
    expect(JSON.stringify(rows)).not.toContain("secret-hash");
    expect(rows[0].after.pin_hash).toBe("set");
  });
});

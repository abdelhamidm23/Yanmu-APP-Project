import { z } from "zod";
import { ROLES, type Role } from "@/lib/roles";

/** Roles that only make sense for one branch (spec §5 "own"/"room"). */
export const BRANCH_ONLY: readonly Role[] = ["branch_manager", "front_desk", "teacher"];
/** Roles that are always organization-wide. */
export const ORG_ONLY: readonly Role[] = ["owner", "company_manager"];

export interface Grant {
  role: Role;
  branchId: string | null;
}

/** Checkbox values look like "teacher:<branch uuid>" or "accountant:all". */
export function parseGrants(values: FormDataEntryValue[]): Grant[] {
  const grants = values.map((v) => {
    const [role, scope] = String(v).split(":");
    return z
      .object({ role: z.enum(ROLES), branchId: z.union([z.literal("all").transform(() => null), z.uuid()]) })
      .parse({ role, branchId: scope });
  });
  for (const g of grants) {
    if (g.branchId === null && BRANCH_ONLY.includes(g.role)) throw new z.ZodError([]);
    if (g.branchId !== null && ORG_ONLY.includes(g.role)) throw new z.ZodError([]);
  }
  return grants;
}

export const grantKey = (g: Grant) => `${g.role}:${g.branchId ?? "all"}`;

/**
 * Readable temporary password, e.g. "Kite-7342-Maple-0815": about 36 bits, so with the sign-in limit
 * (10 tries a minute) it cannot be guessed before the person signs in and sets their own.
 */
export function temporaryPassword(): string {
  const words = [
    "Palm", "Nile", "Lotus", "Maple", "Cedar", "Kite", "Olive", "River", "Amber", "Coral", "Dune", "Mint",
    "Falcon", "Garden", "Harbor", "Island", "Jasmine", "Lemon", "Meadow", "Orange", "Pearl", "Quartz", "Sahara", "Tulip",
    "Valley", "Willow", "Breeze", "Comet", "Delta", "Ember", "Forest", "Glacier",
  ];
  const n = (m: number) => crypto.getRandomValues(new Uint32Array(1))[0] % m;
  const digits = () => String(n(10000)).padStart(4, "0");
  return `${words[n(words.length)]}-${digits()}-${words[n(words.length)]}-${digits()}`;
}

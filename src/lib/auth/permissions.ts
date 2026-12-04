/**
 * Role → permission matrix.
 *
 * Kept free of Next.js imports so it can be exercised directly by the security
 * test harness. Every read is `financial:read`; everything that changes money or
 * master data needs a narrower grant.
 */
export const ROLES = ["owner", "admin", "accountant", "viewer"] as const;

export type Role = (typeof ROLES)[number];

export type Permission =
  | "financial:read"
  | "transaction:write"
  | "transaction:reverse"
  | "verification:write"
  | "party:write"
  | "account:write"
  | "business:write"
  | "member:manage";

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: [
    "financial:read",
    "transaction:write",
    "transaction:reverse",
    "verification:write",
    "party:write",
    "account:write",
    "business:write",
    "member:manage",
  ],
  admin: [
    "financial:read",
    "transaction:write",
    "transaction:reverse",
    "verification:write",
    "party:write",
    "account:write",
    "business:write",
  ],
  accountant: [
    "financial:read",
    "transaction:write",
    "transaction:reverse",
    "verification:write",
    "party:write",
  ],
  viewer: ["financial:read"],
};

export function isRole(value: string | null | undefined): value is Role {
  return !!value && (ROLES as readonly string[]).includes(value);
}

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function permissionsOf(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS[role];
}

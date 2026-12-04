/**
 * Shared shape of a deletion request.
 *
 * Kept out of the `"use server"` action module on purpose: a server-action file
 * may only export async functions, so a constant read by a client component
 * from there is not an array at runtime. The action and the form both import
 * from this plain module instead.
 */
export const DELETION_SCOPES = ["account", "records", "both"] as const;

export type DeletionScope = (typeof DELETION_SCOPES)[number];

export type DeletionState =
  | { status: "idle" }
  | { status: "ok"; at: string; scope: DeletionScope }
  | {
      status: "error";
      message:
        | "unauthenticated"
        | "forbidden"
        | "confirm"
        | "acknowledge"
        | "pending"
        | "generic";
      /** The scope the person chose, so a typo does not silently change it. */
      scope?: DeletionScope;
    };

export function isDeletionScope(value: string): value is DeletionScope {
  return (DELETION_SCOPES as readonly string[]).includes(value);
}

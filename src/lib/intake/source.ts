/**
 * Where a draft came from.
 *
 * This is audit metadata, not a branch: every source runs the same extraction,
 * planning and posting path. It exists so the transaction can say honestly what
 * evidence it came from, and so a document can be reclaimed idempotently.
 */
import "server-only";

export const INTAKE_SOURCES = ["text", "document", "image", "whatsapp", "voice", "statement", "recent"] as const;

export type IntakeSource = (typeof INTAKE_SOURCES)[number];

export function isIntakeSource(value: unknown): value is IntakeSource {
  return typeof value === "string" && (INTAKE_SOURCES as readonly string[]).includes(value);
}

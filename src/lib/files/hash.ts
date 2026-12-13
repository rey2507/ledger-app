/** SHA-256 of bytes or text, as lowercase hex. Used for evidence fingerprints. */
import "server-only";

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const source = typeof data === "string" ? new TextEncoder().encode(data) : data;
  // Copy into a fresh buffer: digest() wants an ArrayBuffer-backed view, and a
  // subarray of an uploaded file is not one.
  const bytes = new Uint8Array(source.length);
  bytes.set(source);
  const digest = await crypto.subtle.digest("SHA-256", bytes.buffer);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

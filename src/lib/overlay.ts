/**
 * Shared overlay plumbing.
 *
 * The navigation drawer and the full-screen assistant can hand over to each
 * other in the same commit. A plain body-overflow save/restore would let the
 * closing surface release the lock the opening one just took, so the lock is
 * counted and only the last release restores the page.
 */
let lockCount = 0;
let previousOverflow = "";

export function lockPageScroll(): void {
  if (typeof document === "undefined") return;
  if (lockCount === 0) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  lockCount += 1;
}

export function unlockPageScroll(): void {
  if (typeof document === "undefined" || lockCount === 0) return;
  lockCount -= 1;
  if (lockCount === 0) document.body.style.overflow = previousOverflow;
}

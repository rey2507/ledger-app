"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { getWorkspace } from "@/lib/auth/context";
import { SOUND_COOKIE } from "@/lib/sound";

/**
 * Stores the person's sound choice in this browser for a year. Only "off" is
 * stored as off; any other value turns sound on again. Nothing is written to
 * the database, so the choice is per device, like the theme.
 */
export async function setSound(formData: FormData): Promise<void> {
  // A cookie-only preference, but still a signed-in setting: an anonymous
  // request has no settings screen and no reason to write it.
  const context = await getWorkspace();
  if (!context) return;
  const value = String(formData.get("sound") ?? "");
  const store = await cookies();
  store.set(SOUND_COOKIE, value === "off" ? "off" : "on", {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });
  revalidatePath("/", "layout");
}

import { redirect } from "next/navigation";
import { AudioUnlock } from "@/components/audio-unlock";
import { AppChrome } from "@/components/chrome";
import { requireWorkspace } from "@/lib/auth/context";
import { needsWelcome } from "@/lib/onboarding";
import { getLocale, getSound, getTheme } from "@/lib/workspace";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Unauthenticated visitors never reach a page below this layout.
  const context = await requireWorkspace();
  // A phone-first account sees the welcome screen once; it is skippable, and an
  // account with no phone identity (email/password staff) never sees it.
  if (await needsWelcome(context.user.id)) redirect("/welcome");
  const locale = await getLocale();
  const theme = await getTheme();
  const sound = await getSound();

  return (
    <AppChrome
      businessName={context.business.name}
      legalName={context.business.legal_name ?? context.business.name}
      ownerName={context.user.name}
      ownerRole={context.role}
      locale={locale}
      theme={theme}
    >
      {children}
      {sound && <AudioUnlock />}
    </AppChrome>
  );
}

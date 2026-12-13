import { AudioUnlock } from "@/components/audio-unlock";
import { AppChrome } from "@/components/chrome";
import { requireWorkspace } from "@/lib/auth/context";
import { getLocale, getSound, getTheme } from "@/lib/workspace";

/**
 * The signed-in shell for the root page.
 *
 * The `(app)` group keeps its own layout because it is the shared segment
 * layout for every protected page. This component gives `/` the same chrome
 * when a session exists, without changing the protected route tree.
 */
export async function AuthenticatedShell({ children }: { children: React.ReactNode }) {
  const context = await requireWorkspace();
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

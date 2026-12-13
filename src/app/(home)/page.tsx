import { Suspense } from "react";
import { redirect } from "next/navigation";
import { AuthenticatedShell } from "@/components/authenticated-shell";
import { Dashboard } from "@/components/dashboard";
import { DashboardSkeleton } from "@/components/dashboard-skeleton";
import { LandingPage } from "@/components/landing-page";
import { getWorkspace } from "@/lib/auth/context";
import { needsWelcome } from "@/lib/onboarding";

export const dynamic = "force-dynamic";

/**
 * The default page.
 *
 * The session is resolved on the server before anything is chosen, so there is
 * no flash of the wrong screen and no client-side auth request. A valid session
 * renders the signed-in dashboard with its usual chrome; no session, an expired
 * session or an invalid one renders the public landing page. Signing in is only
 * ever reached through the explicit link on that page.
 */
export default async function HomePage() {
  const context = await getWorkspace();
  if (!context) return <LandingPage />;
  // Resolved before anything renders, so the welcome step is an HTTP redirect
  // rather than a late client-side jump once the dashboard shell has streamed.
  if (await needsWelcome(context.user.id)) redirect("/welcome");

  return (
    <AuthenticatedShell>
      <Suspense fallback={<DashboardSkeleton />}>
        <Dashboard />
      </Suspense>
    </AuthenticatedShell>
  );
}

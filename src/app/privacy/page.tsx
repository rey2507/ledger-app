import type { Metadata } from "next";
import { LegalPage } from "@/components/legal-page";
import { getTranslator } from "@/lib/i18n";
import { getLocale } from "@/lib/workspace";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  return { title: getTranslator(locale)("legal.privacy") };
}

export default function PrivacyPage() {
  return <LegalPage kind="privacy" />;
}

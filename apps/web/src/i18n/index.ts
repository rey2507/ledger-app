export type LanguageResource = { code: string; name: string; released: boolean; labels: Record<string, string> };

export const resources: LanguageResource[] = [
  { code: "en", name: "English", released: true, labels: { chooseLanguage: "Choose your language", home: "Ledger", addContact: "Add contact", recordSale: "Record sale", receiveMoney: "Money received", balances: "Balances", saved: "Saved by server", noContacts: "No contacts yet", stagingBanner: "Test version. Do not enter real money you cannot afford to lose." } },
  { code: "as", name: "অসমীয়া", released: false, labels: {} },
  { code: "bn", name: "বাংলা", released: false, labels: {} },
  { code: "brx", name: "बड़ो", released: false, labels: {} },
  { code: "doi", name: "डोगरी", released: false, labels: {} },
  { code: "gu", name: "ગુજરાતી", released: false, labels: {} },
  { code: "hi", name: "हिन्दी", released: false, labels: {} },
  { code: "kn", name: "ಕನ್ನಡ", released: false, labels: {} },
  { code: "ks", name: "कॉशुर / کٲشُر", released: false, labels: {} },
  { code: "kok", name: "कोंकणी", released: false, labels: {} },
  { code: "mai", name: "मैथिली", released: false, labels: {} },
  { code: "ml", name: "മലയാളം", released: false, labels: {} },
  { code: "mni", name: "মৈতৈলোন্", released: false, labels: {} },
  { code: "mr", name: "मराठी", released: false, labels: {} },
  { code: "ne", name: "नेपाली", released: false, labels: {} },
  { code: "or", name: "ଓଡ଼ିଆ", released: false, labels: {} },
  { code: "pa", name: "ਪੰਜਾਬੀ", released: false, labels: {} },
  { code: "sa", name: "संस्कृतम्", released: false, labels: {} },
  { code: "sat", name: "संताली", released: false, labels: {} },
  { code: "sd", name: "سنڌي", released: false, labels: {} },
  { code: "ta", name: "தமிழ்", released: false, labels: {} },
  { code: "te", name: "తెలుగు", released: false, labels: {} },
  { code: "ur", name: "اردو", released: false, labels: {} }
];

export function loadLanguage(): string | null {
  return window.localStorage.getItem("ledger.language");
}

export function saveLanguage(code: string): void {
  window.localStorage.setItem("ledger.language", code);
}

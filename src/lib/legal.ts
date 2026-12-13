import type { Locale } from "./i18n/config";

/**
 * Long-form legal content.
 *
 * The interface labels live in `lib/i18n` like the rest of the product. The
 * document bodies are kept here, in structured form, so a translation can be
 * added per locale without touching the page or its layout. Only English exists
 * today, and the page says so instead of pretending otherwise.
 *
 * Every fact only the business can supply is written as [A PLACEHOLDER] and
 * rendered as one, so nothing here reads as a confirmed legal detail.
 */
export type LegalKind = "privacy" | "terms";

export type LegalBlock =
  | { kind: "paragraph"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "subheading"; text: string }
  | { kind: "callout"; title?: string; text: string; tone?: "note" | "warning" };

export interface LegalSection {
  id: string;
  heading: string;
  blocks: LegalBlock[];
}

export interface LegalDocument {
  kind: LegalKind;
  title: string;
  intro: string;
  updated: string;
  version: string;
  sections: LegalSection[];
}

const PRIVACY: LegalDocument = {
  kind: "privacy",
  title: "Privacy Policy",
  intro:
    "This policy explains what information Ledger App handles, why it is needed, who can see it and the choices you have. It is written for a small-business owner, not a lawyer.",
  updated: "2026-12-04",
  version: "Draft 0.1",
  sections: [
    {
      id: "who-we-are",
      heading: "Who we are",
      blocks: [
        {
          kind: "paragraph",
          text: "Ledger App is a bookkeeping and business-record tool for small businesses in India. It is operated by [LEGAL ENTITY NAME], whose registered address is [REGISTERED ADDRESS].",
        },
        {
          kind: "paragraph",
          text: "For privacy questions, write to [SUPPORT EMAIL]. Our grievance officer is [GRIEVANCE OFFICER NAME], reachable at [GRIEVANCE OFFICER EMAIL] or [GRIEVANCE OFFICER PHONE].",
        },
        {
          kind: "paragraph",
          text: "This policy applies to the app at [PRODUCT DOMAIN] and to messages you send us about it.",
        },
        {
          kind: "callout",
          tone: "note",
          text: "Our legal entity name, registered address, contact details and grievance officer are not confirmed yet. They appear in [square brackets] and must be completed before this policy is shown to real customers.",
        },
      ],
    },
    {
      id: "scope",
      heading: "What this policy covers",
      blocks: [
        {
          kind: "paragraph",
          text: "This policy covers the Ledger App website and the records held in your workspace. It does not cover the Truecaller app, your mobile network operator, your SMS provider or any other service you use separately. Those services have their own privacy policies.",
        },
        {
          kind: "paragraph",
          text: "Ledger App is a tool for businesses. It is not meant for personal, family or household record-keeping, and it is not for anyone under 18.",
        },
      ],
    },
    {
      id: "information-we-collect",
      heading: "Information we collect",
      blocks: [
        { kind: "subheading", text: "Account and sign-in information" },
        {
          kind: "list",
          items: [
            "Your mobile number, which is your main sign-in identity.",
            "Your name, and an email address and password if you sign in that way.",
            "One-time codes and recovery codes, plus the outcome of sign-in attempts. Codes are stored in a form that cannot be read back.",
            "Device and browser details, IP address, and the times you sign in or use a session. This powers the signed-in devices list and helps us spot abuse.",
            "Your language and theme choices, stored in cookies on your device.",
          ],
        },
        { kind: "subheading", text: "Business details" },
        {
          kind: "paragraph",
          text: "Your business name, legal name, address, phone, email and GSTIN, along with its timezone, currency, and the names and roles of the people you invite to the workspace.",
        },
        { kind: "subheading", text: "Ledger records" },
        {
          kind: "list",
          items: [
            "Entries: date, amount, type, description, notes, reference numbers and due dates.",
            "Customers and suppliers: name, contact person, phone, email, GSTIN, address and notes.",
            "Accounts, categories and payment methods.",
            "Journal lines, verification status, attached evidence, and the history of every change.",
          ],
        },
        {
          kind: "paragraph",
          text: "Some of this information is about other people, such as your customers and suppliers. You are responsible for having a lawful reason to record their details in your books.",
        },
        { kind: "subheading", text: "Files you upload" },
        {
          kind: "paragraph",
          text: "You can attach a PNG, JPG, WebP or PDF file of up to 5 MB to an entry as evidence, such as a bill, receipt, screenshot or bank slip. The file is stored as you supplied it. This version does not read text inside it, scan it for data, or send it to an AI service.",
        },
        { kind: "subheading", text: "Text, images, voice and imported statements" },
        {
          kind: "list",
          items: [
            "Text and images: descriptions, notes, references and the files above are stored as part of your records.",
            "Voice: this version has no voice input. If voice entry is added, this policy will describe the audio and any transcript before it is switched on.",
            "Imported statements: this version does not offer automatic bank-statement import. If our team imports an existing ledger for you at your request, the file and the rows it produces are handled as part of your workspace.",
          ],
        },
        {
          kind: "callout",
          title: "Features not enabled in this version",
          tone: "warning",
          text: "Voice entry, automatic statement reading (OCR), live bank feeds, payment-gateway connections and external AI processing are not part of Ledger App today. This policy will be updated before any of them is enabled for customers.",
        },
      ],
    },
    {
      id: "cookies",
      heading: "Cookies and local preferences",
      blocks: [
        {
          kind: "paragraph",
          text: "We use a small number of cookies that the app needs to work. We do not use advertising cookies, and this version has no third-party analytics or tracking scripts.",
        },
        {
          kind: "list",
          items: [
            "Session cookie: keeps you signed in. It is HttpOnly, SameSite=Lax, and Secure when the site is served over HTTPS.",
            "Theme and language cookies: remember how you prefer to read the app.",
            "Truecaller binding cookie: a short-lived cookie (about ten minutes) that ties the browser that started a Truecaller sign-in to that request.",
          ],
        },
        {
          kind: "paragraph",
          text: "You can clear these cookies in your browser. Clearing the session cookie signs you out.",
        },
      ],
    },
    {
      id: "truecaller",
      heading: "Signing in with Truecaller",
      blocks: [
        {
          kind: "paragraph",
          text: "Truecaller sign-in is optional and only appears on Android devices with the Truecaller app installed. You can always use a one-time code instead.",
        },
        {
          kind: "paragraph",
          text: "When you tap Continue with Truecaller, Ledger App asks the Truecaller app to open its consent screen. The request includes our app name, a random one-time request code and your chosen language. Truecaller decides what it shows you and what it asks you to agree to.",
        },
        {
          kind: "paragraph",
          text: "If you approve, Truecaller sends our server a one-time access token. Our server uses that token once to request your verified mobile number from Truecaller's profile service. Ledger App reads only the phone number. We do not store your Truecaller name, email address, postal address, contacts or online identities, and we never receive your Truecaller password.",
        },
        {
          kind: "paragraph",
          text: "We store the phone number as your sign-in identity, together with the request's outcome, expiry time and the IP address that started it, for security and abuse prevention. A failed or cancelled request creates no account.",
        },
        {
          kind: "paragraph",
          text: "Truecaller handles its consent screen and its own data under its privacy policy and terms, which we do not control. If you do not want to use Truecaller, use the one-time code.",
        },
        {
          kind: "paragraph",
          text: "A Truecaller confirmation proves control of a mobile number. It does not prove that you own a business or that you are authorised to keep its books.",
        },
      ],
    },
    {
      id: "how-we-use-information",
      heading: "How we use information",
      blocks: [
        { kind: "paragraph", text: "We use the information above only to run Ledger App for you:" },
        {
          kind: "list",
          items: [
            "Sign you in and keep your session secure.",
            "Keep your books: post entries, and calculate balances, outstanding amounts, summaries and reports.",
            "Show how each entry was recorded, what evidence is attached, and whether it has been reconciled.",
            "Answer your questions in Ledger AI. Every figure is calculated inside the app from your own records. When wording help is available, a short set of calculated totals and a few names may be sent to our AI provider; your full ledger, files and voice audio are not sent.",
            "Show the people and devices with access to a workspace, and let an owner manage them.",
            "Protect the service: prevent abuse, apply rate limits, investigate errors and keep an audit trail.",
            "Meet legal obligations and enforce our terms.",
          ],
        },
        {
          kind: "paragraph",
          text: "We do not sell personal information. We do not use your financial records for advertising, and we do not use them to train external AI models.",
        },
        {
          kind: "paragraph",
          text: "The assistant is read-only. It answers questions and does not post, edit, reverse or verify an entry; those changes need a person to submit them.",
        },
      ],
    },
    {
      id: "consent-and-law",
      heading: "Consent and lawful handling",
      blocks: [
        {
          kind: "paragraph",
          text: "We handle personal information to provide a service you have asked for, to keep it secure, and with your consent where consent is required. Under Indian law, including the Digital Personal Data Protection Act, 2023 where it applies, you may withdraw consent by closing your account or asking us to stop processing a feature. Withdrawing consent can mean you can no longer use that feature.",
        },
        {
          kind: "callout",
          tone: "warning",
          text: "This section states an intention, not a compliance certification. Our lawful basis and consent wording must be reviewed by an Indian lawyer.",
        },
      ],
    },
    {
      id: "storage-and-security",
      heading: "Storage, retention and security",
      blocks: [
        {
          kind: "paragraph",
          text: "Your workspace is stored in a managed database and file store operated for us by our hosting provider. The current preview uses Cloudflare D1 for structured records and Cloudflare R2 for uploaded files. [DATA LOCATION AND HOSTING REGION — TO BE CONFIRMED]",
        },
        {
          kind: "paragraph",
          text: "Access is restricted to people who need it to operate and support the service. Inside your workspace, access follows roles: owners and admins can change business settings and membership, accountants can record and verify entries, and viewers can only read.",
        },
        {
          kind: "paragraph",
          text: "Security measures include server-side sessions stored as one-way hashes, one-way password hashes, hashed recovery codes, HttpOnly cookies, a membership check on every request, and database rules that stop one business's records being written into another's.",
        },
        {
          kind: "paragraph",
          text: "We keep active records while your account is open. If you ask us to delete records, we remove them within [RETENTION PERIOD FOR DELETION REQUESTS — TO BE CONFIRMED], except where we must keep them to meet a legal obligation or resolve a dispute. Backups are kept for [BACKUP RETENTION PERIOD — TO BE CONFIRMED] and then overwritten. Audit and security logs may be kept longer.",
        },
        {
          kind: "paragraph",
          text: "No service can promise perfect security. If you think someone has accessed your account without permission, contact [SECURITY EMAIL] immediately.",
        },
      ],
    },
    {
      id: "sharing",
      heading: "When we share information",
      blocks: [
        { kind: "paragraph", text: "We share personal information only in these situations:" },
        {
          kind: "list",
          items: [
            "Service providers. Our hosting, database and file-storage provider processes data on our instructions. If an SMS provider is configured, it receives the mobile number and the message needed to deliver a one-time code. Providers get only what they need for that task.",
            "Truecaller, only when you choose Truecaller sign-in. The request and the verified number are handled as described above.",
            "People in your workspace. Members you or another owner invite can see the records their role allows.",
            "Legal and safety. We may disclose information where the law requires it, to answer a valid legal request, or to protect the rights and safety of users and the public.",
            "A business transfer. If the service is sold or merged, information may transfer to the new operator, and we will tell you before your data becomes subject to a different policy.",
          ],
        },
        {
          kind: "paragraph",
          text: "We do not sell personal information, and we do not share it with advertisers.",
        },
        {
          kind: "callout",
          tone: "note",
          title: "Integrations that are actually enabled",
          text: "Truecaller sign-in when a partner key is configured, SMS one-time codes when an SMS provider is configured, and managed hosting, database and file storage. No payment gateway, live bank feed, advertising network or external AI provider is connected.",
        },
      ],
    },
    {
      id: "bank-sms",
      heading: "Bank SMS messages from the Android companion",
      blocks: [
        {
          kind: "paragraph",
          text: "The Android companion is optional. When you install it and turn on SMS tracking, it reads new messages sent by your bank or a payment app and sends candidate transaction messages to your Ledger App workspace. The website itself cannot read SMS; only the companion app can, and only after Android shows you a permission prompt.",
        },
        {
          kind: "list",
          items: [
            "The companion asks only for the SMS receive permission. It does not read your existing inbox, your contacts, your call log or your personal conversations, and it does not ask to become your default SMS app.",
            "One-time passwords, passwords, promotional messages and messages from ordinary mobile numbers are filtered out on the phone and are not uploaded.",
            "For a bank message it keeps the sender, time, message text and the fields it extracts: amount, direction, reference, counterparty, narration and any available balance. The balance is stored as context, never added to your books.",
            "The message text and extracted fields are stored in your business workspace, encrypted in transit and at rest, and are visible only to people who can already see that business.",
          ],
        },
        {
          kind: "subheading",
          text: "Remote AI is off by default",
        },
        {
          kind: "paragraph",
          text: "A message is parsed by fixed rules first. If remote AI interpretation is enabled for a paired device, the only provider used is Freebuff AI, an OpenAI-compatible service. The request contains the business name, the credit/debit direction, the bank code, the counterparty name and UPI ID if the message already has them, and a shortened narration with account numbers, long reference numbers and e-mail addresses removed. The amount, date and bank reference are not sent at all, and the model cannot change them. The reply is accepted only for a business/personal suggestion, a note, or a counterparty name that already appears word for word in the message. AI is never used to train a model on your data, and SMS data is never sold or used for advertising.",
        },
        {
          kind: "paragraph",
          text: "Remote AI is capped per business and per device each day, and the cap is enforced on the server before a request is made. When the cap is reached, when consent is off, or when the provider fails, the message is processed by the fixed rules only and stays available for review.",
        },
        {
          kind: "paragraph",
          text: "You can pause tracking, turn off AI, revoke a device or delete stored message text at any time. Deleting message text keeps the ledger entries you confirmed and the audit record that they came from a bank notification; it does not rewrite your books.",
        },
        {
          kind: "callout",
          tone: "note",
          text: "A bank SMS is evidence that your bank sent a notification. It is not proof that money settled. Ledger App keeps SMS-derived entries marked unverified until an imported bank statement confirms them.",
        },
      ],
    },
    {
      id: "your-rights",
      heading: "Access, correction, export and deletion",
      blocks: [
        { kind: "paragraph", text: "You can:" },
        {
          kind: "list",
          items: [
            "See and correct your business details, customers, suppliers, accounts and entries in the app. Corrections are recorded in the entry's history.",
            "Export your financial records as CSV from Settings, under Your data.",
            "Ask for a copy of the personal information we hold about you.",
            "Ask us to correct information you cannot change in the app.",
            "Ask us to delete your sign-in account, your business's financial records, or both, from Settings or by writing to [SUPPORT EMAIL].",
            "Withdraw consent for an optional feature, such as Truecaller sign-in, simply by not using it.",
          ],
        },
        {
          kind: "paragraph",
          text: "We check that a request comes from you or an authorised member of the business before we act. We aim to respond within [RESPONSE WINDOW — TO BE CONFIRMED, AND AT LEAST THE PERIOD REQUIRED BY LAW].",
        },
        {
          kind: "paragraph",
          text: "Deleting a sign-in account removes your access and the personal details attached to it. Deleting a business's financial records removes its entries, evidence and history. These are separate choices because Indian tax and accounting rules can require business records to be kept for a minimum period. Where the law requires retention, we will explain what must stay and for how long instead of deleting it silently.",
        },
        {
          kind: "paragraph",
          text: "If you are not satisfied with our response, you can contact our grievance officer or complain to the Data Protection Board of India established under the Digital Personal Data Protection Act, 2023. [GRIEVANCE PROCESS — TO BE CONFIRMED BY LEGAL COUNSEL]",
        },
      ],
    },
    {
      id: "children",
      heading: "Children",
      blocks: [
        {
          kind: "paragraph",
          text: "Ledger App is for people aged 18 and over. We do not knowingly collect information from children. If you believe a child has created an account, write to [SUPPORT EMAIL] and we will remove it.",
        },
      ],
    },
    {
      id: "changes",
      heading: "Changes to this policy",
      blocks: [
        {
          kind: "paragraph",
          text: "We may update this policy as the product changes. The date at the top shows the latest version. If a change materially affects how we handle your information, we will tell you in the app or at sign-in before it takes effect.",
        },
      ],
    },
    {
      id: "contact",
      heading: "Contact and grievances",
      blocks: [
        { kind: "paragraph", text: "Privacy questions and requests: [SUPPORT EMAIL]." },
        {
          kind: "paragraph",
          text: "Grievance officer: [GRIEVANCE OFFICER NAME], [GRIEVANCE OFFICER EMAIL], [GRIEVANCE OFFICER PHONE]. Postal address: [REGISTERED ADDRESS].",
        },
        {
          kind: "paragraph",
          text: "We will acknowledge your message and explain what happens next. Response times: [RESPONSE WINDOW — TO BE CONFIRMED].",
        },
      ],
    },
  ],
};

const TERMS: LegalDocument = {
  kind: "terms",
  title: "Terms of Service",
  intro:
    "These terms are the agreement between you and the operator of Ledger App. They set out what the service does, what it does not do, and what each side is responsible for. Plain language is used on purpose; the sections that need a lawyer are marked.",
  updated: "2026-12-04",
  version: "Draft 0.1",
  sections: [
    {
      id: "agreement",
      heading: "These terms",
      blocks: [
        {
          kind: "paragraph",
          text: "Ledger App is operated by [LEGAL ENTITY NAME], registered at [REGISTERED ADDRESS] (we, us). By creating an account, signing in or using the app, you agree to these terms. If you do not agree, do not use the service.",
        },
        {
          kind: "paragraph",
          text: "If you accept these terms for a business, you confirm that you are authorised to act for that business and to bind it to this agreement.",
        },
        {
          kind: "callout",
          tone: "note",
          text: "Our legal entity details are not confirmed yet. They appear in [square brackets] and must be completed before these terms are published to customers.",
        },
      ],
    },
    {
      id: "eligibility",
      heading: "Who may use Ledger App",
      blocks: [
        {
          kind: "paragraph",
          text: "You must be at least 18 years old and able to enter into a contract under Indian law. Ledger App is provided for business bookkeeping, not for personal or household use.",
        },
        {
          kind: "paragraph",
          text: "Each person signs in with their own credentials. Do not share a password, one-time code or recovery code, and do not let someone else use your session.",
        },
      ],
    },
    {
      id: "account-security",
      heading: "Your account and security",
      blocks: [
        {
          kind: "paragraph",
          text: "You are responsible for keeping your phone, device, password, one-time codes and recovery codes safe, and for what happens under your credentials. Tell us at [SECURITY EMAIL] straight away if you think someone else has access.",
        },
        {
          kind: "paragraph",
          text: "Sign-in can use a mobile one-time code, Truecaller on Android, or an email and password for staff accounts. Sessions can be reviewed and revoked from Settings. Changing a password signs out every other device.",
        },
        {
          kind: "paragraph",
          text: "A workspace owner decides who is a member and what role they hold. An owner can remove access; records those people created stay in the business's books.",
        },
        {
          kind: "paragraph",
          text: "We may suspend or restrict an account where we reasonably believe it is being used unlawfully, to attack the service, or in breach of these terms. Where we can, we will tell you why and how to resolve it.",
        },
      ],
    },
    {
      id: "what-the-service-is",
      heading: "What Ledger App is, and what it is not",
      blocks: [
        {
          kind: "paragraph",
          text: "Ledger App is a bookkeeping and business-record tool. It helps you record transactions, keep a double-entry ledger, see what customers owe and what you owe suppliers, attach evidence and produce summaries.",
        },
        {
          kind: "callout",
          title: "Not a financial or regulated service",
          tone: "warning",
          text: "Ledger App is not a bank, wallet, payment processor, payment gateway, lender, auditor, accountant or tax adviser. It does not hold or move your money, and it does not file GST returns or income-tax returns. It is not a source of guaranteed payment confirmation.",
        },
        {
          kind: "paragraph",
          text: "Recording a payment does not mean the money moved. The app shows what your books say; only a bank or UPI statement, or the money in your account, can confirm settlement. Where a statutory book, invoice format or tax rule applies to your business, you remain responsible for meeting it, with your own adviser.",
        },
      ],
    },
    {
      id: "your-records",
      heading: "Your records and their accuracy",
      blocks: [
        {
          kind: "paragraph",
          text: "You own the business records you enter. You are responsible for their accuracy, completeness, legality and timeliness, and for keeping your own copies where the law requires it.",
        },
        {
          kind: "paragraph",
          text: "You must have the right to upload every file and to record every person's details, including customers and suppliers. Do not upload content that is unlawful, malicious or infringes someone else's rights.",
        },
        {
          kind: "paragraph",
          text: "We do not audit your books or check that an entry matches reality. Totals, profit, outstanding balances and reports are calculated from what you or your team entered.",
        },
        {
          kind: "paragraph",
          text: "You can export your records as CSV from Settings. Keep an export before closing an account or deleting records.",
        },
      ],
    },
    {
      id: "recorded-versus-verified",
      heading: "Recorded, verified and reconciled are different",
      blocks: [
        {
          kind: "paragraph",
          text: "An entry you type is a recorded claim. It is not proof that money moved, even when a reference number is filled in.",
        },
        {
          kind: "list",
          items: [
            "Recorded or unverified: the entry exists in your books and nothing independent supports it.",
            "Evidence attached: a receipt, screenshot, message or statement has been uploaded. It supports the claim but is not a reconciliation.",
            "Reconciled or verified: the entry agrees with a bank or UPI record that was imported by the operator. Only this state is treated as authoritative evidence in the app.",
          ],
        },
        {
          kind: "paragraph",
          text: "Verification can change. A reversal keeps both the original and the reversing entry, and no posted entry is silently deleted. Review verification states before relying on a total.",
        },
      ],
    },
    {
      id: "assistant",
      heading: "Assistant answers and automated suggestions",
      blocks: [
        {
          kind: "paragraph",
                      text: "Ledger AI answers questions by reading your own ledger. The figures come from fixed calculations; a language model may only put those figures into words, and a reply that contains a figure we did not calculate is replaced by the plain answer. Voice recognition and speech are provided by your browser, not by Ledger App. Answers can be incomplete or out of date if the underlying records are.",
        },
        {
          kind: "paragraph",
          text: "The assistant is read-only. It does not post, edit, reverse or verify entries, and it does not give legal, tax, investment or accounting advice. You must review any figure or suggestion before you act on it or record it.",
        },
        {
          kind: "paragraph",
          text: "If automated suggestions, statement reading or an AI provider are added later, they will be labelled as suggestions, will require your approval before changing a financial record, and these terms will be updated first.",
        },
      ],
    },
    {
      id: "third-party-services",
      heading: "Third-party services",
      blocks: [
        {
          kind: "paragraph",
          text: "Some features rely on other companies. Truecaller sign-in depends on the Truecaller app and service. One-time codes depend on an SMS provider and your mobile network. Hosting, database and file storage depend on our infrastructure provider.",
        },
        {
          kind: "paragraph",
          text: "Those services have their own terms and availability, and we do not control them. A third-party outage can make a sign-in method unavailable; where possible, another method remains. We are not responsible for a third party's acts or omissions, to the extent the law allows.",
        },
      ],
    },
    {
      id: "availability",
      heading: "Availability and changes",
      blocks: [
        {
          kind: "paragraph",
          text: "Ledger App is provided on an as-is and as-available basis. We work to keep it running, but we do not promise uninterrupted or error-free service, and no uptime commitment applies unless a separate written agreement says so.",
        },
        {
          kind: "paragraph",
          text: "We may maintain, change, add or remove features. Where a change materially affects how you use your records, we will give reasonable notice in the app or by message. A preview or evaluation environment may be updated or reset; it is not a permanent archive, so keep exports.",
        },
        {
          kind: "paragraph",
          text: "You are responsible for your own device, browser, internet connection and mobile number being available and current.",
        },
      ],
    },
    {
      id: "acceptable-use",
      heading: "Acceptable use",
      blocks: [
        { kind: "paragraph", text: "You must not use Ledger App to:" },
        {
          kind: "list",
          items: [
            "Record or conceal unlawful activity, fraud, money laundering or tax evasion.",
            "Upload malware, or content you do not have the right to store.",
            "Access another business's records, probe the service, bypass rate limits or authentication, or scrape data you are not entitled to.",
            "Impersonate another person or business, or record someone's phone number without a lawful reason.",
            "Resell or provide the service to third parties without our written permission.",
            "Interfere with the service or with other users' use of it.",
          ],
        },
        {
          kind: "paragraph",
          text: "We may remove content or suspend access where we reasonably believe this section has been broken, and we may report serious conduct to the authorities where the law requires it.",
        },
      ],
    },
    {
      id: "fees",
      heading: "Fees",
      blocks: [
        {
          kind: "paragraph",
          text: "No fee is charged for the current preview. Pricing for commercial use is not set: [FEES, TAXES AND BILLING TERMS — TO BE CONFIRMED BEFORE COMMERCIAL LAUNCH]. If we introduce a fee, we will publish it and give notice before it applies to you.",
        },
      ],
    },
    {
      id: "intellectual-property",
      heading: "Intellectual property",
      blocks: [
        {
          kind: "paragraph",
          text: "We own the Ledger App software, design, brand and documentation. You get a limited, non-exclusive, non-transferable right to use the service for your business while these terms apply.",
        },
        {
          kind: "paragraph",
          text: "You keep ownership of your business records and the files you upload. You allow us to store, copy, transmit and display them only as needed to run the service, to support you and to meet legal obligations.",
        },
      ],
    },
    {
      id: "closure",
      heading: "Export, closure and deletion",
      blocks: [
        {
          kind: "paragraph",
          text: "You can export your financial records at any time from Settings, under Your data. Export a copy before requesting closure; deletion is permanent.",
        },
        {
          kind: "paragraph",
          text: "You can ask us to close your sign-in account, delete a business's financial records, or both, from Settings or by writing to [SUPPORT EMAIL]. We will verify that the request comes from the owner or an authorised person before acting.",
        },
        {
          kind: "paragraph",
          text: "Closing a sign-in account removes access and the personal details attached to it, but leaves the business's financial records in place for the remaining members. Deleting financial records removes entries, evidence and history for the business and affects every member of that workspace.",
        },
        {
          kind: "paragraph",
          text: "Indian tax and accounting law can require certain business records to be kept for a minimum period. Where that applies, we may retain the records we must keep, for as long as we must, and explain what has been kept. Otherwise we delete records within [RETENTION PERIOD FOR DELETION REQUESTS — TO BE CONFIRMED]. [STATUTORY RETENTION REQUIREMENTS — TO BE CONFIRMED BY LEGAL COUNSEL]",
        },
      ],
    },
    {
      id: "liability",
      heading: "Disclaimers and limitation of liability",
      blocks: [
        {
          kind: "callout",
          tone: "warning",
          text: "This section must be reviewed by an Indian lawyer before launch. It is a starting point, not final wording.",
        },
        {
          kind: "paragraph",
          text: "To the extent the law allows, the service is provided without warranties of accuracy, fitness for a particular purpose, merchantability or uninterrupted availability. We do not warrant that the books will satisfy a statutory audit or a tax assessment.",
        },
        {
          kind: "paragraph",
          text: "To the extent the law allows, we are not liable for indirect or consequential loss, loss of profit, loss of business, tax penalties, or a decision you took from an entry, report or assistant answer. Our total liability for a claim is limited to [LIABILITY CAP — TO BE CONFIRMED].",
        },
        {
          kind: "paragraph",
          text: "Nothing in these terms excludes liability that cannot be excluded by law, including liability for fraud or for death or personal injury caused by negligence.",
        },
        {
          kind: "paragraph",
          text: "You are responsible for your own statutory compliance, tax filings and financial decisions, and for keeping independent advisers where you need them.",
        },
      ],
    },
    {
      id: "indemnity",
      heading: "Indemnity",
      blocks: [
        {
          kind: "paragraph",
          text: "To the extent the law allows, you agree to cover us against third-party claims, losses or costs that arise from your unlawful use of the service, content you upload without the right to do so, or your breach of these terms. [INDEMNITY WORDING — TO BE REVIEWED BY LEGAL COUNSEL]",
        },
      ],
    },
    {
      id: "governing-law",
      heading: "Governing law and jurisdiction",
      blocks: [
        {
          kind: "paragraph",
          text: "These terms are governed by the laws of India. [GOVERNING LAW AND CONTRACT STATUTES — TO BE CONFIRMED BY LEGAL COUNSEL]",
        },
        {
          kind: "paragraph",
          text: "Before going to court, both sides will try in good faith to resolve a dispute through the grievance process below. Courts at [JURISDICTION — CITY AND STATE TO BE CONFIRMED] have jurisdiction, subject to any right the law gives you. [JURISDICTION CLAUSE — TO BE REVIEWED BY LEGAL COUNSEL]",
        },
      ],
    },
    {
      id: "changes",
      heading: "Changes to these terms",
      blocks: [
        {
          kind: "paragraph",
          text: "We may update these terms as the service changes. The date at the top shows the latest version. If a change materially affects your rights or obligations, we will give notice in the app or at sign-in before it takes effect. Continuing to use the service after that date means you accept the updated terms.",
        },
      ],
    },
    {
      id: "contact",
      heading: "Contact and grievances",
      blocks: [
        { kind: "paragraph", text: "Questions about these terms: [SUPPORT EMAIL]." },
        {
          kind: "paragraph",
          text: "Grievance officer: [GRIEVANCE OFFICER NAME], [GRIEVANCE OFFICER EMAIL], [GRIEVANCE OFFICER PHONE]. Postal address: [REGISTERED ADDRESS]. Response times: [RESPONSE WINDOW — TO BE CONFIRMED].",
        },
      ],
    },
  ],
};

const DOCUMENTS: Record<LegalKind, LegalDocument> = {
  privacy: PRIVACY,
  terms: TERMS,
};

/**
 * Translations go here, keyed by locale. A locale without an entry reads the
 * English document and the page says so; it never shows machine-written legal
 * text as if a person had approved it.
 */
const TRANSLATIONS: Partial<Record<Locale, Partial<Record<LegalKind, LegalDocument>>>> = {};

export function legalDocument(
  kind: LegalKind,
  locale: Locale,
): { document: LegalDocument; translated: boolean } {
  const translated = TRANSLATIONS[locale]?.[kind];
  return translated
    ? { document: translated, translated: true }
    : { document: DOCUMENTS[kind], translated: locale === "en" };
}

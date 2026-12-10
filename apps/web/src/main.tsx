import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { loadLanguage, resources, saveLanguage } from "./i18n/index.js";
import "./styles.css";

type Health = { status: string; db: string; time_ist: string };
type Contact = { id: number; name: string; phone?: string; city?: string; city_status: string };
type Summary = { collected_today_paise: string; total_to_collect_paise: string };
type Screen = "home" | "contact" | "sale" | "collection" | "balances" | "language";

function StagingBanner() { return import.meta.env.VITE_APP_ENV === "staging" ? <div className="staging-banner">Test version. Do not enter real money you cannot afford to lose.</div> : null; }

function formatPaiseForUi(paise: string): string {
  const value = BigInt(paise);
  const rupees = (value / 100n).toString();
  const grouped = rupees.length <= 3 ? rupees : `${rupees.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${rupees.slice(-3)}`;
  return `₹${grouped}.${(value % 100n).toString().padStart(2, "0")}`;
}

async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const headers = new Headers(options?.headers);
  const accessCode = import.meta.env.VITE_APP_ACCESS_CODE as string | undefined;
  if (accessCode) headers.set("x-app-access-code", accessCode);
  const response = await fetch(url, { ...options, headers });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "The server rejected this request");
  return body as T;
}

function App() {
  const [language, setLanguage] = useState(loadLanguage());
  const [screen, setScreen] = useState<Screen>(language ? "home" : "language");
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [summary, setSummary] = useState<Summary>({ collected_today_paise: "0", total_to_collect_paise: "0" });
  const [notice, setNotice] = useState("");
  const [error, setError] = useState(false);
  const labels = useMemo(() => resources.find((item) => item.code === language)?.labels ?? resources[0].labels, [language]);

  const loadBusinessData = async () => Promise.all([api<Health>("/api/health"), api<Contact[]>("/api/contacts"), api<Summary>("/api/summary")])
      .then(async (response) => {
        setHealth(response[0]); setContacts(response[1]); setSummary(response[2]);
      })
      .catch(() => setError(true));

  useEffect(() => {
    if (!language) return;
    api("/api/auth/me").then(() => { setAuthenticated(true); return loadBusinessData(); }).catch(() => setAuthenticated(false));
  }, [language]);

  const chooseLanguage = (code: string) => { saveLanguage(code); setLanguage(code); setScreen("home"); };
  const send = async (url: string, body: unknown, key: string) => { try { await api(url, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify(body) }); setNotice(labels.saved); setContacts(await api<Contact[]>("/api/contacts")); setSummary(await api<Summary>("/api/summary")); setScreen("home"); } catch (e) { setNotice(e instanceof Error ? e.message : "Request failed"); } };

  if (!language || screen === "language") return <><StagingBanner /><LanguagePicker onChoose={chooseLanguage} current={language} /></>;
  if (authenticated === null) return <><StagingBanner /><main><p className="eyebrow">LEDGER · INDIA</p><h1>Checking your session…</h1></main></>;
  if (!authenticated) return <><StagingBanner /><Login onSuccess={() => { setAuthenticated(true); void loadBusinessData(); }} /></>;
  return <main>
    <StagingBanner />
    <header className="topbar"><span className="eyebrow">LEDGER · INDIA</span><button className="link-button" onClick={() => setScreen("language")}>{resources.find((item) => item.code === language)?.name}</button></header>
    {screen === "home" && <Home labels={labels} health={health} error={error} notice={notice} summary={summary} onNavigate={setScreen} onLogout={async () => { await api("/api/auth/logout", { method: "POST" }); setAuthenticated(false); }} />}
    {screen === "contact" && <ContactForm onCancel={() => setScreen("home")} onSaved={async () => { setContacts(await api<Contact[]>("/api/contacts")); setNotice(labels.saved); setScreen("home"); }} />}
    {screen === "sale" && <SaleForm contacts={contacts} onCancel={() => setScreen("home")} onSubmit={(body) => send("/api/sales", body, crypto.randomUUID())} />}
    {screen === "collection" && <CollectionForm contacts={contacts} onCancel={() => setScreen("home")} onSubmit={(body) => send("/api/collections", body, crypto.randomUUID())} />}
    {screen === "balances" && <Balances contacts={contacts} onCancel={() => setScreen("home")} />}
  </main>;
}

function LanguagePicker({ onChoose, current }: { onChoose: (code: string) => void; current: string | null }) { return <main><p className="eyebrow">LEDGER · INDIA</p><h1>Choose your language</h1><p className="intro">You can change this anytime.</p><div className="language-grid">{resources.filter((item) => item.released).map((item) => <button className="big-button" key={item.code} onClick={() => onChoose(item.code)}>{item.name}{current === item.code ? " ✓" : ""}</button>)}</div></main>; }
function Login({ onSuccess }: { onSuccess: () => void }) { const [phone, setPhone] = useState(""); const [code, setCode] = useState(""); const [requested, setRequested] = useState(false); const [error, setError] = useState(""); const request = async (event: React.FormEvent) => { event.preventDefault(); try { await api("/api/auth/request-otp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone }) }); setRequested(true); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "Could not send code"); } }; const verify = async (event: React.FormEvent) => { event.preventDefault(); try { await api("/api/auth/verify-otp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone, code }) }); onSuccess(); } catch (e) { setError(e instanceof Error ? e.message : "Could not verify code"); } }; return <main><p className="eyebrow">LEDGER · INDIA</p><h1>Sign in with your phone.</h1><p className="intro">Use an Indian mobile number. We will send a one-time code.</p><form onSubmit={requested ? verify : request}><label>Indian mobile number<input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="+91 9876543210" required /></label>{requested && <label>One-time code<input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" maxLength={6} required /></label>}<button className="primary" type="submit">{requested ? "Verify and continue" : "Send code"}</button></form>{error && <p className="error-message">{error}</p>}{requested && <button className="link-button" onClick={() => setRequested(false)}>Use a different number</button>}</main>; }
function Home({ labels, health, error, notice, summary, onNavigate, onLogout }: { labels: Record<string, string>; health: Health | null; error: boolean; notice: string; summary: Summary; onNavigate: (screen: Screen) => void; onLogout: () => Promise<void> }) { return <><p className="eyebrow">LEDGER · INDIA</p><h1>Your business, in your hands.</h1><p className="intro">{labels.home}. Start with a contact, sale, or money received.</p><section className="summary"><div><small>Collected today</small><strong>{formatPaiseForUi(summary.collected_today_paise)}</strong></div><div><small>Total to collect</small><strong>{formatPaiseForUi(summary.total_to_collect_paise)}</strong></div></section><div className="actions"><button className="primary" onClick={() => onNavigate("sale")}>{labels.recordSale}</button><button onClick={() => onNavigate("collection")}>{labels.receiveMoney}</button><button onClick={() => onNavigate("balances")}>{labels.balances}</button><button onClick={() => onNavigate("contact")}>{labels.addContact}</button></div><section className="status-card" aria-live="polite"><span className={`dot ${health ? "ok" : error ? "error" : "pending"}`} /><div><strong>{health ? "Service connected" : error ? "Service unavailable" : "Checking service…"}</strong><small>{health ? `Database: ${health.db} · ${health.time_ist}` : "Saved status is confirmed by the server."}</small></div></section>{notice && <p className="notice">{notice}</p>}<button className="link-button" onClick={() => void onLogout()}>Log out</button></> }
function ContactForm({ onCancel, onSaved }: { onCancel: () => void; onSaved: () => Promise<void> }) { const [name, setName] = useState(""); const [phone, setPhone] = useState(""); const [city, setCity] = useState(""); const [cityStatus, setCityStatus] = useState("unknown"); const [error, setError] = useState(""); return <Form title="Add contact" onCancel={onCancel} error={error} onSubmit={async (event) => { event.preventDefault(); try { await api("/api/contacts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, phone: phone || undefined, city: city || undefined, city_status: cityStatus }) }); await onSaved(); } catch (e) { setError(e instanceof Error ? e.message : "Request failed"); } }}><label>Name<input value={name} onChange={(e) => setName(e.target.value)} required /></label><label>Phone (optional)<input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" /></label><label>City status<select value={cityStatus} onChange={(e) => setCityStatus(e.target.value)}><option value="unknown">Unknown</option><option value="known">Known</option></select></label>{cityStatus === "known" && <label>City<input value={city} onChange={(e) => setCity(e.target.value)} required /></label>}<button className="primary" type="submit">Save contact</button></Form>; }
function SaleForm({ contacts, onCancel, onSubmit }: { contacts: Contact[]; onCancel: () => void; onSubmit: (body: unknown) => void }) { const [saleType, setSaleType] = useState("cash"); const [contact, setContact] = useState(""); const [amount, setAmount] = useState(""); return <Form title="Record sale" onCancel={onCancel}><label>Sale type<select value={saleType} onChange={(e) => setSaleType(e.target.value)}><option value="cash">Cash</option><option value="credit">Credit</option></select></label>{saleType === "credit" && <label>Customer<select value={contact} onChange={(e) => setContact(e.target.value)}><option value="">Choose customer</option>{contacts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}<label>Amount in rupees<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="1000.00" required /></label><button className="primary" onClick={() => onSubmit({ sale_type: saleType, contact_id: contact ? Number(contact) : undefined, amount_rupees: amount })}>Save sale</button></Form>; }
function CollectionForm({ contacts, onCancel, onSubmit }: { contacts: Contact[]; onCancel: () => void; onSubmit: (body: unknown) => void }) { const [contact, setContact] = useState(""); const [amount, setAmount] = useState(""); return <Form title="Money received" onCancel={onCancel}><label>Customer<select value={contact} onChange={(e) => setContact(e.target.value)}><option value="">Choose customer</option>{contacts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Amount in rupees<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="500.00" required /></label><button className="primary" onClick={() => onSubmit({ contact_id: Number(contact), amount_rupees: amount })}>Save money received</button></Form>; }
function Balances({ contacts, onCancel }: { contacts: Contact[]; onCancel: () => void }) { const [selected, setSelected] = useState<Contact | null>(null); const [balance, setBalance] = useState<{ outstanding_paise: string; unallocated_credit_paise: string } | null>(null); const load = async (contact: Contact) => { setSelected(contact); setBalance(await api(`/api/contacts/${contact.id}/balance`)); }; return <section><button className="link-button" onClick={onCancel}>← Back</button><h2>Balances</h2>{contacts.length === 0 && <p>No contacts yet.</p>}<div className="balance-list">{contacts.map((contact) => <button key={contact.id} onClick={() => load(contact)}>{contact.name}<span>{selected?.id === contact.id && balance ? formatPaiseForUi(balance.outstanding_paise) : "View balance"}</span></button>)}</div></section>; }
function Form({ title, onCancel, onSubmit, error, children }: { title: string; onCancel: () => void; onSubmit?: (event: React.FormEvent) => void; error?: string; children: React.ReactNode }) { return <section><button className="link-button" onClick={onCancel}>← Back</button><h2>{title}</h2><form onSubmit={onSubmit}>{children}</form>{error && <p className="error-message">{error}</p>}</section>; }

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);

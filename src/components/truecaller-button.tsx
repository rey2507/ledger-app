"use client";

import { useEffect, useRef, useState } from "react";
import { getTranslator, type DictKey } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/config";

type Phase = "idle" | "starting" | "waiting" | "choosing" | "notice";

/** One masked number the person can pick; the value stays on the server. */
interface Choice {
  index: number;
  mask: string;
}

/**
 * Truecaller one-tap, mobile web.
 *
 * The partner key is decided by the server and passed in. On Android the
 * button is the primary path when the integration is available; on other
 * mobile devices a short note points at Android, and on desktop nothing is
 * rendered — the number + OTP form is the whole experience, no dead button.
 *
 * The flow is the documented one: open the deep link, then poll our own
 * backend for the result. The backend, not this component, decides whether a
 * session is issued.
 *
 * Why this does not use `document.hasFocus()` any more: that heuristic runs
 * once, 600 ms after the hand-off, and on Android Chrome it is still true while
 * the intent chooser or a cold-starting Truecaller is taking over. Treating that
 * as "app not installed" made the page stop before the sheet appeared and never
 * poll — so a successful approval was thrown away and the user was told the
 * number could not be confirmed. Truecaller's own documentation recommends the
 * `flow_invoked` handshake instead ("This approach minimises reliance on
 * document.hasFocus"), so the handshake is now the signal: polling always
 * starts, and the sheet's arrival is reported by the server.
 */
type Device = "android" | "mobile" | "desktop";

/** Truecaller's mobile-web SDK is Android-only; every other device gets OTP. */
function detectDevice(): Device {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "android";
  // iPadOS 13+ reports a desktop Macintosh UA; the touch points give it away.
  const tablet = /Macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
  if (tablet || /iPhone|iPad|iPod|Mobile|Opera Mini|IEMobile|BlackBerry/i.test(ua)) {
    return "mobile";
  }
  return "desktop";
}

/** Truecaller recommends five cycles at three seconds; ten leaves room to read. */
const POLL_INTERVAL_MS = 3000;
const MAX_POLLS = 10;
/** How long to wait for the handshake before suggesting the app is missing. */
const HANDSHAKE_GRACE_MS = 8000;

interface StatusBody {
  status?: string;
  redirect?: string;
  flowInvoked?: boolean;
  failure?: string | null;
  ref?: string;
  choices?: Choice[];
}

/**
 * One sentence per outcome the server can distinguish. The raw stage code
 * (`profile.http_401`, `callback.endpoint_untrusted`, …) stays on the server and
 * in the logs; the browser only needs to know what the user can do next.
 */
function failureKey(failure: string | null | undefined): DictKey {
  switch (failure) {
    case "cancelled":
      return "auth.truecallerRejected";
    case "expired":
      return "auth.truecallerExpired";
    case "configuration":
      return "auth.truecallerMisconfigured";
    default:
      return "auth.truecallerFailed";
  }
}

export function TruecallerButton({
  locale,
  next,
  available,
}: {
  locale: Locale;
  next: string;
  available: boolean;
}) {
  const t = getTranslator(locale);
  const [device, setDevice] = useState<Device | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [notice, setNotice] = useState("");
  const [hint, setHint] = useState("");
  const [reference, setReference] = useState("");
  const [choices, setChoices] = useState<Choice[]>([]);
  const [pendingNonce, setPendingNonce] = useState("");
  const [choiceIndex, setChoiceIndex] = useState(-1);
  const [confirmPhone, setConfirmPhone] = useState("");
  const [choiceError, setChoiceError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const abandoned = useRef(false);

  useEffect(() => {
    setDevice(detectDevice());
    return () => {
      abandoned.current = true;
    };
  }, []);

  function focusPhone() {
    const field = document.getElementById("phone");
    field?.scrollIntoView({ block: "center", behavior: "smooth" });
    field?.focus();
  }

  function fallBack(message: string, ref?: string) {
    if (abandoned.current) return;
    setNotice(message);
    setHint("");
    if (ref) setReference(ref);
    setPhase("notice");
  }

  async function poll(nonce: string) {
    const startedAt = Date.now();
    let handshake = false;
    let hinted = false;

    for (let attempt = 0; attempt < MAX_POLLS; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      if (abandoned.current) return;

      let body: StatusBody | null = null;
      try {
        const response = await fetch(
          `/login/truecaller/status?nonce=${encodeURIComponent(nonce)}`,
          { cache: "no-store", credentials: "same-origin" },
        );
        body = (await response.json().catch(() => null)) as StatusBody | null;
        if (!response.ok || !body) {
          // 403 means this browser is no longer the one that started the flow
          // (cookie cleared, private window, another device). Polling again
          // cannot fix that.
          if (response.status === 403) {
            fallBack(t("auth.truecallerFailed"));
            return;
          }
          continue;
        }
      } catch {
        // A dropped request is not a failed verification; keep polling.
        continue;
      }

      if (body.ref) setReference(body.ref);
      if (body.flowInvoked) handshake = true;

      if (body.status === "choosing") {
        // Truecaller verified more than one number. The server will not pick for
        // the person, so ask; polling stops until there is an answer.
        setChoices(body.choices ?? []);
        setPendingNonce(nonce);
        setChoiceIndex(-1);
        setConfirmPhone("");
        setChoiceError("");
        setHint("");
        setPhase("choosing");
        return;
      }

      if (body.status === "verified" && body.redirect) {
        window.location.assign(body.redirect);
        return;
      }
      if (body.status !== "pending" && body.status !== "exchanging") {
        fallBack(t(failureKey(body.failure)), body.ref);
        return;
      }

      // No handshake after the grace period: the app probably is not installed.
      // Say so, but keep polling — a slow device can still deliver the sheet and
      // a real approval must never be discarded because of a stopwatch.
      if (!handshake && !hinted && Date.now() - startedAt >= HANDSHAKE_GRACE_MS) {
        hinted = true;
        setHint(t("auth.truecallerStillWaiting"));
      }
    }
    fallBack(t("auth.truecallerTimeout"));
  }

  async function begin() {
    if (phase === "starting" || phase === "waiting") return;
    abandoned.current = false;
    setNotice("");
    setHint("");
    setReference("");
    setChoices([]);
    setChoiceIndex(-1);
    setConfirmPhone("");
    setChoiceError("");
    setPhase("starting");

    let nonce = "";
    let deepLink = "";
    try {
      const response = await fetch("/login/truecaller/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ next, lang: locale }),
        credentials: "same-origin",
      });
      if (!response.ok) throw new Error(String(response.status));
      const data = (await response.json()) as {
        nonce?: string;
        deepLink?: string;
        ref?: string;
      };
      nonce = data.nonce ?? "";
      deepLink = data.deepLink ?? "";
      if (data.ref) setReference(data.ref);
    } catch {
      fallBack(t("auth.truecallerFailed"));
      return;
    }
    if (!nonce || !deepLink) {
      fallBack(t("auth.truecallerFailed"));
      return;
    }

    // The documented invocation: navigating to the custom scheme opens the
    // Truecaller sheet if the app is installed. Whether it opened is decided by
    // Truecaller's handshake, not guessed from focus.
    window.location.href = deepLink;
    setPhase("waiting");
    void poll(nonce);
  }

  async function submitChoice() {
    if (submitting || choiceIndex < 0 || !pendingNonce) return;
    setSubmitting(true);
    setChoiceError("");
    try {
      const response = await fetch("/login/truecaller/choose", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nonce: pendingNonce, index: choiceIndex, phone: confirmPhone }),
        credentials: "same-origin",
      });
      const data = (await response.json().catch(() => null)) as { error?: string; ref?: string } | null;
      if (response.ok) {
        // The choice is recorded; the normal poll now claims it and issues the
        // session, exactly as for a single-number verification.
        setPhase("waiting");
        void poll(pendingNonce);
        return;
      }
      if (data?.error === "mismatch") {
        setChoiceError(t("auth.truecallerChooseMismatch"));
        return;
      }
      if (data?.error === "throttled") {
        fallBack(t("auth.truecallerFailed"), data.ref);
        return;
      }
      fallBack(t("auth.truecallerExpired"), data?.ref);
    } catch {
      setChoiceError(t("auth.truecallerChooseMismatch"));
    } finally {
      setSubmitting(false);
    }
  }

  function cancel() {
    abandoned.current = true;
    setPhase("idle");
    setNotice("");
    setHint("");
    setReference("");
    setChoices([]);
    setChoiceIndex(-1);
    setConfirmPhone("");
    setChoiceError("");
    focusPhone();
  }

  // Nothing before detection (SSR included) and nothing on desktop: no
  // nonfunctional button, and no layout shift once the device is known.
  if (!device || device === "desktop") return null;

  if (device === "mobile") {
    return (
      <p className="mt-4 rounded-field border border-line bg-paper px-3 py-2 text-[12px] leading-relaxed text-ink-soft">
        {t("auth.truecallerAndroidOnly")}
      </p>
    );
  }

  if (!available) {
    return (
      <p className="mt-4 rounded-field border border-line bg-paper px-3 py-2 text-[12px] leading-relaxed text-ink-soft">
        {t("auth.truecallerOff")}
      </p>
    );
  }

  const busy = phase === "starting" || phase === "waiting" || phase === "choosing";

  return (
    <div className="mt-5">
      {phase !== "choosing" && (
        <>
          <button
            type="button"
            onClick={begin}
            disabled={busy}
            aria-busy={phase === "waiting"}
            className="btn-primary h-12 w-full justify-center gap-2 text-[15px]"
          >
            {busy && (
              <span
                aria-hidden
                className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent"
              />
            )}
            {phase === "waiting"
              ? t("auth.truecallerWaiting")
              : phase === "notice"
                ? t("auth.truecallerRetry")
                : t("auth.truecaller")}
          </button>
          <p className="mt-2 text-center text-[11px] leading-relaxed text-ink-faint">
            {t("auth.truecallerHint")}
          </p>
        </>
      )}

      {phase === "choosing" && (
        <div className="rounded-field border border-line bg-paper px-3 py-3">
          <p className="text-[12px] leading-relaxed text-ink-soft">
            {t("auth.truecallerChooseTitle")}
          </p>
          <fieldset className="mt-2" disabled={submitting}>
            <legend className="sr-only">{t("auth.truecallerChooseTitle")}</legend>
            {choices.map((choice) => (
              <label
                key={choice.index}
                className="flex items-center gap-2 py-1 text-[13px] leading-relaxed text-ink"
              >
                <input
                  type="radio"
                  name="truecaller-choice"
                  value={choice.index}
                  checked={choiceIndex === choice.index}
                  onChange={() => setChoiceIndex(choice.index)}
                />
                <span className="font-mono">{choice.mask}</span>
              </label>
            ))}
          </fieldset>
          <label
            htmlFor="truecaller-confirm"
            className="mt-2 block text-[12px] leading-relaxed text-ink-soft"
          >
            {t("auth.truecallerChooseConfirm")}
          </label>
          <input
            id="truecaller-confirm"
            type="tel"
            inputMode="numeric"
            autoComplete="tel-national"
            enterKeyHint="done"
            value={confirmPhone}
            onChange={(event) => setConfirmPhone(event.target.value)}
            disabled={submitting}
            placeholder="98765 43210"
            className="field mt-1 h-11 w-full"
          />
          {choiceError && (
            <p role="alert" className="mt-2 text-[12px] leading-relaxed text-ink-soft">
              {choiceError}
            </p>
          )}
          <button
            type="button"
            onClick={submitChoice}
            disabled={submitting || choiceIndex < 0 || !confirmPhone.trim()}
            className="btn-primary mt-3 h-11 w-full justify-center text-[14px]"
          >
            {t("auth.truecallerChooseSubmit")}
          </button>
          <button
            type="button"
            onClick={focusPhone}
            className="mt-2 w-full text-center text-[12px] text-ink-soft underline-offset-4 hover:underline"
          >
            {t("auth.truecallerUseOtp")}
          </button>
        </div>
      )}

      {phase === "waiting" && hint && (
        <p
          role="status"
          className="mt-3 rounded-field border border-line bg-paper px-3 py-2 text-[12px] leading-relaxed text-ink-soft"
        >
          {hint}
        </p>
      )}

      {phase === "notice" && (
        <div
          role="status"
          className="mt-3 rounded-field border border-line bg-paper px-3 py-2 text-[12px] leading-relaxed text-ink-soft"
        >
          <p>{notice}</p>
          <button
            type="button"
            onClick={focusPhone}
            className="mt-1 font-medium text-brand underline-offset-4 hover:underline"
          >
            {t("auth.truecallerUseOtp")}
          </button>
          {reference && (
            <p className="mt-1 font-mono text-[10px] leading-relaxed text-ink-faint">
              {t("auth.truecallerRef", { ref: reference })}
            </p>
          )}
        </div>
      )}

      {phase === "waiting" && (
        <button
          type="button"
          onClick={cancel}
          className="mt-2 w-full text-center text-[12px] text-ink-soft underline-offset-4 hover:underline"
        >
          {t("auth.truecallerCancel")}
        </button>
      )}

      <p className="mt-3 flex items-center gap-2 text-[11px] uppercase tracking-wide text-ink-faint">
        <span className="h-px flex-1 bg-line" />
        {t("auth.or")}
        <span className="h-px flex-1 bg-line" />
      </p>
    </div>
  );
}

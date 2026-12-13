"use client";

import jsQR from "jsqr";
import { useActionState, useCallback, useEffect, useRef, useState } from "react";
import {
  ingestUpiAction,
  savePayeeAction,
  type UpiIngestState,
} from "@/lib/actions/acquisition";
import { Icon } from "@/components/icons";
import { ReasonList } from "@/components/sources/reasons";
import { formatMoney } from "@/lib/money";
import { getTranslator, type DictKey, type Locale } from "@/lib/i18n";

const INITIAL: UpiIngestState = { status: "idle" };

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
type BarcodeDetectorCtor = new (options: { formats: string[] }) => BarcodeDetectorLike;

function barcodeDetector(): BarcodeDetectorCtor | null {
  if (typeof window === "undefined") return null;
  const ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  return typeof ctor === "function" ? ctor : null;
}

/**
 * Scan, photograph or paste a UPI payment request.
 *
 * Three reading paths, one result: a live camera scan where the browser exposes
 * a barcode detector, a QR image decoded in this tab, and a pasted URI. The
 * decode happens on the device; only the URI is sent to the server, where the
 * same parser validates it again.
 *
 * Nothing here claims a payment. A successful read produces a payee to save and
 * a sentence Add can prepare — the entry still needs a person to confirm it.
 */
export function UpiAcquire({
  locale,
  parties,
}: {
  locale: Locale;
  parties: { id: string; name: string; kind: "customer" | "supplier" }[];
}) {
  const t = getTranslator(locale);
  const [state, action, pending] = useActionState(ingestUpiAction, INITIAL);
  const [uri, setUri] = useState("");
  const [kind, setKind] = useState<"upi_qr" | "upi_link">("upi_qr");
  const [scanning, setScanning] = useState(false);
  const [decoding, setDecoding] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopScan = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setScanning(false);
  }, []);

  useEffect(() => () => stopScan(), [stopScan]);

  const startScan = async () => {
    setProblem(null);
    if (!barcodeDetector() || !navigator.mediaDevices?.getUserMedia) {
      setProblem(t("sources.upi.cameraUnsupported"));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
      streamRef.current = stream;
      setScanning(true);
    } catch {
      setProblem(t("sources.upi.cameraDenied"));
    }
  };

  useEffect(() => {
    if (!scanning) return;
    const video = videoRef.current;
    const stream = streamRef.current;
    const Detector = barcodeDetector();
    if (!video || !stream || !Detector) return;

    video.srcObject = stream;
    video.play().catch(() => {});
    const detector = new Detector({ formats: ["qr_code"] });
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    const tick = async () => {
      if (cancelled || !videoRef.current) return;
      try {
        const codes = await detector.detect(videoRef.current);
        const raw = codes.find((code) => code.rawValue)?.rawValue;
        if (raw) {
          setUri(raw);
          setKind("upi_qr");
          stopScan();
          return;
        }
      } catch {
        // A frame that cannot be read is normal; try the next one.
      }
      if (!cancelled) timer = setTimeout(tick, 350);
    };

    timer = setTimeout(tick, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [scanning, stopScan]);

  const decodeFile = async (file: File) => {
    setProblem(null);
    setDecoding(true);
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no 2d context");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const found = jsQR(image.data, image.width, image.height, {
        inversionAttempts: "attemptBoth",
      });
      if (!found?.data) {
        setProblem(t("sources.upi.imageFailed"));
        return;
      }
      setUri(found.data);
      setKind("upi_qr");
    } catch {
      setProblem(t("sources.upi.imageFailed"));
    } finally {
      setDecoding(false);
    }
  };

  const payload = state.status === "ok" ? state.payload : undefined;
  const duplicate = state.outcome?.duplicate.status;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {scanning ? (
          <button type="button" onClick={stopScan} className="btn-secondary h-9 text-[12px]">
            <Icon name="close" className="size-3.5" />
            {t("sources.upi.stop")}
          </button>
        ) : (
          <button type="button" onClick={startScan} className="btn-secondary h-9 text-[12px]">
            <Icon name="search" className="size-3.5" />
            {t("sources.upi.scan")}
          </button>
        )}

        <label className="btn-secondary h-9 cursor-pointer text-[12px]">
          <Icon name="upload" className="size-3.5" />
          {decoding ? t("sources.upi.decoding") : t("sources.upi.chooseImage")}
          <input
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void decodeFile(file);
              event.target.value = "";
            }}
          />
        </label>
      </div>

      {scanning && (
        <div className="overflow-hidden rounded-field border border-line bg-black">
          <video
            ref={videoRef}
            playsInline
            muted
            aria-label={t("sources.upi.scan")}
            className="mx-auto block max-h-[280px] w-full object-cover"
          />
        </div>
      )}

      {problem && <p className="text-[11.5px] text-accent-ink">{problem}</p>}

      <form action={action} className="space-y-2">
        <input type="hidden" name="kind" value={kind} />
        <label htmlFor="upi-uri" className="label">
          {t("sources.upi.paste")}
        </label>
        <textarea
          id="upi-uri"
          name="payload"
          rows={2}
          value={uri}
          onChange={(event) => {
            setUri(event.target.value);
            setKind("upi_link");
          }}
          placeholder="upi://pay?pa=shop@okhdfcbank&pn=Shop&am=450"
          className="field font-mono text-[12px]"
          autoComplete="off"
          spellCheck={false}
        />
        <p className="hint">{t("sources.upi.pasteHint")}</p>
        <button type="submit" disabled={pending || !uri.trim()} className="btn-primary h-9 text-[12px]">
          <Icon name="spark" className="size-3.5" />
          {pending ? t("sources.upi.reading") : t("sources.upi.read")}
        </button>
      </form>

      {state.status === "error" && (
        <p role="alert" className="rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] text-negative">
          {t(`sources.upi.error.${state.message ?? "notUpi"}` as DictKey)}
        </p>
      )}

      {payload && (
        <section className="rounded-field border border-line bg-paper/60 px-3.5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="eyebrow">{t("sources.upi.decoded")}</p>
            {duplicate && duplicate !== "new" && (
              <span className="rounded-full border border-line bg-surface px-2 py-[2px] text-[10px] text-ink-soft">
                {t(`sources.reason.${duplicate === "repeat" ? "repeat_source" : "changed_source"}` as DictKey)}
              </span>
            )}
          </div>

          <dl className="mt-2 grid gap-x-4 gap-y-1.5 text-[12px] sm:grid-cols-2">
            <div className="flex gap-2">
              <dt className="text-ink-faint">{t("sources.upi.payee")}</dt>
              <dd className="min-w-0 truncate text-ink">{payload.payeeName ?? "—"}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-ink-faint">{t("sources.upi.vpa")}</dt>
              <dd className="min-w-0 truncate font-mono text-ink">{payload.vpa}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-ink-faint">{t("sources.upi.amount")}</dt>
              <dd className="text-ink">
                {payload.amountMinor !== null ? formatMoney(payload.amountMinor, locale) : "—"}
              </dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-ink-faint">{t("sources.upi.reference")}</dt>
              <dd className="min-w-0 truncate font-mono text-ink">{payload.reference ?? "—"}</dd>
            </div>
          </dl>

          {state.reasons && <ReasonList reasons={state.reasons} locale={locale} className="mt-2.5" />}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <a
              href={`/intake?${new URLSearchParams({ text: state.sentence ?? "" }).toString()}`}
              className="btn-primary h-9 text-[12px]"
            >
              <Icon name="edit" className="size-3.5" />
              {t("sources.review.prepare")}
            </a>
            <p className="text-[11px] leading-relaxed text-ink-faint">
              {t("sources.reason.payment_unverified")} · {t("sources.reason.request_only")}
            </p>
          </div>

          {payload.payeeName && (
            <form action={savePayeeAction} className="mt-3 space-y-2 border-t border-line pt-3">
              <input type="hidden" name="vpa" value={payload.vpa} />
              <input type="hidden" name="payeeName" value={payload.payeeName} />
              {state.itemId && <input type="hidden" name="itemId" value={state.itemId} />}
              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <label htmlFor="upi-party" className="label">
                    {t("sources.upi.party")}
                  </label>
                  <select id="upi-party" name="partyId" className="field h-9 text-[12px]" defaultValue="">
                    <option value="">{t("sources.upi.partyNone")}</option>
                    {parties.map((party) => (
                      <option key={party.id} value={party.id}>
                        {party.name} · {party.kind}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="upi-label" className="label">
                    {t("sources.upi.label")}
                  </label>
                  <input
                    id="upi-label"
                    name="label"
                    maxLength={60}
                    className="field h-9 text-[12px]"
                    autoComplete="off"
                  />
                </div>
              </div>
              <button type="submit" className="btn-secondary h-9 text-[12px]">
                <Icon name="check" className="size-3.5" />
                {t("sources.upi.save")}
              </button>
              <p className="hint">{t("sources.upi.saveHint")}</p>
            </form>
          )}
        </section>
      )}
    </div>
  );
}

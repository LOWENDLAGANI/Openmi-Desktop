import React, { useEffect, useMemo, useState } from "react";
import { Coins, CreditCard, ExternalLink, Gift, Receipt, Upload, Users } from "lucide-react";
import { formatPriceFromIdr, formatTokenBalanceM } from "../lib/currency";
import { ipc } from "../lib/ipc";
import { useAppStore } from "../store/appStore";
import { AnimatePresence, motion } from "motion/react";
import { SelectPopover } from "./Dropdown";
import { RollingNumber, SPRING_SNAPPY, StaggerGroup, StaggerItem } from "./Motion";

interface PlanCard {
  id: string;
  name: string;
  idrPrice: number;
  quotaLabel: string;
  desc: string;
}

const PLANS: PlanCard[] = [
  { id: "free", name: "Free Starter", idrPrice: 0, quotaLabel: "1.000M starter", desc: "One-time starter token wallet + full BYOK support." },
  { id: "pass_15d", name: "15-Day Pass", idrPrice: 15000, quotaLabel: "PRO models · 15d", desc: "15-day access to Openmi Pro cloud models." },
  { id: "pass_30d", name: "30-Day Pass", idrPrice: 25000, quotaLabel: "PRO models · 30d", desc: "30-day access to Openmi Pro cloud models." },
  { id: "ultra_30d", name: "Ultra 30-Day", idrPrice: 65000, quotaLabel: "ULTRA + PRO · 30d", desc: "Unlock Ultra-tier flagship reasoning models." },
  { id: "topup_5m", name: "PAYG Top-Up (+5M)", idrPrice: 12000, quotaLabel: "+5.000M non-expiring", desc: "Non-expiring token wallet units." },
];

export const PlansReceiptsView: React.FC = () => {
  const { credits, currency, exchangeRates, updatePrefs, setExchangeRates } = useAppStore();
  const [promoCode, setPromoCode] = useState("");
  const [refCode, setRefCode] = useState("");
  const [proofRef, setProofRef] = useState("");
  const [proofPlan, setProofPlan] = useState("pass_30d");
  const [proofFile, setProofFile] = useState<{ name: string; mimeType: string; base64: string } | null>(null);
  const [payments, setPayments] = useState<Record<string, unknown>[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const currencyCodes = useMemo(() => Object.keys(exchangeRates).sort(), [exchangeRates]);
  const currencyOptions = useMemo(
    () => currencyCodes.map((c) => ({ value: c, label: c })),
    [currencyCodes],
  );
  const paidPlanOptions = useMemo(
    () => PLANS.filter((p) => p.idrPrice > 0).map((p) => ({ value: p.id, label: p.name })),
    [],
  );

  useEffect(() => {
    ipc
      .cloudFetchExchangeRates()
      .then((res) => {
        if (res?.rates && Object.keys(res.rates).length > 20) {
          setExchangeRates(res.rates);
        }
      })
      .catch(() => {});

    ipc
      .cloudFunctionCall<{ payments?: Record<string, unknown>[] }>("payments", "GET")
      .then((res) => {
        if (Array.isArray(res?.payments)) setPayments(res.payments);
      })
      .catch(() => {});
  }, [setExchangeRates]);

  const startCheckout = async (planId: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await ipc.cloudFunctionCall<{ checkout_url?: string; reference_code?: string }>(
        "payments",
        "POST",
        { action: "create_checkout", plan_id: planId },
      );
      if (res.reference_code) setProofRef(res.reference_code);
      const url = res.checkout_url || `https://www.openmi.space/pay?plan=${encodeURIComponent(planId)}`;
      await ipc.cloudOpenExternal(url);
      setNotice(`Opened SociaBuzz checkout in your system browser${res.reference_code ? ` (${res.reference_code})` : ""}.`);
    } catch {
      await ipc.cloudOpenExternal(`https://www.openmi.space/pay?plan=${encodeURIComponent(planId)}`);
      setNotice("Opened Openmi checkout page in your system browser.");
    } finally {
      setBusy(false);
    }
  };

  const handleRedeem = async () => {
    if (!promoCode.trim()) return;
    setBusy(true);
    try {
      const res = await ipc.cloudFunctionCall<{ message?: string }>("redeem", "POST", {
        code: promoCode.trim(),
      });
      setNotice(res.message || "Promo code redeemed!");
      setPromoCode("");
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleConvertCoins = async () => {
    setBusy(true);
    try {
      const res = await ipc.cloudFunctionCall<{ message?: string }>("credits", "POST", {
        action: "convert_coins",
      });
      setNotice(res.message || "Converted wallet coins to token quota.");
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleReferral = async () => {
    if (!refCode.trim()) return;
    setBusy(true);
    try {
      const res = await ipc.cloudFunctionCall<{ message?: string }>("referrals", "POST", {
        code: refCode.trim(),
      });
      setNotice(res.message || "Referral applied!");
      setRefCode("");
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleProofFile = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setNotice("Proof file must be 5 MB or smaller.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result);
      const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
      setProofFile({ name: file.name, mimeType: file.type, base64 });
    };
    reader.readAsDataURL(file);
  };

  const submitProof = async () => {
    if (!proofRef.trim() || !proofFile) {
      setNotice("Enter your OM-* reference code and attach a receipt (PNG/JPEG/WEBP/PDF <= 5 MB).");
      return;
    }
    setBusy(true);
    try {
      await ipc.cloudSubmitPaymentProof({
        referenceCode: proofRef,
        planId: proofPlan,
        fileName: proofFile.name,
        mimeType: proofFile.mimeType,
        dataBase64: proofFile.base64,
      });
      setNotice("Proof of payment uploaded! Your receipt is queued for verification.");
      setProofFile(null);
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  };

  const totalUnits = (credits?.pass_quota_remaining ?? 0) + (credits?.quota_wallet ?? 0);

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg)] p-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold tracking-tight flex items-center gap-2 text-[var(--text)]">
              <CreditCard className="h-4 w-4 text-[var(--text-muted)]" /> Plans, Credits & Receipts
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              Active plan:{" "}
              <strong className="font-mono uppercase text-[var(--text)]">
                {credits?.plan || "free"}
              </strong>{" "}
              · Balance:{" "}
              <strong className="font-mono text-[var(--text)]">
                <RollingNumber value={formatTokenBalanceM(totalUnits)} />
              </strong>{" "}
              · Coins:{" "}
              <strong className="font-mono text-[var(--text)]">
                <RollingNumber value={credits?.wallet_credit ?? 0} />
              </strong>
            </p>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="text-[var(--text-muted)]">Currency:</span>
            <SelectPopover
              value={currency}
              options={currencyOptions}
              onChange={(c) => updatePrefs({ currency: c })}
              searchable
              searchPlaceholder="Search currency..."
              align="right"
              menuWidthClassName="w-36"
              triggerClassName="border border-[var(--border)] bg-[var(--surface)] font-mono text-xs text-[var(--text)] hover:border-[var(--border-strong)]"
            />
          </div>
        </div>

        <AnimatePresence>
          {notice && (
            <motion.div
              initial={{ opacity: 0, y: -6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.98 }}
              transition={SPRING_SNAPPY}
              className="rounded-md border border-[var(--accent)]/35 bg-[var(--accent)]/10 px-3.5 py-2 text-xs text-[var(--text)]"
            >
              {notice}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Plans Grid */}
        <StaggerGroup className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-3">
          {PLANS.map((p) => (
            <StaggerItem
              key={p.id}
              whileHover={{ y: -2 }}
              transition={SPRING_SNAPPY}
              className="flex flex-col justify-between rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 hover:border-[var(--border-strong)] transition-colors"
            >
              <div>
                <div className="text-xs font-semibold text-[var(--text)]">{p.name}</div>
                <div className="mt-1.5 font-mono text-lg font-bold text-[var(--text)]">
                  {p.idrPrice === 0 ? (
                    "Free"
                  ) : (
                    <RollingNumber value={formatPriceFromIdr(p.idrPrice, currency, exchangeRates)} />
                  )}
                </div>
                <div className="mt-1 text-[11px] font-mono text-[var(--accent)]">{p.quotaLabel}</div>
                <p className="mt-2 text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                  {p.desc}
                </p>
              </div>
              {p.idrPrice > 0 && (
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  transition={SPRING_SNAPPY}
                  disabled={busy}
                  onClick={() => startCheckout(p.id)}
                  className="mt-4 flex items-center justify-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-1.5 text-xs font-medium text-[var(--primary-fg)] hover:opacity-90 transition cursor-pointer disabled:opacity-50"
                >
                  <ExternalLink className="h-3 w-3" /> Checkout
                </motion.button>
              )}
            </StaggerItem>
          ))}
        </StaggerGroup>

        {/* Coins, Promo Codes, Referrals */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2.5">
            <div className="flex items-center gap-1.5 font-medium text-[var(--text)]">
              <Coins className="h-3.5 w-3.5 text-[var(--text-muted)]" /> Coin Conversion
            </div>
            <p className="text-[var(--text-muted)]">Convert earned wallet coins into Openmi quota.</p>
            <button
              type="button"
              disabled={busy}
              onClick={handleConvertCoins}
              className="rounded-md border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-1.5 font-medium text-[var(--text)] hover:bg-[var(--surface-hover)] transition cursor-pointer"
            >
              Convert Coins
            </button>
          </div>

          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2.5">
            <div className="flex items-center gap-1.5 font-medium text-[var(--text)]">
              <Gift className="h-3.5 w-3.5 text-[var(--text-muted)]" /> Promo / Redeem Code
            </div>
            <div className="flex gap-2">
              <input
                value={promoCode}
                onChange={(e) => setPromoCode(e.target.value)}
                placeholder="OPENMI-XXXX"
                className="flex-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 font-mono text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none focus:border-[var(--border-strong)]"
              />
              <button
                type="button"
                disabled={busy}
                onClick={handleRedeem}
                className="rounded-md bg-[var(--primary)] px-3 py-1.5 font-medium text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
              >
                Redeem
              </button>
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2.5">
            <div className="flex items-center gap-1.5 font-medium text-[var(--text)]">
              <Users className="h-3.5 w-3.5 text-[var(--text-muted)]" /> Referral Invite Code
            </div>
            <div className="flex gap-2">
              <input
                value={refCode}
                onChange={(e) => setRefCode(e.target.value)}
                placeholder="Friend's referral code"
                className="flex-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none focus:border-[var(--border-strong)]"
              />
              <button
                type="button"
                disabled={busy}
                onClick={handleReferral}
                className="rounded-md bg-[var(--primary)] px-3 py-1.5 font-medium text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
              >
                Apply
              </button>
            </div>
          </div>
        </div>

        {/* Proof of Payment Upload */}
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3 text-xs">
          <div className="flex items-center gap-2 font-medium text-[var(--text)]">
            <Receipt className="h-3.5 w-3.5 text-[var(--text-muted)]" /> Upload Proof of Payment
            (PNG/JPEG/WEBP/PDF ≤ 5 MB)
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-2 items-center">
            <input
              value={proofRef}
              onChange={(e) => setProofRef(e.target.value)}
              placeholder="Reference code (e.g. OM-123456)"
              className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none focus:border-[var(--border-strong)]"
            />
            <SelectPopover
              value={proofPlan}
              options={paidPlanOptions}
              onChange={setProofPlan}
              fullWidth
              menuWidthClassName="w-full min-w-[200px]"
              triggerClassName="w-full justify-between border border-[var(--border)] bg-[var(--bg)] py-2 px-3 text-xs text-[var(--text)]"
            />
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,application/pdf"
              onChange={(e) => handleProofFile(e.target.files?.[0])}
              className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[11px] text-[var(--text-muted)]"
            />
            <button
              type="button"
              disabled={busy}
              onClick={submitProof}
              className="flex items-center justify-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-2 font-medium text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" /> Submit Receipt
            </button>
          </div>
        </div>

        {/* Payment History */}
        {payments.length > 0 && (
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 text-xs">
            <h3 className="font-medium text-[var(--text)] mb-2.5">Recent Payments</h3>
            <div className="space-y-1.5">
              {payments.map((p, i) => (
                <div
                  key={i}
                  className="flex items-center justify-between rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
                >
                  <span className="font-mono text-[var(--text)]">
                    {String(p.reference_code ?? p.id ?? i)}
                  </span>
                  <span className="text-[var(--text-muted)]">{String(p.plan_id ?? p.plan ?? "")}</span>
                  <span className="font-mono text-[11px] text-[var(--accent)]">
                    {String(p.status ?? "pending")}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

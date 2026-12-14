import React, { useEffect, useState } from "react";
import { Coins, CreditCard, ExternalLink, Gift, Receipt, Upload, Users } from "lucide-react";
import { formatPriceFromIdr, formatTokenBalanceM } from "../lib/currency";
import { ipc } from "../lib/ipc";
import { useAppStore } from "../store/appStore";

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

  const currencyCodes = Object.keys(exchangeRates).sort();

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
    <div className="h-full overflow-y-auto p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold flex items-center gap-2">
            <CreditCard className="h-5 w-5 text-[var(--primary)]" /> Plans, Credits & Receipts
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            Active plan: <strong className="text-[var(--text)]">{credits?.plan || "free"}</strong> ·
            Balance: <strong className="text-[var(--primary)]">{formatTokenBalanceM(totalUnits)}</strong> ·
            Coins: <strong>{credits?.wallet_credit ?? 0}</strong>
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <label className="text-[var(--text-muted)]">Currency ({currencyCodes.length}):</label>
          <select
            value={currency}
            onChange={(e) => updatePrefs({ currency: e.target.value })}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 outline-none"
          >
            {currencyCodes.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
      </div>

      {notice && (
        <div className="rounded-xl border border-[var(--primary)]/40 bg-[var(--primary)]/10 px-4 py-2.5 text-xs">
          {notice}
        </div>
      )}

      {/* Plans Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-3">
        {PLANS.map((p) => (
          <div
            key={p.id}
            className="flex flex-col justify-between rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
          >
            <div>
              <div className="text-sm font-bold">{p.name}</div>
              <div className="mt-1 text-lg font-extrabold text-[var(--primary)]">
                {p.idrPrice === 0 ? "Free" : formatPriceFromIdr(p.idrPrice, currency, exchangeRates)}
              </div>
              <div className="mt-0.5 text-[11px] font-mono text-[var(--accent)]">{p.quotaLabel}</div>
              <p className="mt-2 text-xs text-[var(--text-muted)]">{p.desc}</p>
            </div>
            {p.idrPrice > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => startCheckout(p.id)}
                className="mt-4 flex items-center justify-center gap-1.5 rounded-xl bg-[var(--primary)] px-3 py-2 text-xs font-semibold text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Checkout (SociaBuzz)
              </button>
            )}
          </div>
        ))}
      </div>

      {/* Coins, Promo Codes, Referrals */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2">
          <div className="flex items-center gap-1.5 font-semibold">
            <Coins className="h-4 w-4 text-[var(--primary)]" /> Coin Conversion
          </div>
          <p className="text-[var(--text-muted)]">Convert earned wallet coins into Openmi quota.</p>
          <button
            type="button"
            disabled={busy}
            onClick={handleConvertCoins}
            className="rounded-lg border border-[var(--primary)] px-3 py-1.5 font-medium text-[var(--primary)] hover:bg-[var(--primary)]/10 cursor-pointer"
          >
            Convert Coins
          </button>
        </div>

        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2">
          <div className="flex items-center gap-1.5 font-semibold">
            <Gift className="h-4 w-4 text-[var(--primary)]" /> Promo / Redeem Code
          </div>
          <div className="flex gap-2">
            <input
              value={promoCode}
              onChange={(e) => setPromoCode(e.target.value)}
              placeholder="OPENMI-XXXX"
              className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 outline-none"
            />
            <button
              type="button"
              disabled={busy}
              onClick={handleRedeem}
              className="rounded-lg bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-fg)] cursor-pointer"
            >
              Redeem
            </button>
          </div>
        </div>

        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2">
          <div className="flex items-center gap-1.5 font-semibold">
            <Users className="h-4 w-4 text-[var(--primary)]" /> Referral Invite Code
          </div>
          <div className="flex gap-2">
            <input
              value={refCode}
              onChange={(e) => setRefCode(e.target.value)}
              placeholder="Friend's referral code"
              className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 outline-none"
            />
            <button
              type="button"
              disabled={busy}
              onClick={handleReferral}
              className="rounded-lg bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-fg)] cursor-pointer"
            >
              Apply
            </button>
          </div>
        </div>
      </div>

      {/* Proof of Payment Upload */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3 text-xs">
        <div className="flex items-center gap-2 font-semibold text-sm">
          <Receipt className="h-4 w-4 text-[var(--primary)]" /> Upload Proof of Payment (PNG/JPEG/WEBP/PDF ≤ 5 MB)
        </div>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
          <input
            value={proofRef}
            onChange={(e) => setProofRef(e.target.value)}
            placeholder="Reference code (e.g. OM-123456)"
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 outline-none"
          />
          <select
            value={proofPlan}
            onChange={(e) => setProofPlan(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 outline-none"
          >
            {PLANS.filter((p) => p.idrPrice > 0).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,application/pdf"
            onChange={(e) => handleProofFile(e.target.files?.[0])}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5"
          />
          <button
            type="button"
            disabled={busy}
            onClick={submitProof}
            className="flex items-center justify-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 py-2 font-semibold text-[var(--primary-fg)] cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" /> Submit Receipt
          </button>
        </div>
      </div>

      {/* Payment History */}
      {payments.length > 0 && (
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-xs">
          <h3 className="font-semibold mb-2">Recent Payments</h3>
          <div className="space-y-1.5">
            {payments.map((p, i) => (
              <div
                key={i}
                className="flex items-center justify-between rounded-lg bg-[var(--bg)] px-3 py-2"
              >
                <span className="font-mono">{String(p.reference_code ?? p.id ?? i)}</span>
                <span>{String(p.plan_id ?? p.plan ?? "")}</span>
                <span className="font-semibold text-[var(--primary)]">
                  {String(p.status ?? "pending")}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

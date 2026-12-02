"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/lib/auth-context";
import {
  SpotlightInput,
  AceternityLabel,
  LabelInputContainer,
  BottomGradient,
} from "@/components/ui/aceternity-form";
import { ArrowRight, ShieldCheck } from "lucide-react";

export default function SignupPage() {
  const { register } = useAuth();
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (password !== confirm) { setError("Passwords do not match."); return; }
    if (password.length < 6) { setError("Password must be at least 6 characters."); return; }
    setLoading(true);
    try {
      await register(email, password, name);
      router.replace("/");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Signup failed";
      if (msg.includes("503") || msg.includes("SERVICE_UNAVAILABLE")) {
        setError("Database is offline. Start PostgreSQL and run the seed script.");
      } else if (msg.includes("EMAIL_EXISTS")) {
        setError("An account with this email already exists.");
      } else { setError(msg); }
    } finally { setLoading(false); }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-gradient-to-b from-slate-50 via-white to-slate-100 relative overflow-hidden">
      <div
        className="fixed top-1/4 -left-16 w-[340px] h-[340px] rounded-full bg-gradient-to-br from-cyan-400/20 to-indigo-400/10 blur-[90px] pointer-events-none"
        aria-hidden="true"
      />
      <div
        className="fixed bottom-1/4 -right-16 w-[320px] h-[320px] rounded-full bg-gradient-to-br from-indigo-400/20 to-sky-400/10 blur-[90px] pointer-events-none"
        aria-hidden="true"
      />

      <div className="max-w-md w-full mx-auto rounded-2xl p-6 md:p-8 shadow-elevated bg-white border border-slate-200/90 relative z-10 animate-scale-in">
        <div className="flex items-center gap-3 mb-2">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-slate-950 via-slate-800 to-cyan-600 flex items-center justify-center shadow-subtle">
            <span className="text-white font-bold text-lg font-display">N</span>
          </div>
          <div>
            <h2 className="font-bold text-xl text-slate-900 font-display">Welcome to NexAgent</h2>
            <p className="text-slate-500 text-xs mt-0.5">
              Create your operator account on the CCEP Control Plane
            </p>
          </div>
        </div>

        <form className="mt-6 space-y-4" onSubmit={handleSubmit}>
          <LabelInputContainer>
            <AceternityLabel htmlFor="signup-name">Full Name</AceternityLabel>
            <SpotlightInput
              id="signup-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ada Lovelace"
              required
              minLength={2}
            />
          </LabelInputContainer>

          <LabelInputContainer>
            <AceternityLabel htmlFor="signup-email">Email Address</AceternityLabel>
            <SpotlightInput
              id="signup-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              required
            />
          </LabelInputContainer>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <LabelInputContainer>
              <AceternityLabel htmlFor="signup-password">Password</AceternityLabel>
              <SpotlightInput
                id="signup-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Min. 6 chars"
                required
                minLength={6}
              />
            </LabelInputContainer>

            <LabelInputContainer>
              <AceternityLabel htmlFor="signup-confirm">Confirm</AceternityLabel>
              <SpotlightInput
                id="signup-confirm"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="Repeat"
                required
              />
            </LabelInputContainer>
          </div>

          {error && (
            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2 animate-fade-in">
              {error}
            </div>
          )}

          <button
            className="bg-gradient-to-br relative group/btn from-slate-950 via-slate-900 to-slate-800 flex items-center justify-center gap-1.5 w-full text-white rounded-xl h-10 text-sm font-semibold shadow-[0px_1px_0px_0px_#ffffff40_inset,0px_-1px_0px_0px_#ffffff40_inset] hover:from-slate-900 hover:to-slate-950 transition-all disabled:opacity-60"
            type="submit"
            disabled={loading}
          >
            {loading ? (
              "Creating account…"
            ) : (
              <>
                Create Account
                <ArrowRight size={14} className="transition-transform duration-300 group-hover/btn:translate-x-0.5" />
              </>
            )}
            <BottomGradient />
          </button>

          <div className="bg-gradient-to-r from-transparent via-slate-200 to-transparent my-4 h-[1px] w-full" />

          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-500">
              <ShieldCheck size={13} className="text-emerald-600" /> Role: OPERATOR
            </span>
            <span>
              Already registered?{" "}
              <Link href="/login" className="text-slate-900 font-semibold hover:underline">
                Sign in
              </Link>
            </span>
          </div>
        </form>
      </div>
    </div>
  );
}

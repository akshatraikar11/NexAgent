"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/lib/auth-context";
import { Button } from "@/components/ui/button";
import {
  SpotlightInput,
  AceternityLabel,
  LabelInputContainer,
  BottomGradient,
} from "@/components/ui/aceternity-form";
import { ArrowRight } from "lucide-react";

const DEV_LOGIN_ENABLED = process.env.NEXT_PUBLIC_DEV_LOGIN === "true";

export default function LoginPage() {
  const { login, devLogin } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      await login(email, password);
      router.replace("/");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Login failed";
      if (msg.includes("503") || msg.includes("SERVICE_UNAVAILABLE")) {
        setError("Database is offline. Start PostgreSQL to enable login.");
      } else if (msg.includes("401") || msg.includes("INVALID_CREDENTIALS")) {
        setError("Invalid email or password.");
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleDevLogin() {
    setError("");
    setLoading(true);
    try {
      await devLogin();
      router.replace("/");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Dev login failed";
      setError(msg.includes("403") ? "Dev login is disabled on the backend (set ALLOW_DEV_SESSION=true)." : msg);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-gradient-to-b from-slate-50 via-white to-slate-100 relative overflow-hidden">
      <div
        className="fixed top-1/4 -left-16 w-[320px] h-[320px] rounded-full bg-gradient-to-br from-cyan-400/20 to-indigo-400/10 blur-[90px] pointer-events-none"
        aria-hidden="true"
      />
      <div
        className="fixed bottom-1/4 -right-16 w-[300px] h-[300px] rounded-full bg-gradient-to-br from-indigo-400/20 to-sky-400/10 blur-[90px] pointer-events-none"
        aria-hidden="true"
      />

      <div className="max-w-md w-full mx-auto rounded-2xl p-6 md:p-8 shadow-elevated bg-white border border-slate-200/90 relative z-10 animate-scale-in">
        <div className="flex items-center gap-3 mb-2">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-slate-950 via-slate-800 to-cyan-600 flex items-center justify-center shadow-subtle">
            <span className="text-white font-bold text-lg font-display">N</span>
          </div>
          <div>
            <h2 className="text-xl font-bold text-slate-900 font-display">Welcome back</h2>
            <p className="text-xs text-slate-500 mt-0.5">Sign in to NexAgent CCEP Platform</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <LabelInputContainer>
            <AceternityLabel htmlFor="login-email">Email Address</AceternityLabel>
            <SpotlightInput
              id="login-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              required
            />
          </LabelInputContainer>

          <LabelInputContainer>
            <AceternityLabel htmlFor="login-password">Password</AceternityLabel>
            <SpotlightInput
              id="login-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              required
            />
          </LabelInputContainer>

          {error && (
            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2 animate-fade-in">
              {error}
            </div>
          )}

          <button
            type="submit"
            className="bg-gradient-to-br relative group/btn from-slate-950 via-slate-900 to-slate-800 flex items-center justify-center gap-1.5 w-full text-white rounded-xl h-10 text-sm font-semibold shadow-[0px_1px_0px_0px_#ffffff40_inset,0px_-1px_0px_0px_#ffffff40_inset] hover:from-slate-900 hover:to-slate-950 transition-all disabled:opacity-60"
            disabled={loading}
          >
            {loading ? (
              "Signing in…"
            ) : (
              <>
                Sign In
                <ArrowRight size={14} className="transition-transform duration-300 group-hover/btn:translate-x-0.5" />
              </>
            )}
            <BottomGradient />
          </button>

          {DEV_LOGIN_ENABLED && (
            <Button
              type="button"
              variant="outline"
              className="w-full h-9 text-xs"
              disabled={loading}
              onClick={handleDevLogin}
            >
              Dev Login (Admin)
            </Button>
          )}
        </form>

        <div className="bg-gradient-to-r from-transparent via-slate-200 to-transparent my-5 h-[1px] w-full" />

        <p className="text-center text-xs text-slate-500">
          No account?{" "}
          <Link href="/signup" className="text-slate-900 font-semibold hover:underline transition-colors">
            Create one
          </Link>
        </p>
      </div>
    </div>
  );
}

import { ArrowRight } from "../components/Icons";
import { CogitoMark } from "../components/CogitoMark";
import { APP_NAME, APP_TAGLINE_PARTS, COMPANY_NAME } from "@/lib/app-info";

const MESSAGES: Record<string, string> = {
  invalid: "That password didn't match. Try again.",
  rate: "Too many attempts. Wait a few minutes, then try again.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <div className="login">
      <main className="login-card">
        <CogitoMark size={64} className="app-mark app-mark-lg" />
        <h1>{APP_NAME}</h1>
        <p className="byline">by {COMPANY_NAME}</p>
        <p className="tagline tagline-stack">{APP_TAGLINE_PARTS.map((t) => <span key={t}>{t}</span>)}</p>
        <p className="lede">Ask a question. The model answers by writing TypeScript that runs in a sandbox, against a music-store database, live weather, country data and the web.</p>
        <form method="post" action="/api/login" className="login-form">
          <label htmlFor="password" className="sr-only">Password</label>
          <div className="login-field" data-invalid={!!error || undefined}>
            <input id="password" name="password" type="password" placeholder="Password" autoComplete="current-password" required autoFocus aria-invalid={!!error} aria-describedby={error ? "login-error" : "login-hint"} />
            <button type="submit" className="login-go" aria-label="Sign in"><ArrowRight size={18} strokeWidth={2.2} /></button>
          </div>
          {error
            ? <p className="err" id="login-error" role="alert">{MESSAGES[error] ?? "Sign-in failed. Try again."}</p>
            : <p className="hint" id="login-hint">Enter the shared password to continue.</p>}
        </form>
      </main>
    </div>
  );
}

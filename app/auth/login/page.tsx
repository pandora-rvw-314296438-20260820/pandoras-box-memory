"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { OwnerAccessShell } from "@/components/owner-access-shell";
import { AccessArrow } from "@/components/access-arrow";
import { useOwnerClient } from "@/components/use-owner-client";
import { callbackErrorMessage, requestOwnerSignIn } from "@/lib/auth/owner-access";
import { safeDestination } from "@/lib/auth/safe-destination";

export default function LoginPage() {
  const supabase = useOwnerClient();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [hasAccessRequest, setHasAccessRequest] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const sending = useRef(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const error = callbackErrorMessage(params.get("error"));
    if (error) setFeedback({ tone: "error", text: error });
    const destination = new URL(safeDestination(params.get("next"), window.location.origin), window.location.origin);
    setHasAccessRequest(destination.pathname === "/oauth/consent" && Boolean(destination.searchParams.get("authorization_id")));
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown(value => Math.max(0, value - 1)), 1_000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || sending.current || cooldown > 0) return;
    sending.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await requestOwnerSignIn(supabase.auth, {
        email,
        next: new URLSearchParams(window.location.search).get("next"),
        origin: window.location.origin,
      });
      if (result.ok) {
        setSentTo(result.email);
        setCooldown(60);
        setFeedback({ tone: "success", text: "Sign-in email requested. Open its link once to continue. Check your spam folder if it does not arrive." });
      } else {
        setFeedback({ tone: "error", text: result.message });
        if (result.rateLimited || result.uncertain) setCooldown(60);
      }
    } catch {
      setFeedback({ tone: "error", text: "We could not confirm the email request. Check your inbox before trying again." });
      setCooldown(60);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <OwnerAccessShell
      eyebrow="Existing account"
      title="Welcome back."
      description="A secure email link brings you back to Pandora. Use the account you already have."
      context={hasAccessRequest ? <><p className="context-heading">Your access request is preserved.</p><p>After sign-in, you’ll return to the same request to review its permissions.</p></> : <><p className="context-heading">One account. Deliberate access.</p><p>Signing in does not grant an application new project permissions.</p></>}
    >
      <section aria-labelledby="signin-heading">
        <div className={`state-label ${!supabase ? "state-label--unavailable" : ""}`}><span aria-hidden="true" className="state-dot" />{supabase ? "Secure sign-in" : "Access unavailable"}</div>
        <h2 id="signin-heading">{sentTo ? "Check your email." : "Sign in to Pandora."}</h2>
        <p className="muted">{sentTo ? <>We requested a link for <strong className="wrap">{sentTo}</strong>.</> : "Enter the email address linked to your existing account."}</p>
        {!supabase && <p className="feedback feedback--error" role="alert">Secure sign-in is not configured for this site. No email request will be sent.</p>}
        <form className="access-form" onSubmit={submit} aria-busy={busy}>
          <div className="form-field">
            <label htmlFor="email">Email address</label>
            <input id="email" name="email" type="email" required autoComplete="email" autoCapitalize="none" spellCheck={false} inputMode="email" placeholder="you@example.com" value={email} readOnly={busy} disabled={!supabase} onChange={event => { setEmail(event.target.value); if (sentTo) setSentTo(null); }} aria-describedby="email-note signin-feedback" />
            <p id="email-note" className="field-note">This page signs in existing accounts. It does not create a new one.</p>
          </div>
          <button className="button button--primary" disabled={busy || !supabase || cooldown > 0} type="submit">{busy ? "Requesting email…" : cooldown > 0 ? "Email request paused" : sentTo ? "Request another email" : "Send sign-in link"}<AccessArrow /></button>
          {cooldown > 0 && <p className="field-note">Another request is available in {cooldown}s. This pause helps avoid duplicate emails.</p>}
        </form>
        <div id="signin-feedback" role={feedback?.tone === "error" ? "alert" : "status"} aria-live="polite" aria-atomic="true">{feedback && <p className={`feedback feedback--${feedback.tone}`}>{feedback.text}</p>}</div>
        <div className="panel-note"><span className="note-marker" aria-hidden="true" />Your email link returns you to the page you were opening.</div>
      </section>
    </OwnerAccessShell>
  );
}

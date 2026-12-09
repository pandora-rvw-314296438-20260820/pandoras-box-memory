"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { isMissingSession, withOwnerDeadline } from "@/lib/auth/owner-access";
import { useOwnerClient } from "./use-owner-client";
import { AccessArrow } from "./access-arrow";

type AccountState =
  | { kind: "checking" | "unavailable" | "signed_out" | "error" }
  | { kind: "signed_in"; email: string | null };

export function OwnerAccount() {
  const supabase = useOwnerClient();
  const [account, setAccount] = useState<AccountState>({ kind: supabase ? "checking" : "unavailable" });
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const signingOut = useRef(false);

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    setAccount({ kind: "checking" });
    void (async () => {
      try {
        const { data, error } = await withOwnerDeadline(supabase.auth.getUser());
        if (!active) return;
        if (error && !isMissingSession(error)) { setAccount({ kind: "error" }); return; }
        setAccount(data.user ? { kind: "signed_in", email: data.user.email ?? null } : { kind: "signed_out" });
      } catch {
        if (active) setAccount({ kind: "error" });
      }
    })();
    return () => { active = false; };
  }, [supabase, revision]);

  useEffect(() => {
    if (!supabase) return;
    const { data } = supabase.auth.onAuthStateChange(event => {
      if (event === "SIGNED_OUT") setAccount({ kind: "signed_out" });
      if (event === "SIGNED_IN" && !signingOut.current) setRevision(value => value + 1);
    });
    return () => data.subscription.unsubscribe();
  }, [supabase]);

  async function signOut() {
    if (!supabase || signingOut.current) return;
    signingOut.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const { error } = await withOwnerDeadline(supabase.auth.signOut({ scope: "local" }));
      if (error) throw error;
      setAccount({ kind: "signed_out" });
      setFeedback({ tone: "success", text: "You are signed out on this device." });
    } catch {
      setFeedback({ tone: "error", text: "We could not confirm sign-out. Check your account status before leaving this device." });
      setRevision(value => value + 1);
    } finally {
      signingOut.current = false;
      setBusy(false);
    }
  }

  const label = { checking: "Checking session", unavailable: "Access unavailable", signed_out: "Signed out", signed_in: "Signed in", error: "Session unverified" }[account.kind];
  return (
    <section aria-labelledby="account-heading" aria-busy={account.kind === "checking" || busy}>
      <div className={`state-label state-label--${account.kind}`} role="status"><span aria-hidden="true" className="state-dot" />{label}</div>
      {account.kind === "checking" && <><h2 id="account-heading">Checking your account.</h2><p className="muted">Confirming this device’s sign-in with Pandora.</p><div className="session-placeholder" aria-hidden="true" /></>}
      {account.kind === "unavailable" && <><h2 id="account-heading">Sign-in is unavailable.</h2><p className="muted">This site cannot start a secure account session right now. Your sign-in has not been checked.</p><button className="button button--secondary full-width" onClick={() => window.location.reload()}>Reload access page</button></>}
      {account.kind === "error" && <><h2 id="account-heading">Let’s check that again.</h2><p className="muted">Your session could not be verified. We have not assumed that you are signed in.</p><div className="button-stack"><button className="button button--primary" onClick={() => setRevision(value => value + 1)}>Check account status</button><Link className="button button--secondary" href="/auth/login">Go to sign in</Link></div></>}
      {account.kind === "signed_out" && <><h2 id="account-heading">Sign in to continue.</h2><p className="muted">Use your existing Pandora account to manage an access request.</p><Link className="button button--primary full-width" href="/auth/login">Sign in to Pandora <AccessArrow /></Link></>}
      {account.kind === "signed_in" && <><h2 id="account-heading">You’re signed in.</h2><p className="account-email wrap">{account.email ?? "Your existing Pandora account"}</p><p className="muted">Return to the assistant or application requesting access. Its request will bring you here to review the permissions.</p><button className="button button--secondary full-width" disabled={busy} onClick={signOut}>{busy ? "Signing out…" : "Sign out on this device"}</button></>}
      {feedback && <p className={`feedback feedback--${feedback.tone}`} role={feedback.tone === "error" ? "alert" : "status"}>{feedback.text}</p>}
      <div className="panel-note"><span className="note-marker" aria-hidden="true" />Sign-in identifies your account. Each application’s project permissions are checked separately.</div>
    </section>
  );
}

"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { OwnerAccessShell } from "@/components/owner-access-shell";
import { AccessArrow } from "@/components/access-arrow";
import { useOwnerClient } from "@/components/use-owner-client";
import { authorizationDetails, authorizationRedirect, isMissingSession, requestAuthorizationDecision, withOwnerDeadline, type AuthorizationDetails } from "@/lib/auth/owner-access";

type ConsentState = "loading" | "unavailable" | "missing" | "ready" | "error" | "returning";

export default function OAuthConsentPage() {
  const supabase = useOwnerClient();
  const [details, setDetails] = useState<AuthorizationDetails | null>(null);
  const [authorizationId, setAuthorizationId] = useState("");
  const [state, setState] = useState<ConsentState>(supabase ? "loading" : "unavailable");
  const [message, setMessage] = useState("Checking the application and permissions for this request.");
  const [revision, setRevision] = useState(0);
  const [decision, setDecision] = useState<"approve" | "deny" | null>(null);
  const deciding = useRef(false);

  useEffect(() => {
    if (!supabase) { setState("unavailable"); setMessage("Authorization is unavailable on this site right now."); return; }
    const id = new URLSearchParams(window.location.search).get("authorization_id") || "";
    if (!id || id.length > 2_048) { setState("missing"); setMessage("Open the access request from the assistant or application you want to connect."); return; }
    setAuthorizationId(id);
    setDetails(null);
    setState("loading");
    setMessage("Checking the application and permissions for this request.");
    let active = true;
    void (async () => {
      try {
        const { data: userData, error: userError } = await withOwnerDeadline(supabase.auth.getUser());
        if (!active) return;
        if (userError && !isMissingSession(userError)) throw userError;
        if (!userData.user) {
          setState("returning");
          setMessage("Sign in to review this request. The request will be preserved.");
          const next = `/oauth/consent?authorization_id=${encodeURIComponent(id)}`;
          window.location.replace(`/auth/login?next=${encodeURIComponent(next)}`);
          return;
        }
        const { data, error } = await withOwnerDeadline(supabase.auth.oauth.getAuthorizationDetails(id));
        if (!active) return;
        if (error || !data) {
          setState("error");
          setMessage("This request could not be loaded. It may have expired or already been completed. Return to the requesting application for a new request, or check again.");
          return;
        }
        const redirect = authorizationRedirect(data);
        if (!("authorization_id" in data) && redirect) {
          setState("returning");
          setMessage("This request is ready to return to the application.");
          window.location.assign(redirect);
          return;
        }
        const normalized = authorizationDetails(data, id);
        if (!normalized) throw new Error("invalid_authorization_details");
        setDetails(normalized);
        setState("ready");
        setMessage("Review the application and requested permissions before you decide.");
      } catch {
        if (!active) return;
        setState("error");
        setMessage("The access request could not be verified. Check your connection and try loading it again.");
      }
    })();
    return () => { active = false; };
  }, [supabase, revision]);

  async function decide(choice: "approve" | "deny") {
    if (!supabase || !details || state !== "ready" || deciding.current) return;
    deciding.current = true;
    setDecision(choice);
    setMessage(choice === "approve" ? "Submitting your approval…" : "Submitting your decision…");
    try {
      const result = await requestAuthorizationDecision(supabase.auth.oauth, authorizationId, choice);
      if (!result.ok) throw new Error("authorization_decision_unconfirmed");
      setState("returning");
      setMessage("Your decision was accepted. Returning to the application…");
      window.location.assign(result.redirect);
    } catch {
      setState("error");
      setMessage("We could not confirm your decision. Check this request again before submitting another decision.");
    } finally {
      deciding.current = false;
      setDecision(null);
    }
  }

  const scopes = [...new Set(details?.scope?.split(/\s+/).filter(Boolean) || [])];
  const stateLabel = { loading: "Checking request", unavailable: "Access unavailable", missing: "No request supplied", ready: "Your decision", error: "Request unverified", returning: "Returning to application" }[state];
  return (
    <OwnerAccessShell
      eyebrow="Application access"
      title="Review the connection."
      description="Choose whether an application can connect to your Pandora account. The request stays yours to approve or deny."
      context={<><p className="context-heading">Consent has a boundary.</p><p>This decision does not grant GitHub, Vercel, database administration, or other provider access. Project permissions are checked separately.</p></>}
    >
      <section aria-labelledby="consent-heading" aria-busy={state === "loading" || decision !== null}>
        <div className={`state-label ${["error", "unavailable", "missing"].includes(state) ? "state-label--error" : ""}`}><span className="state-dot" aria-hidden="true" />{stateLabel}</div>
        <h2 id="consent-heading">{details ? "Review access." : state === "missing" ? "Start with a request." : "Authorize access."}</h2>
        <p className={`muted ${state === "error" ? "feedback feedback--error" : ""}`} role={state === "error" ? "alert" : "status"} aria-live="polite" aria-atomic="true">{message}</p>
        {details && <div className="request-details">
          <dl>
            <div><dt>Requesting application</dt><dd className="wrap">{details.client?.name || details.client?.id || "Name not supplied"}</dd></div>
            <div><dt>Return address</dt><dd className="wrap request-address">{details.redirect_uri || "Not supplied by the authorization service"}</dd></div>
          </dl>
          <h3>Requested permissions</h3>
          <ul className="scope-list">{scopes.length ? scopes.map(scope => <li key={scope}><AccessArrow /><span className="wrap">{scope}</span></li>) : <li>Basic account authorization; no named scopes were supplied.</li>}</ul>
        </div>}
        {state === "ready" && details && <div className="decision-actions"><button className="button button--secondary" disabled={decision !== null} onClick={() => decide("deny")}>{decision === "deny" ? "Submitting…" : "Deny access"}</button><button className="button button--primary" disabled={decision !== null} onClick={() => decide("approve")}>{decision === "approve" ? "Approving…" : "Approve access"}</button></div>}
        {state === "error" && <button className="button button--primary full-width" onClick={() => setRevision(value => value + 1)}>Check request again</button>}
        {(state === "missing" || state === "unavailable") && <Link className="button button--secondary full-width" href="/">Return to Memory</Link>}
        {state === "loading" && <div className="session-placeholder" aria-hidden="true" />}
        <div className="panel-note"><span className="note-marker" aria-hidden="true" />This decision covers the current request. It does not grant GitHub, Vercel, database administration, or other provider access.</div>
      </section>
    </OwnerAccessShell>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { ActionResult } from "@/components/app/kit";
import { PageHeader } from "@/components/ui";
import { api, newIdempotencyKey } from "@/lib/api";

const INTENTS = [
  { kind: "customer", title: "Buy services", text: "Request quotes, fund jobs from a vault under capped mandates, inspect evidence and receipts.", next: "overview" },
  { kind: "provider", title: "Sell a service", text: "Register your provider profile, publish service versions, qualify them and deliver funded jobs.", next: "studio" },
  { kind: "evaluator", title: "Evaluate deliveries", text: "Register evaluator keys for a profile. The platform activates them; you verify and sign verdicts.", next: "evaluate" },
] as const;

/** A02: reach the first useful action with minimal setup. No wallet funding is needed to finish this. */
export default function Onboarding() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [kind, setKind] = useState<(typeof INTENTS)[number]["kind"]>("customer");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  // One key per form submission: a double click or a retry creates one organization, not two.
  const key = useRef(newIdempotencyKey());

  useEffect(() => {
    fetch("/api/session", { cache: "no-store" }).then((r) => {
      setSignedIn(r.ok);
      if (r.status === 401) window.location.replace("/sign-in");
    });
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n || n.length > 120) {
      setNameError("Enter a workspace name of 1 to 120 characters.");
      document.getElementById("ws-name")?.focus();
      return;
    }
    setNameError(null);
    setBusy(true);
    setError(null);
    try {
      const org = await api<{ id: string; kind: string }>("/v1/organizations", {
        method: "POST",
        body: { name: n, kind },
        idempotencyKey: key.current,
      });
      const next = INTENTS.find((i) => i.kind === kind)?.next ?? "overview";
      window.location.assign(`/app/w/${org.id}/${next}`);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <div className="page-narrow">
      <PageHeader eyebrow="Get started" title="Set up a workspace" sub="Pick what you want to do first. You can create more workspaces later, and the same wallet identity works in all of them." />
      {signedIn === false ? null : (
        <form className="stack" onSubmit={submit} noValidate>
          <fieldset className="fs-group">
            <legend>What do you want to do first?</legend>
            <div className="grid-3">
              {INTENTS.map((i) => (
                <label key={i.kind} className="card card-link" style={{ cursor: "pointer", borderColor: kind === i.kind ? "var(--fg-secondary)" : undefined }}>
                  <span className="row">
                    <input type="radio" name="kind" value={i.kind} checked={kind === i.kind} onChange={() => setKind(i.kind)} style={{ accentColor: "#34D399" }} />
                    <span className="card-title">{i.title}</span>
                  </span>
                  <span className="card-text">{i.text}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="field">
            <label htmlFor="ws-name">Workspace name</label>
            <input id="ws-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} aria-invalid={!!nameError} aria-describedby="ws-name-help ws-name-err" placeholder="Acme data team" />
            <span id="ws-name-help" className="help">Shown to members and, for providers, on public listings. Names need not be unique; each workspace has its own ID.</span>
            {nameError && <span id="ws-name-err" className="err">{nameError}</span>}
          </div>
          <ActionResult error={error} />
          <div className="row">
            <button className="btn btn-primary" type="submit" disabled={busy || signedIn !== true}>{busy ? "Creating…" : "Create workspace"}</button>
            <a className="btn btn-ghost" href="/app">I already have one</a>
          </div>
          <p className="muted small">You become the workspace owner. Inviting teammates, setting policy and funding a vault are all optional next steps.</p>
        </form>
      )}
    </div>
  );
}

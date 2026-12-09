"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ActionResult, ApiView } from "@/components/app/kit";
import { useMandates } from "@/components/app/hooks";
import { initialValue, SchemaForm, toJson, validate } from "@/components/app/schema-form";
import { useWorkspace } from "@/components/app/shell";
import { Amount, Crumbs, Notice, PageHeader, StatusBadge, TestnetNotice } from "@/components/ui";
import { api, newIdempotencyKey, useApi } from "@/lib/api";
import { CATEGORIES, profile as profileOf } from "@/lib/catalog";
import { decimalToBaseUnits, displayAmount } from "@/lib/format";

interface LiveCategory {
  categoryId: string;
  displayName: string;
  status: string;
  hireable: boolean;
  capabilities: { capabilityId: string; description?: string }[];
  hireableServiceVersions: number;
}
interface Normalized {
  categoryId: string;
  capabilities: string[];
  dataClass: string;
  rankedBy: string;
  notes: string[];
  eligible: {
    serviceVersionId: string;
    version: string;
    provider: { id: string; name: string; firstParty: boolean };
    profile: { id: string; version: string; hash: string };
    assuranceModes: string[];
    runtimeTier: string;
    riskTier: string;
    priceBaseUnits: string;
    totalBaseUnits: string;
  }[];
  excluded: { serviceVersionId: string; reasons: string[] }[];
}

/** Keyword suggestions from the catalog's own words. Deterministic and labelled as such: not an AI model. */
function suggest(text: string, live: LiveCategory[]) {
  const words = text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  if (!words.length) return [];
  return live
    .filter((c) => c.hireable)
    .map((c) => {
      const meta = CATEGORIES.find((x) => x.categoryId === c.categoryId);
      const hay = `${c.categoryId} ${c.displayName} ${meta?.description ?? ""} ${c.capabilities.map((x) => `${x.capabilityId} ${x.description ?? ""}`).join(" ")}`.toLowerCase();
      const hits = words.filter((w) => hay.includes(w));
      return { c, hits };
    })
    .filter((x) => x.hits.length > 0)
    .sort((a, b) => b.hits.length - a.hits.length)
    .slice(0, 3);
}

function NewRequest() {
  const { org, base } = useWorkspace();
  const router = useRouter();
  const sp = useSearchParams();
  const cats = useApi<{ data: LiveCategory[] }>("/v2/categories?hireable=true", org);
  const mandates = useMandates(org, "ACTIVE");

  const [need, setNeed] = useState("");
  const [categoryId, setCategoryId] = useState(sp.get("category") ?? "");
  const [capability, setCapability] = useState("");
  const [input, setInput] = useState<unknown>(null);
  const [jsonMode, setJsonMode] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [dataClass, setDataClass] = useState("public");
  const [maxTotal, setMaxTotal] = useState("0.25");
  const [maxSeconds, setMaxSeconds] = useState("900");
  const [mandateId, setMandateId] = useState("");
  const [preference, setPreference] = useState("");
  const [reviewer, setReviewer] = useState("");
  const [rubric, setRubric] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [normalized, setNormalized] = useState<Normalized | null>(null);
  const [pinned, setPinned] = useState("");
  const [busy, setBusy] = useState<"" | "check" | "quote">("");
  const [error, setError] = useState<unknown>(null);
  const quoteKey = useRef(newIdempotencyKey());

  const live = cats.data?.data ?? [];
  const cat = live.find((c) => c.categoryId === categoryId);
  const meta = CATEGORIES.find((c) => c.categoryId === categoryId);
  const prof = meta ? profileOf(meta.defaultProfileId) : undefined;
  const needsReviewer = !!prof?.assuranceModes.includes("a4-human-review");
  const suggestions = useMemo(() => suggest(need, live), [need, live]);
  const activeMandates = mandates.data?.data ?? [];

  function choose(id: string) {
    setCategoryId(id);
    setNormalized(null);
    setPinned("");
    const m = CATEGORIES.find((c) => c.categoryId === id);
    const p = m ? profileOf(m.defaultProfileId) : undefined;
    setInput(p ? initialValue(p.inputSchema) : {});
    setJsonText(p ? JSON.stringify(initialValue(p.inputSchema), null, 2) : "{}");
    const c = live.find((x) => x.categoryId === id);
    setCapability(c?.capabilities[0]?.capabilityId ?? "");
    setErrors({});
  }

  /** Builds the v2 intent, or returns field errors. Nothing is sent until the person asks. */
  function buildIntent(): Record<string, unknown> | null {
    const errs: Record<string, string> = {};
    if (!categoryId) errs.category = "Choose a category";
    if (!capability) errs.capability = "Choose a capability";
    let payload: unknown = input;
    if (jsonMode) {
      try {
        payload = JSON.parse(jsonText);
      } catch {
        errs.input = "The JSON input is not valid";
      }
    } else if (prof) {
      Object.assign(errs, validate(prof.inputSchema, input));
      payload = toJson(prof.inputSchema, input);
    }
    let max = "";
    try {
      max = decimalToBaseUnits(maxTotal).toString();
      if (max === "0") errs.maxTotal = "Enter more than 0";
    } catch (e) {
      errs.maxTotal = (e as Error).message;
    }
    const secs = Number(maxSeconds);
    if (!Number.isInteger(secs) || secs < 60 || secs > 604800) errs.maxSeconds = "Between 60 and 604800 seconds";
    if (!/^0x[0-9a-f]{64}$/.test(mandateId)) errs.mandate = "Choose an active mandate (or paste its 0x… mandate ID)";
    if (needsReviewer) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(reviewer)) errs.reviewer = "This category settles only on a human reviewer's signature: enter the reviewer's wallet";
      if (!rubric.trim()) errs.rubric = "Write the rubric the reviewer will apply";
    }
    setErrors(errs);
    if (Object.keys(errs).length) {
      setTimeout(() => document.querySelector<HTMLElement>("[aria-invalid='true']")?.focus(), 0);
      return null;
    }
    return {
      type: "fedora.intent",
      schemaVersion: "2.0",
      categoryId,
      requiredCapabilities: [capability],
      input: payload,
      dataClass,
      maxTotalBaseUnits: max,
      maxDurationSeconds: secs,
      mandateId,
      ...(preference ? { selectionPreference: preference } : {}),
      ...(needsReviewer ? { review: { reviewer, rubric: rubric.trim() } } : {}),
    };
  }

  async function check() {
    const intent = buildIntent();
    if (!intent) return;
    setBusy("check");
    setError(null);
    try {
      setNormalized(await api<Normalized>("/v2/intents/normalize", { method: "POST", body: intent, org }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy("");
    }
  }

  async function requestQuote() {
    const intent = buildIntent();
    if (!intent) return;
    setBusy("quote");
    setError(null);
    try {
      const q = await api<{ quoteId: string }>("/v2/quotes", {
        method: "POST",
        body: { ...intent, ...(pinned ? { serviceVersionId: pinned } : {}) },
        org,
        idempotencyKey: quoteKey.current,
      });
      router.push(`${base}/requests/${q.quoteId}`);
    } catch (e) {
      setError(e);
      setBusy("");
      quoteKey.current = newIdempotencyKey();
    }
  }

  // A category chosen on the public service page (?category=…) is set up once the live list confirms it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: run once, when the live categories arrive
  useEffect(() => {
    if (categoryId && input === null && live.length) {
      if (live.some((c) => c.categoryId === categoryId && c.hireable)) choose(categoryId);
      else setCategoryId("");
    }
  }, [live.length]);

  const errSummary = Object.entries(errors);

  return (
    <div>
      <Crumbs items={[{ href: `${base}/overview`, label: "Workspace" }, { label: "New request" }]} />
      <PageHeader title="New request" sub="Describe what you need or pick a category, fill in the inputs, and request a fixed quote. Nothing is reserved or sent to a provider until you authorize a signed quote." />

      <div className="split">
        <div className="stack" style={{ minWidth: 0 }}>
          {errSummary.length > 0 && (
            <div className="notice bad" role="alert" tabIndex={-1}>
              <div>
                <strong>{errSummary.length} thing{errSummary.length === 1 ? "" : "s"} to fix:</strong>
                <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{errSummary.slice(0, 8).map(([k, v]) => <li key={k}><span className="mono-sm">{k}</span>: {v}</li>)}</ul>
              </div>
            </div>
          )}

          <section className="card stack" aria-labelledby="s1">
            <h2 className="h3" id="s1">1. What do you need?</h2>
            <div className="field">
              <label htmlFor="need">Describe it (optional)</label>
              <input id="need" className="input" value={need} onChange={(e) => setNeed(e.target.value)} placeholder="e.g. extract totals from an invoice, normalize a CSV, check our staging API" />
              <span className="help">Suggestions come from matching your words against the catalog, not from an AI model. Your text is not sent anywhere.</span>
            </div>
            {suggestions.length > 0 && (
              <div className="stack-sm" aria-live="polite">
                {suggestions.map(({ c, hits }) => (
                  <button key={c.categoryId} type="button" className="card card-link card-tight" style={{ textAlign: "left", cursor: "pointer", font: "inherit" }} onClick={() => choose(c.categoryId)}>
                    <span className="row-between"><span className="card-title">{c.displayName}</span><span className="chip mono-sm">{c.categoryId}</span></span>
                    <span className="muted small">Matched: {hits.join(", ")}</span>
                  </button>
                ))}
              </div>
            )}
            <ApiView s={cats} what="categories">
              {() => (
                <div className="field">
                  <label htmlFor="category">Category</label>
                  <select id="category" className="select" value={categoryId} onChange={(e) => choose(e.target.value)} aria-invalid={!!errors.category}>
                    <option value="">Choose a hireable category…</option>
                    {live.filter((c) => c.hireable).map((c) => (
                      <option key={c.categoryId} value={c.categoryId}>{c.displayName} ({c.categoryId}) · {c.hireableServiceVersions} service version(s)</option>
                    ))}
                  </select>
                  <span className="help">Only categories the API reports as hireable are listed. <a href={`${base}/explore`} style={{ color: "var(--emerald-300)" }}>Browse all</a></span>
                </div>
              )}
            </ApiView>
            {cat && (
              <div className="field">
                <label htmlFor="cap">Capability</label>
                <select id="cap" className="select" value={capability} onChange={(e) => setCapability(e.target.value)} aria-invalid={!!errors.capability}>
                  {cat.capabilities.map((c) => <option key={c.capabilityId} value={c.capabilityId}>{c.capabilityId}{c.description ? ` · ${c.description}` : ""}</option>)}
                </select>
              </div>
            )}
          </section>

          {categoryId && (
            <section className="card stack" aria-labelledby="s2">
              <div className="row-between">
                <h2 className="h3" id="s2">2. Inputs</h2>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => {
                  if (!jsonMode && prof) setJsonText(JSON.stringify(toJson(prof.inputSchema, input), null, 2));
                  if (jsonMode) { try { setInput(JSON.parse(jsonText)); } catch {} }
                  setJsonMode(!jsonMode);
                }}>{jsonMode ? "Use the form" : "Edit as JSON"}</button>
              </div>
              {prof ? <p className="muted small" style={{ margin: 0 }}>Generated from <span className="mono-sm">{prof.profileId}@{prof.version}</span>. The server validates the same schema again.</p> : <Notice tone="warn">No reviewed input schema for this category in this build. Use JSON.</Notice>}
              {jsonMode || !prof ? (
                <div className="field">
                  <label htmlFor="json">Input (JSON)</label>
                  <textarea id="json" className="textarea code" style={{ minHeight: 260 }} value={jsonText} onChange={(e) => setJsonText(e.target.value)} aria-invalid={!!errors.input} />
                </div>
              ) : (
                <SchemaForm schema={prof.inputSchema} value={input} onChange={setInput} errors={errors} />
              )}
            </section>
          )}

          {categoryId && (
            <section className="card stack" aria-labelledby="s3">
              <h2 className="h3" id="s3">3. Budget, data and authority</h2>
              <div className="grid-2">
                <div className="field">
                  <label htmlFor="max">Maximum total (tUSD8)</label>
                  <input id="max" className="input" inputMode="decimal" value={maxTotal} onChange={(e) => setMaxTotal(e.target.value)} aria-invalid={!!errors.maxTotal} aria-describedby="max-h" />
                  <span id="max-h" className="help">Provider, evaluator and platform fees together. Services above this are excluded.</span>
                  {errors.maxTotal && <span className="err">{errors.maxTotal}</span>}
                </div>
                <div className="field">
                  <label htmlFor="secs">Maximum duration (seconds)</label>
                  <input id="secs" className="input" inputMode="numeric" value={maxSeconds} onChange={(e) => setMaxSeconds(e.target.value)} aria-invalid={!!errors.maxSeconds} />
                  {errors.maxSeconds && <span className="err">{errors.maxSeconds}</span>}
                </div>
                <div className="field">
                  <label htmlFor="dc">Data class</label>
                  <select id="dc" className="select" value={dataClass} onChange={(e) => setDataClass(e.target.value)} aria-describedby="dc-h">
                    <option value="public">Public</option>
                    <option value="internal">Internal</option>
                    <option value="confidential">Confidential</option>
                    <option value="restricted">Restricted</option>
                  </select>
                  <span id="dc-h" className="help">Services that don't accept this class are excluded, and your workspace policy can refuse it.</span>
                </div>
                <div className="field">
                  <label htmlFor="pref">Prefer</label>
                  <select id="pref" className="select" value={preference} onChange={(e) => setPreference(e.target.value)}>
                    <option value="">Default ranking</option>
                    <option value="price">Lowest price</option>
                    <option value="reliability">Reliability</option>
                    <option value="latency">Latency</option>
                  </select>
                </div>
              </div>
              <div className="field">
                <label htmlFor="mandate">Mandate (spending authority)</label>
                <select id="mandate" className="select" value={activeMandates.some((m) => m.mandateId === mandateId) ? mandateId : ""} onChange={(e) => setMandateId(e.target.value)} aria-invalid={!!errors.mandate}>
                  <option value="">{activeMandates.length ? "Choose an active mandate…" : "No active mandate in this workspace"}</option>
                  {activeMandates.map((m) => (
                    <option key={m.id} value={m.mandateId}>{m.id} · per job {displayAmount(m.perJobCap)} · total {displayAmount(m.totalCap)} tUSD8</option>
                  ))}
                </select>
                <input aria-label="Or paste a mandate ID" className="input mono-sm" placeholder="or paste 0x… mandate ID" value={mandateId} onChange={(e) => setMandateId(e.target.value.trim().toLowerCase())} />
                <span className="help">A mandate is a capped authority on your vault. <a href={`${base}/mandates/new`} style={{ color: "var(--emerald-300)" }}>Create one</a> if you don't have it.</span>
                {errors.mandate && <span className="err">{errors.mandate}</span>}
              </div>
              {needsReviewer && (
                <fieldset className="fs-group">
                  <legend>Human review (required for this category)</legend>
                  <p className="muted small" style={{ margin: 0 }}>The reviewer's wallet becomes the evaluator of record: the job settles only on their signed verdict. Choose someone without a stake in the provider.</p>
                  <div className="field">
                    <label htmlFor="rev">Reviewer wallet</label>
                    <input id="rev" className="input mono-sm" value={reviewer} onChange={(e) => setReviewer(e.target.value.trim())} aria-invalid={!!errors.reviewer} placeholder="0x…" />
                    {errors.reviewer && <span className="err">{errors.reviewer}</span>}
                  </div>
                  <div className="field">
                    <label htmlFor="rub">Rubric</label>
                    <textarea id="rub" className="textarea" maxLength={4000} value={rubric} onChange={(e) => setRubric(e.target.value)} aria-invalid={!!errors.rubric} />
                    {errors.rubric && <span className="err">{errors.rubric}</span>}
                  </div>
                </fieldset>
              )}
            </section>
          )}

          {categoryId && (
            <section className="card stack" aria-labelledby="s4">
              <h2 className="h3" id="s4">4. Check eligibility, then request a quote</h2>
              <p className="muted small" style={{ margin: 0 }}>Checking sends your inputs to Fedora to match services; no provider sees them and nothing is reserved. Requesting a quote shares them with the chosen provider so it can sign fixed terms.</p>
              <ActionResult error={error} />
              {normalized && (
                <div className="stack" aria-live="polite">
                  <div className="muted small">Ranked by {normalized.rankedBy}.{normalized.notes.map((n) => ` ${n}`)}</div>
                  {normalized.eligible.length === 0 ? (
                    <Notice tone="warn" title="No eligible service.">No funds were reserved. Adjust the budget, data class or inputs. Fedora never substitutes a service with weaker assurance.</Notice>
                  ) : (
                    <fieldset className="fs-group">
                      <legend>Eligible services ({normalized.eligible.length})</legend>
                      <label className="checkbox"><input type="radio" name="pin" checked={pinned === ""} onChange={() => setPinned("")} /> Let Fedora pick the top-ranked service</label>
                      {normalized.eligible.map((e) => (
                        <label key={e.serviceVersionId} className="checkbox">
                          <input type="radio" name="pin" checked={pinned === e.serviceVersionId} onChange={() => setPinned(e.serviceVersionId)} />
                          <span>
                            <strong>{e.provider.name}</strong>{e.provider.firstParty ? " (first-party)" : ""} · v{e.version} · total <Amount baseUnits={e.totalBaseUnits} /> · {e.profile.id}@{e.profile.version} · {e.runtimeTier} runtime
                            <br /><span className="mono-sm muted">{e.serviceVersionId}</span>
                          </span>
                        </label>
                      ))}
                    </fieldset>
                  )}
                  {normalized.excluded.length > 0 && (
                    <details className="disclose">
                      <summary>Excluded ({normalized.excluded.length}) and why</summary>
                      <div className="disclose-body stack-sm">
                        {normalized.excluded.map((x) => <div key={x.serviceVersionId} className="small"><span className="mono-sm">{x.serviceVersionId}</span>: {x.reasons.join("; ")}</div>)}
                      </div>
                    </details>
                  )}
                </div>
              )}
              <div className="row">
                <button type="button" className="btn" onClick={() => void check()} disabled={!!busy}>{busy === "check" ? "Checking…" : "Check eligible services"}</button>
                <button type="button" className="btn btn-primary" onClick={() => void requestQuote()} disabled={!!busy || (normalized !== null && normalized.eligible.length === 0)}>{busy === "quote" ? "Requesting…" : "Request a fixed quote"}</button>
              </div>
            </section>
          )}
        </div>

        <aside className="sticky-side stack" aria-label="Request summary">
          <div className="card stack">
            <h2 className="h3">Summary</h2>
            <dl className="kv" style={{ fontSize: 13 }}>
              <dt>Category</dt><dd>{cat ? <>{cat.displayName} <StatusBadge status={cat.status.toUpperCase()} /></> : "—"}</dd>
              <dt>Capability</dt><dd className="mono-sm">{capability || "—"}</dd>
              <dt>Max total</dt><dd>{maxTotal || "—"} tUSD8</dd>
              <dt>Data class</dt><dd>{dataClass}</dd>
              <dt>Mandate</dt><dd className="mono-sm">{mandateId ? `${mandateId.slice(0, 10)}…` : "—"}</dd>
            </dl>
            <p className="muted small" style={{ margin: 0 }}>Drafts aren't saved on the server yet; keep this tab open until you request the quote.</p>
          </div>
          <TestnetNotice />
        </aside>
      </div>
    </div>
  );
}

/** B02: convert intent into a valid, purchasable task. */
export default function NewRequestPage() {
  return (
    <Suspense fallback={<div className="skeleton" style={{ height: 40 }} />}>
      <NewRequest />
    </Suspense>
  );
}

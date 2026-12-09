"use client";

import { use, useState } from "react";
import { type ArtifactList, proxiedArtifactUrl } from "@/components/app/jobs";
import { ActionResult, ApiView } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { Crumbs, KV, Notice, PageHeader } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { shortHash } from "@/lib/format";

const PREVIEW_LIMIT = 512 * 1024;
const TEXTUAL = /^(text\/|application\/(json|x-ndjson|xml|yaml|csv))/;

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** B07: one evidence file. Previews are plain text only (never rendered as HTML), and the hash is checked here. */
export default function EvidencePage({ params }: { params: Promise<{ jobId: string; name: string }> }) {
  const { jobId, name: raw } = use(params);
  const name = decodeURIComponent(raw);
  const { org, base } = useWorkspace();
  const list = useApi<ArtifactList>(`/v2/jobs/${encodeURIComponent(jobId)}/artifacts`, org);
  const [text, setText] = useState<string | null>(null);
  const [check, setCheck] = useState<"match" | "mismatch" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function fetchFile(expected: string, preview: boolean) {
    setBusy(true);
    setError(null);
    try {
      const { url } = await api<{ url: string; expiresAt: string }>(`/v2/jobs/${encodeURIComponent(jobId)}/artifacts/${encodeURIComponent(name)}/url`, { org });
      const local = proxiedArtifactUrl(url);
      if (!local) throw new Error("The API returned a download link this site can't use.");
      const res = await fetch(local, { credentials: "same-origin" });
      if (!res.ok) throw new Error(`Download failed (${res.status}). Links expire quickly; try again.`);
      const buf = await res.arrayBuffer();
      const got = await sha256Hex(buf);
      setCheck(`sha256:${got}` === expected.toLowerCase() || got === expected.toLowerCase().replace(/^sha256:/, "") ? "match" : "mismatch");
      if (preview) setText(new TextDecoder("utf-8", { fatal: false }).decode(buf));
      else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([buf], { type: "application/octet-stream" }));
        a.download = name.split("/").pop() ?? "evidence";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <Crumbs items={[{ href: `${base}/jobs`, label: "Jobs" }, { href: `${base}/jobs/${jobId}?tab=deliverables`, label: shortHash(jobId, 8, 6) }, { label: name }]} />
      <ApiView s={list} what="this file">
        {(d) => {
          const f = d.files.find((x) => x.name === name);
          if (!f) return <Notice tone="warn" title="No verified file by that name.">It may not be part of the committed delivery.</Notice>;
          const previewable = TEXTUAL.test(f.mediaType) && f.bytes <= PREVIEW_LIMIT;
          return (
            <div className="stack">
              <PageHeader title={name} sub="A file from the committed delivery. Its hash proves it is the delivered file; it does not prove the content is correct." />
              <KV rows={[
                ["Type", f.mediaType],
                ["Size", `${f.bytes.toLocaleString()} bytes`],
                ["sha256", <span key="h" className="mono-sm" style={{ wordBreak: "break-all" }}>{f.sha256}</span>],
                ["Attempt", <span key="a" className="mono-sm">{f.attemptId}</span>],
                ["Available", f.available ? "Yes" : "Deleted under retention"],
              ]} />
              {f.available && (
                <div className="row">
                  {previewable && <button type="button" className="btn" disabled={busy} onClick={() => void fetchFile(f.sha256, true)}>{busy ? "Loading…" : "Preview as text"}</button>}
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void fetchFile(f.sha256, false)}>Download and verify</button>
                </div>
              )}
              {!previewable && f.available && <p className="muted small" style={{ margin: 0 }}>No preview: only text files up to 512 KB are shown here.</p>}
              <ActionResult error={error} />
              {check === "match" && <Notice tone="ok" title="Hash verified in your browser.">The downloaded bytes match the committed sha256.</Notice>}
              {check === "mismatch" && <Notice tone="bad" title="Hash mismatch.">The downloaded bytes don't match the committed hash. Don't rely on this file; contact support with the job ID.</Notice>}
              {text !== null && <pre className="codeblock" style={{ maxHeight: 600, overflow: "auto", whiteSpace: "pre-wrap" }}>{text}</pre>}
            </div>
          );
        }}
      </ApiView>
    </div>
  );
}

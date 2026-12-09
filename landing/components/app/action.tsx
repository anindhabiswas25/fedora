"use client";

import { useState } from "react";
import { api, newIdempotencyKey } from "@/lib/api";
import { ActionResult } from "./kit";

/** One button that POSTs an action, shows its outcome, then refreshes the record. Optional confirmation. */
export function ActionButton({
  path,
  org,
  label,
  confirm,
  tone = "",
  onDone,
}: {
  path: string;
  org: string;
  label: string;
  confirm?: string;
  tone?: "" | "btn-primary" | "btn-danger";
  onDone?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <span className="stack-sm">
      <button
        type="button"
        className={`btn btn-sm ${tone}`}
        disabled={busy}
        onClick={async () => {
          if (confirm && !window.confirm(confirm)) return;
          setBusy(true);
          setError(null);
          try {
            await api(path, { method: "POST", org, body: {}, idempotencyKey: newIdempotencyKey() });
            onDone?.();
          } catch (e) {
            setError(e);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Working…" : label}
      </button>
      <ActionResult error={error} />
    </span>
  );
}

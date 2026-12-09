"use client";

import { type ReactNode, useState } from "react";
import { useApi } from "@/lib/api";
import type { Page } from "./hooks";
import { ApiView } from "./kit";

/**
 * One page of a cursor-paged API list, with next and first-page controls. The cursor lives in component
 * state, so changing the base path (a filter) starts again from the first page.
 */
export function PagedList<T>({
  path,
  org,
  what,
  empty,
  pollMs,
  children,
}: {
  path: string;
  org: string;
  what: string;
  empty: ReactNode;
  pollMs?: number;
  children: (rows: T[], reload: () => void) => ReactNode;
}) {
  const [cursor, setCursor] = useState<{ base: string; c: string } | null>(null);
  const c = cursor?.base === path ? cursor.c : "";
  const sep = path.includes("?") ? "&" : "?";
  const s = useApi<Page<T>>(`${path}${c ? `${sep}cursor=${encodeURIComponent(c)}` : ""}`, org, pollMs);
  return (
    <ApiView s={s} what={what} isEmpty={(d) => d.data.length === 0 && !c} empty={empty}>
      {(d) => (
        <>
          {children(d.data, s.reload)}
          {(c || d.nextCursor) && (
            <div className="row" style={{ marginTop: 16 }}>
              {c && <button type="button" className="btn" onClick={() => setCursor(null)}>First page</button>}
              {d.nextCursor && <button type="button" className="btn" onClick={() => setCursor({ base: path, c: d.nextCursor ?? "" })}>Next page</button>}
            </div>
          )}
        </>
      )}
    </ApiView>
  );
}

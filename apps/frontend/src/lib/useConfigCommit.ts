import { useEffect, useRef, useState } from "react";
import { api } from "../api/client.js";

export type CommitMode = "save" | "apply";

/** What the bar says after a plain save, until it times out or the user edits again. */
export interface SavedNotice {
  /** False when the miner was not running, so its next start reads the file anyway. */
  awaitingRestart: boolean;
}

/** Long enough to read twice; the sidebar keeps the lasting reminder. */
export const SAVED_NOTICE_MS = 6000;

/**
 * Commits a config draft from a screen with a PendingBar.
 *
 * "save" writes config.json and leaves the miner alone, so several edits
 * can be collected before one restart; "apply" writes and restarts. Both
 * stage the draft with PUT first, because that is what the routes write.
 */
export function useConfigCommit<T>({ onCommitted, onError }: {
  onCommitted: (config: T) => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState<CommitMode | null>(null);
  const [saved, setSaved] = useState<SavedNotice | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
  }, []);

  const commit = async (draft: T, mode: CommitMode) => {
    setBusy(mode);
    if (timer.current !== null) clearTimeout(timer.current);
    setSaved(null);
    try {
      await api.put("/api/config", draft);
      const result = await api.post<{ awaitingRestart?: boolean }>(`/api/config/${mode}`);
      onCommitted(draft);
      if (mode === "save") {
        setSaved({ awaitingRestart: result?.awaitingRestart !== false });
        timer.current = setTimeout(() => setSaved(null), SAVED_NOTICE_MS);
      }
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  return { busy, saved, commit };
}

import { Affix, Button, Group, Paper, Text, Transition } from "@mantine/core";
import { IconAlertTriangle, IconCircleCheck } from "@tabler/icons-react";
import type { CommitMode, SavedNotice } from "../lib/useConfigCommit.js";

/**
 * Unsaved edits on a config screen, with the two ways to commit them:
 * Save writes config.json and leaves the miner running on the old config
 * until it next restarts, Save & Restart applies them now.
 *
 * After a plain Save it briefly confirms what happened instead, while
 * nothing new is unsaved -- an edit made meanwhile takes the bar back.
 */
export function PendingBar({ count, onSave, onApply, busy = null, saved = null }: {
  count: number;
  onSave: () => void;
  onApply: () => void;
  /** Which commit is in flight, so only that button spins. */
  busy?: CommitMode | null;
  saved?: SavedNotice | null;
}) {
  const showSaved = count === 0 && saved !== null;
  return (
    <Affix position={{ bottom: 24, left: 0, right: 0 }} style={{ pointerEvents: "none" }}>
      {/* `mounted` rather than an early return, so the bar animates out
          as well as in. It is still absent from the DOM when idle. */}
      <Transition transition="slide-up" mounted={count > 0 || showSaved} duration={180}>
        {(styles) => (
          <Group justify="center" style={styles}>
            <Paper
              withBorder
              radius="xl"
              px="lg"
              py="sm"
              shadow="lg"
              data-testid={showSaved ? "saved-notice" : "pending-bar"}
              style={{ pointerEvents: "auto", background: "var(--tw-surface-alt)" }}
            >
              {showSaved ? (
                <Group gap="sm" wrap="nowrap" role="status">
                  <IconCircleCheck size={18} stroke={1.7} color="var(--tw-success)" />
                  <Text size="sm">
                    {saved.awaitingRestart
                      ? "Saved — takes effect after the next miner restart"
                      : "Saved — the miner uses it when it starts"}
                  </Text>
                </Group>
              ) : (
                <Group gap="md" wrap="nowrap">
                  <IconAlertTriangle size={18} stroke={1.7} color="var(--tw-warn)" />
                  <Text size="sm">
                    {count} unsaved change{count === 1 ? "" : "s"}
                  </Text>
                  <Group gap="xs" wrap="nowrap">
                    <Button
                      variant="default"
                      radius="xl"
                      loading={busy === "save"}
                      disabled={busy === "apply"}
                      onClick={onSave}
                    >
                      Save
                    </Button>
                    <Button
                      radius="xl"
                      loading={busy === "apply"}
                      disabled={busy === "save"}
                      onClick={onApply}
                    >
                      Save &amp; Restart
                    </Button>
                  </Group>
                </Group>
              )}
            </Paper>
          </Group>
        )}
      </Transition>
    </Affix>
  );
}

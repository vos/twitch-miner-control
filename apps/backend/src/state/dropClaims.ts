import type { EventEmitter } from "node:events";
import type { DropClaim, History } from "../db/history.js";
import { NOTIFY_KIND } from "../notify/catalogue.js";
import type { Notifier } from "../notify/notifier.js";
import type { ResolvedCampaign, ResolvedDrop } from "./dropState.js";

/**
 * How long after a claim attempt to reread the inventory. The miner's event
 * goes out before its request, and Twitch needs a moment to record the claim.
 */
export const CLAIM_VERIFY_DELAY_MS = 15_000;

/**
 * Stores the claims Twitch reports and announces the new ones.
 *
 * The first sync of a fresh store takes in every reward ever earned, none
 * of which is news.
 */
export function syncClaims(
  deps: { history: Pick<History, "hasClaims" | "recordClaims">; notifier: Pick<Notifier, "publish"> },
  claims: readonly DropClaim[],
): void {
  const backlog = !deps.history.hasClaims();
  const fresh = deps.history.recordClaims(claims);
  if (backlog) return;
  for (const claim of fresh) {
    deps.notifier.publish({
      kind: NOTIFY_KIND.DROP_CLAIMED, title: "Drop claimed", body: claim.name, link: "/?open=drops",
    });
  }
}

/** Rereads the inventory after a claim attempt, which is what settles it. */
export function verifyClaimAttempts(deps: {
  stateService: Pick<EventEmitter, "on">;
  inventory: { refresh(): Promise<unknown> };
}): void {
  let timer: NodeJS.Timeout | null = null;
  deps.stateService.on("event", (row: { type: string }) => {
    if (row.type !== "DROP_CLAIM" || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      void deps.inventory.refresh();
    }, CLAIM_VERIFY_DELAY_MS);
  });
}

export interface TimedCampaign extends Omit<ResolvedCampaign, "drops"> {
  drops: (ResolvedDrop & { claimedAt: number | null })[];
  /** When the latest of its claimed drops was claimed. */
  lastClaimAt: number | null;
}

/**
 * Adds when each drop was claimed, joined as campaigns are served rather
 * than stored in the history's snapshots.
 *
 * A claim names its reward, not its drop, so a reward that two claimed
 * drops share dates neither of them; it still counts for the campaign.
 * Only claimed drops are matched: a sub reward earned later says nothing
 * about when watching finished the campaign.
 */
export function withClaimTimes(
  campaigns: readonly ResolvedCampaign[],
  claims: readonly DropClaim[],
): TimedCampaign[] {
  return campaigns.map((campaign) => {
    const own = claims.filter((c) => c.campaignId === campaign.id);
    const claimed = campaign.drops.filter((d) => d.status === "claimed");
    const awarding = (name: string) =>
      claimed.filter((d) => d.benefits.some((b) => b.name === name));
    return {
      ...campaign,
      drops: campaign.drops.map((drop) => ({
        ...drop,
        claimedAt: latest(own.filter((c) => {
          const from = awarding(c.name);
          return from.length === 1 && from[0] === drop;
        })),
      })),
      lastClaimAt: latest(own.filter((c) => awarding(c.name).length > 0)),
    };
  });
}

const latest = (claims: readonly DropClaim[]): number | null =>
  claims.length === 0 ? null : Math.max(...claims.map((c) => c.earnedAt));

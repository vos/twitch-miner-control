"""The simulated Twitch the demo's scripts share.

`world.json` is written once by apps/backend/src/demo/seed.ts, and holds what
Twitch would answer at the moment the demo starts. `live.json` holds what the
demo's miner has earned since. Both are in the data folder, which is every
script's working directory.

Standard library only: the demo also runs where the miner's own dependencies
are not installed.
"""
import json
import os
import time

_LIVE = "live.json"


def now_ms() -> int:
    """The demo's clock, which screenshots hold at a fixed date."""
    return int(os.environ.get("DEMO_FROZEN_AT_MS") or time.time() * 1000)


class World:
    def __init__(self):
        with open("world.json", encoding="utf-8") as fh:
            data = json.load(fh)
        self.account = data["account"]
        self.streamers = data["streamers"]
        self.watching = data["watching"]
        self.gift_subs = data["giftSubs"]
        self.links = data["links"]
        self.directory = data["directory"]
        self.campaigns = {c["id"]: c for c in data["campaigns"]}
        self._progress = data["progress"]
        self._claims = data["claims"]
        self._live = {"points": {}, "progress": {}, "claims": []}
        self.reload()

    def reload(self) -> None:
        try:
            with open(_LIVE, encoding="utf-8") as fh:
                self._live = json.load(fh)
        except FileNotFoundError:
            pass

    def save(self) -> None:
        """Only the miner calls this. Replaced whole, so a reader never sees half."""
        with open(_LIVE + ".tmp", "w", encoding="utf-8") as fh:
            json.dump(self._live, fh)
        os.replace(_LIVE + ".tmp", _LIVE)

    def points(self, login: str) -> int:
        return self._live["points"].get(login, self.streamers[login]["points"])

    def earn(self, login: str, amount: int) -> int:
        self._live["points"][login] = self.points(login) + amount
        return self._live["points"][login]

    def minutes(self, campaign_id: str) -> int:
        return self._live["progress"].get(campaign_id, self._progress.get(campaign_id, 0))

    def watch_minute(self, campaign_id: str) -> None:
        self._live["progress"][campaign_id] = self.minutes(campaign_id) + 1

    def claim(self, campaign_id: str, drop: dict) -> None:
        self._live["claims"].append({
            "id": f"demo-claim-{drop['id']}", "name": drop["benefits"][0]["name"],
            "campaignId": campaign_id, "earnedAt": now_ms(),
        })

    def claims(self) -> list[dict]:
        return self._claims + self._live["claims"]

    def link(self, campaign_id: str) -> dict:
        return self.links.get(campaign_id, {"linked": True, "required": False, "url": None})

    def drops(self, campaign_id: str) -> list[dict]:
        """A campaign's drops that watching earns, with this account's progress."""
        minutes = self.minutes(campaign_id)
        linked = self.link(campaign_id)["linked"]
        return [
            {**drop, "minutes": min(minutes, drop["requiredMinutes"]),
             "claimed": linked and minutes >= drop["requiredMinutes"]}
            for drop in self.campaigns[campaign_id]["drops"]
            if drop["requiredSubs"] == 0 and drop["requiredMinutes"] > 0
        ]

    def next_drop(self, login: str, allow_unlinked: bool = False) -> tuple[dict, dict] | None:
        """The nearest unclaimed drop on a channel, as (campaign, drop)."""
        found = []
        for campaign_id in self.streamers[login]["campaignIds"]:
            campaign, link = self.campaigns[campaign_id], self.link(campaign_id)
            if not campaign["startsAt"] <= now_ms() < campaign["endsAt"]:
                continue
            if link["required"] and not link["linked"] and not allow_unlinked:
                continue
            found += [(campaign, d) for d in self.drops(campaign_id) if not d["claimed"]]
        return min(found, key=lambda f: f[1]["requiredMinutes"] - f[1]["minutes"], default=None)

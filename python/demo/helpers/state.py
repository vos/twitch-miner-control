"""The demo's stand-in for python/helpers/state.py: same protocol, no Twitch."""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from world import World


def _state(world: World, username: str) -> dict:
    known = world.streamers.get(username.lower())
    live = known["live"] if known else None
    return {
        "username": username,
        "channelId": known["channelId"] if known else None,
        "displayName": known["displayName"] if known else None,
        "points": world.points(username.lower()) if known else None,
        "isOnline": live is not None if known else None,
        "pointsEnabled": True if known else None,
        "streamId": live["streamId"] if live else None,
        "streamStartedAt": live["startedAt"] if live else None,
        "multiplier": known["multiplier"] if known else None,
        "claimPending": False,
        "goal": known["goal"] if known else None,
    }


def _profile(world: World, username: str) -> dict:
    known = world.streamers.get(username.lower())
    if known is None:
        return {"avatarUrl": None, "game": None, "title": None, "viewers": None}
    return {"avatarUrl": known["avatarUrl"], "game": known["game"], "title": known["title"],
            "viewers": known["viewers"] if known["live"] else None}


def _drop(world: World, username: str, allow_unlinked: bool) -> dict | None:
    login = username.lower()
    found = world.next_drop(login, allow_unlinked) if login in world.streamers else None
    if found is None:
        return None
    campaign, drop = found
    link = world.link(campaign["id"])
    return {
        "id": drop["id"], "name": drop["name"],
        "minutes": drop["minutes"], "required": drop["requiredMinutes"],
        "claimable": drop["minutes"] >= drop["requiredMinutes"],
        "linked": link["linked"], "linkRequired": link["required"] and not link["linked"],
        "linkUrl": link["url"],
        "benefits": [b["name"] for b in drop["benefits"]],
        "endsAt": campaign["endsAt"],
    }


def _inventory(world: World) -> dict:
    progress = {}
    for campaign_id in world.campaigns:
        drops = world.drops(campaign_id)
        # Twitch lists campaigns in progress only: neither untouched nor finished.
        if world.minutes(campaign_id) == 0 or all(d["claimed"] for d in drops):
            continue
        progress[campaign_id] = {
            d["id"]: {"minutes": d["minutes"], "claimed": d["claimed"], "instanceId": None,
                      "preconditionsMet": True}
            for d in drops
        }
    earned: dict = {}
    for claim in world.claims():
        earned.setdefault(claim["campaignId"], []).append(claim["name"])
    return {"inventory": progress, "links": world.links, "earned": earned,
            "claims": world.claims()}


def _answer(world: World, req: dict) -> dict:
    op = req.get("op")
    if op == "ping":
        return {"pong": True}
    if op == "check_login":
        return {"loggedIn": True}
    if op == "lookup":
        known = world.streamers.get(req["username"].lower())
        return {"username": req["username"], "channelId": known["channelId"] if known else "",
                "exists": known is not None}
    if op == "followers":
        return {"followers": list(world.streamers)}
    if op == "state":
        return {"streamers": [_state(world, u) for u in req["streamers"]]}
    if op == "profiles":
        return {"profiles": {u: _profile(world, u) for u in req["streamers"]}}
    if op == "drops":
        allowed = set(req.get("allowUnlinked") or [])
        return {"drops": {u: _drop(world, u, u in allowed) for u in req["streamers"]}}
    if op == "inventory":
        return _inventory(world)
    if op == "gift_subs":
        return {"giftSubs": world.gift_subs}
    if op == "directory":
        return {"channels": world.directory.get(req["slug"], [])[:req.get("limit", 30)]}
    if op == "channel_campaigns":
        by_channel = {s["channelId"]: s["campaignIds"] for s in world.streamers.values()}
        return {"campaigns": {c: by_channel.get(c, []) for c in req["channelIds"]}}
    raise LookupError(f"unknown op: {op}")


def main() -> None:
    world = World()
    for line in sys.stdin:
        if not line.strip():
            continue
        req = json.loads(line)
        world.reload()
        try:
            response = {"id": req.get("id"), "ok": True, "data": _answer(world, req)}
        except LookupError as exc:
            response = {"id": req.get("id"), "ok": False, "error": str(exc), "code": "BAD_REQUEST"}
        print(json.dumps(response), flush=True)


if __name__ == "__main__":
    main()

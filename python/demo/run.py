"""The demo's stand-in for python/run.py: a miner that only pretends.

Rings the backend's doorbell with the events the real miner sends (see
python/helpers/doorbell.py) and logs in its console format. Everything it
earns goes to live.json, where the stand-in for state.py finds it.

One tick is one watched minute, played faster than real time so something
visibly happens. With DEMO_FROZEN_AT_MS it keeps running without any activity.
"""
import datetime
import json
import os
import signal
import sys
import time
import urllib.request

from world import World, now_ms

TICK_SECONDS = float(os.environ.get("DEMO_TICK_SECONDS") or 10)
WATCH_SLOTS = 2

# Never through a proxy: the doorbell is on this machine.
_http = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def log(message: str) -> None:
    stamp = datetime.datetime.fromtimestamp(now_ms() / 1000).strftime("%d/%m/%y %H:%M:%S")
    print(f"{stamp} - INFO - {message}", flush=True)


def ring(event: str, message: str, streamer: str | None = None, **facts) -> None:
    log(message)
    payload = {"event": event, "ts": now_ms() / 1000, "message": message, "streamer": streamer,
               "earned": None, "balance": None, **facts}
    request = urllib.request.Request(
        os.environ["DOORBELL_URL"], data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json",
                 "X-Doorbell-Token": os.environ["DOORBELL_TOKEN"]})
    try:
        _http.open(request, timeout=5).close()
    except OSError as exc:
        log(f"doorbell delivery failed: {exc}")


def roster(world: World) -> list[str]:
    """The enabled channels from the config, in order, that the demo knows."""
    path = os.environ.get("MINER_CONFIG", "config.json")
    if not os.path.exists(path):
        return list(world.streamers)
    with open(path, encoding="utf-8") as fh:
        config = json.load(fh)
    logins = [s["username"].lower() for s in config["streamers"] if s["enabled"]]
    return [login for login in logins if login in world.streamers]


def pick_slots(world: World, logins: list[str]) -> list[str]:
    live = [login for login in logins if world.streamers[login]["live"]]
    live.sort(key=lambda login: (login not in world.watching, world.next_drop(login) is None))
    return live[:WATCH_SLOTS]


def label(world: World, login: str) -> str:
    points = world.points(login)
    shown = str(points) if points < 1000 else f"{points / 1000:.2f}".rstrip("0").rstrip(".") + "k"
    return f"{world.streamers[login]['displayName']} ({shown} points)"


def gain(world: World, event: str, login: str, amount: int) -> None:
    balance = world.earn(login, amount)
    # Saved first: the ring can make the backend ask for this balance at once.
    world.save()
    ring(event, f"🚀  +{amount} → {label(world, login)}", login, earned=amount, balance=balance)


def progress_drop(world: World, login: str) -> None:
    found = world.next_drop(login)
    if found is None:
        return
    campaign, drop = found
    world.watch_minute(campaign["id"])
    minutes = drop["minutes"] + 1
    facts = {"id": drop["id"], "name": drop["name"], "minutes": minutes,
             "required": drop["requiredMinutes"], "endsAt": campaign["endsAt"],
             "benefits": [b["name"] for b in drop["benefits"]]}
    figures = f"\"{drop['name']}\" {minutes}/{drop['requiredMinutes']}"
    done = minutes >= drop["requiredMinutes"]
    if done:
        world.claim(campaign["id"], drop)
    world.save()
    ring("DROP_STATUS", f"📦  Drop progress for {figures}", login, drop=facts)
    if done:
        ring("DROP_CLAIM", f"📦  Claiming drop {figures}", drop=facts)


def tick(world: World, slots: list[str], count: int) -> None:
    login = slots[count % len(slots)]
    gain(world, "GAIN_FOR_WATCH", login, world.streamers[login]["gain"])
    if count % 6 == 5:
        ring("BONUS_CLAIM", f"🎁  Claiming the bonus for {label(world, login)}!", login)
        gain(world, "GAIN_FOR_CLAIM", login, 5 * world.streamers[login]["gain"])
    for watched in slots:
        progress_drop(world, watched)


def main() -> None:
    for number in (signal.SIGTERM, signal.SIGINT):
        signal.signal(number, lambda *_: sys.exit(0))
    world = World()
    logins = roster(world)
    log(f"Demo miner: simulated activity for {world.account}, nothing here reaches Twitch")
    log(f"Loading data for {len(logins)} streamers. Please wait...")
    for login in logins:
        log(f"{'🥳' if world.streamers[login]['live'] else '😴'}  {label(world, login)} is "
            f"{'Online' if world.streamers[login]['live'] else 'Offline'}!")
    slots = pick_slots(world, logins)
    names = ", ".join(label(world, s) for s in slots) or "nobody"
    ring("CHANGING_WATCH_SLOTS", f"👀  Changing watch slots: Adding {names}.", watching=slots)
    count = 0
    while True:
        time.sleep(TICK_SECONDS)
        if slots and not os.environ.get("DEMO_FROZEN_AT_MS"):
            tick(world, slots, count)
            count += 1


if __name__ == "__main__":
    main()

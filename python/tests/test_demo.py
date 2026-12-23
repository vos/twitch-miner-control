"""The demo's stand-ins, run as scripts the way the backend spawns them."""
import ast
import http.server
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

PYTHON = Path(__file__).resolve().parents[1]
DEMO = PYTHON / "demo"
CAMPAIGN = {
    "id": "camp-1", "name": "Campaign", "startsAt": 0, "endsAt": 4_000_000_000_000,
    "game": {"id": "1", "slug": "game", "displayName": "Game", "boxArtUrl": None},
    "drops": [
        {"id": f"drop-{m}", "name": f"Drop {m}", "requiredMinutes": m, "requiredSubs": subs,
         "benefits": [{"name": f"Reward {m}", "imageUrl": None}]}
        for m, subs in ((30, 0), (60, 0), (0, 1))
    ],
}
FINISHED = {**CAMPAIGN, "id": "camp-2", "drops": [
    {**CAMPAIGN["drops"][0], "id": "other-30", "benefits": [{"name": "Other", "imageUrl": None}]}]}


def streamer(name, live, **extra):
    return {
        "channelId": f"id-{name}", "displayName": name.title(), "avatarUrl": "data:,",
        "points": 1000, "live": {"streamId": "s1", "startedAt": 1} if live else None,
        "multiplier": None, "goal": None, "game": "Game", "title": "Title", "viewers": 12,
        "campaignIds": ["camp-1"], "gain": 10, **extra,
    }


@pytest.fixture
def world_dir(tmp_path):
    (tmp_path / "world.json").write_text(json.dumps({
        "account": "demo_account",
        "streamers": {"demo_one": streamer("demo_one", True), "demo_two": streamer("demo_two", False)},
        "watching": ["demo_one"],
        "giftSubs": [],
        "campaigns": [CAMPAIGN, FINISHED],
        "progress": {"camp-1": 40, "camp-2": 30},
        "links": {"camp-1": {"linked": True, "required": False, "url": None}},
        "claims": [{"id": "c1", "name": "Reward 30", "campaignId": "camp-1", "earnedAt": 5},
                   {"id": "c2", "name": "Other", "campaignId": "camp-2", "earnedAt": 6}],
        "directory": {"game": [{"login": "demo_one", "channelId": "id-demo_one", "viewers": 12}]},
    }))
    return tmp_path


def ask(world_dir, *requests):
    lines = "".join(json.dumps({"id": i, **r}) + "\n" for i, r in enumerate(requests))
    done = subprocess.run([sys.executable, str(DEMO / "helpers" / "state.py")], input=lines,
                          capture_output=True, text=True, cwd=world_dir, timeout=20, check=True)
    answers = [json.loads(line) for line in done.stdout.splitlines()]
    assert [a["id"] for a in answers] == list(range(len(requests)))
    return answers


ARGS = {
    "lookup": {"username": "demo_one"},
    "state": {"streamers": ["demo_one"]},
    "profiles": {"streamers": ["demo_one"]},
    "drops": {"streamers": {"demo_one": "id-demo_one"}},
    "inventory": {"channelIds": []},
    "directory": {"slug": "game"},
    "channel_campaigns": {"channelIds": ["id-demo_one"]},
}


def test_answers_every_op_the_real_helper_has(world_dir):
    ops = re.findall(r'op == "(\w+)"', (PYTHON / "helpers" / "state.py").read_text())
    assert "inventory" in ops
    answers = ask(world_dir, *({"op": op, **ARGS.get(op, {})} for op in ops))
    assert {op: a["ok"] for op, a in zip(ops, answers)} == dict.fromkeys(ops, True)


def test_refuses_an_unknown_op(world_dir):
    [answer] = ask(world_dir, {"op": "nonsense"})
    assert answer["ok"] is False and answer["code"] == "BAD_REQUEST"


def test_state_row_has_the_real_keys(world_dir):
    [answer] = ask(world_dir, {"op": "state", "streamers": ["demo_one", "demo_two", "Stranger"]})
    live, offline, unknown = answer["data"]["streamers"]
    assert set(live) == {"username", "channelId", "displayName", "points", "isOnline",
                         "pointsEnabled", "streamId", "streamStartedAt", "multiplier",
                         "claimPending", "goal"}
    assert live["isOnline"] is True and live["streamStartedAt"] == 1
    assert offline["isOnline"] is False and offline["streamId"] is None
    assert unknown["username"] == "Stranger" and unknown["channelId"] is None


def test_unknown_streamer_does_not_exist(world_dir):
    [answer] = ask(world_dir, {"op": "lookup", "username": "nobody_here"})
    assert answer["data"] == {"username": "nobody_here", "channelId": "", "exists": False}


def test_next_drop_is_the_nearest_unclaimed_one(world_dir):
    [answer] = ask(world_dir, {"op": "drops", "streamers": {"demo_one": "id-demo_one"}})
    drop = answer["data"]["drops"]["demo_one"]
    assert (drop["id"], drop["minutes"], drop["required"]) == ("drop-60", 40, 60)
    assert set(drop) == {"id", "name", "minutes", "required", "claimable", "linked",
                         "linkRequired", "linkUrl", "benefits", "endsAt"}


def test_finished_campaign_leaves_the_inventory_but_stays_earned(world_dir):
    [answer] = ask(world_dir, {"op": "inventory"})
    data = answer["data"]
    assert set(data) == {"inventory", "links", "earned", "claims"}
    assert list(data["inventory"]) == ["camp-1"]
    assert data["inventory"]["camp-1"]["drop-30"]["claimed"] is True
    assert data["inventory"]["camp-1"]["drop-60"]["claimed"] is False
    assert data["earned"] == {"camp-1": ["Reward 30"], "camp-2": ["Other"]}


@pytest.fixture
def doorbell():
    rings = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            rings.append({"token": self.headers["X-Doorbell-Token"], **json.loads(body)})
            self.send_response(204)
            self.end_headers()

        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}/internal/doorbell", rings
    server.shutdown()


def run_miner(world_dir, doorbell, until, timeout=15, **env):
    """Runs the miner until `until(rings)` holds, then stops it with SIGTERM."""
    url, rings = doorbell
    child = subprocess.Popen(
        [sys.executable, str(DEMO / "run.py")], cwd=world_dir, text=True,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        env={**os.environ, "DOORBELL_URL": url, "DOORBELL_TOKEN": "secret",
             "DEMO_TICK_SECONDS": "0.02", **env})
    deadline = time.monotonic() + timeout
    while not until(rings) and child.poll() is None and time.monotonic() < deadline:
        time.sleep(0.01)
    child.send_signal(signal.SIGTERM)  # a no-op on one that already died
    output, _ = child.communicate(timeout=5)
    assert until(rings), (rings, output)
    return output


def rang(event):
    return lambda rings: any(r["event"] == event for r in rings)


def test_miner_gain_shows_in_the_next_state(world_dir, doorbell):
    output = run_miner(world_dir, doorbell, rang("GAIN_FOR_WATCH"))
    rings = doorbell[1]
    assert rings[0]["event"] == "CHANGING_WATCH_SLOTS" and rings[0]["watching"] == ["demo_one"]
    assert {r["token"] for r in rings} == {"secret"}
    balance = [r["balance"] for r in rings if r["balance"] is not None][-1]
    [answer] = ask(world_dir, {"op": "state", "streamers": ["demo_one"]})
    assert answer["data"]["streamers"][0]["points"] == balance > 1000
    # The Logs page reads the level out of the line.
    assert " - INFO - " in output


def test_miner_claims_a_drop_once_its_minutes_are_in(world_dir, doorbell):
    run_miner(world_dir, doorbell, rang("DROP_CLAIM"))
    claim = next(r for r in doorbell[1] if r["event"] == "DROP_CLAIM")
    assert claim["drop"]["id"] == "drop-60"
    [answer] = ask(world_dir, {"op": "inventory"})
    assert "Reward 60" in answer["data"]["earned"]["camp-1"]


def test_miner_with_a_frozen_clock_only_announces_its_watch_slots(world_dir, doorbell):
    started = time.monotonic()
    run_miner(world_dir, doorbell, lambda r: r and time.monotonic() - started > 1,
              DEMO_FROZEN_AT_MS="1797000000000")
    assert doorbell[1][0]["ts"] == 1_797_000_000
    assert [r["event"] for r in doorbell[1]] == ["CHANGING_WATCH_SLOTS"]


def test_login_walks_through_the_device_code(world_dir):
    done = subprocess.run([sys.executable, str(DEMO / "helpers" / "login.py")], cwd=world_dir,
                          capture_output=True, text=True, timeout=10, check=True,
                          env={**os.environ, "DEMO_TICK_SECONDS": "0.01"})
    frames = [json.loads(line) for line in done.stdout.splitlines()]
    assert [f["stage"] for f in frames] == ["code", "ok"]
    assert frames[0]["userCode"] == "DEMO-CODE"


def test_scripts_use_only_the_standard_library():
    scripts = list(DEMO.rglob("*.py"))
    assert len(scripts) == 4
    for path in scripts:
        for node in ast.walk(ast.parse(path.read_text())):
            names = ([a.name for a in node.names] if isinstance(node, ast.Import)
                     else [node.module] if isinstance(node, ast.ImportFrom) else [])
            for name in names:
                assert name.split(".")[0] in sys.stdlib_module_names | {"world"}, f"{path}: {name}"

"""The demo's stand-in for python/helpers/login.py: a code that always works."""
import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from world import World, now_ms

if __name__ == "__main__":
    print(json.dumps({
        "stage": "code", "userCode": "DEMO-CODE",
        "verificationUri": "https://www.twitch.tv/activate",
        "expiresAt": now_ms() + 1_800_000,
    }), flush=True)
    time.sleep(float(os.environ.get("DEMO_TICK_SECONDS") or 5))
    print(json.dumps({"stage": "ok", "username": World().account}), flush=True)

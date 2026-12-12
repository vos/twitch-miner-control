import datetime
import io
import json
import os
import pathlib
import subprocess
import sys
from types import SimpleNamespace

import pytest
import requests

from TwitchChannelPointsMiner.JsonParser import InvalidJsonShapeError
from TwitchChannelPointsMiner.classes.gql.Errors import RetryError

from helpers._session import _configure_settings
from helpers.state import Handler, serve


@pytest.fixture(autouse=True)
def _miner_settings():
    """What build_session does first: the queries a Handler prepares are
    redacted for the log through Settings.logger."""
    _configure_settings()


def points_response(balance, channel_id="42", enabled=True, multipliers=(),
                    claim=None, goals=()):
    """Mirrors the shape upstream's parser produces.

    multipliers/available_claim/goals are all on the response _one already
    fetches -- see Parser.community_points_parser -- so the fixture has to
    carry them for the handler to be tested against anything real.
    """
    return SimpleNamespace(
        community=SimpleNamespace(
            display_name="Alpha",
            channel=SimpleNamespace(
                id=channel_id,
                edge=SimpleNamespace(
                    community_points=SimpleNamespace(
                        balance=balance,
                        active_multipliers=[
                            SimpleNamespace(factor=f) for f in multipliers
                        ],
                        available_claim=(
                            SimpleNamespace(id=claim) if claim is not None else None
                        ),
                    )
                ),
                community_points_settings=SimpleNamespace(
                    is_enabled=enabled, goals=list(goals)
                ),
            ),
        )
    )


def goal(title="New emotes", contributed=3000, needed=10000, status="STARTED",
         in_stock=True):
    return SimpleNamespace(
        title=title,
        points_contributed=contributed,
        amount_needed=needed,
        status=status,
        is_in_stock=in_stock,
    )


class FakeGQL:
    def __init__(self, balances=None, live=None, follows=None, avatars=None,
                 stream_id="s1", started_at=None, stream_info=None):
        self.balances = balances or {}
        self.live = live or {}
        self.follows = follows or []
        self.avatars = avatars or {}
        self.stream_info = stream_info or {}
        self.stream_id = stream_id
        self.started_at = started_at or datetime.datetime(
            2026, 9, 6, 8, 15, tzinfo=datetime.timezone.utc
        )

    def video_player_stream_info_overlay_channel(self, username):
        value = self.avatars.get(username)
        if isinstance(value, Exception):
            raise value
        # The real response carries the broadcast settings and the live
        # stream alongside the picture -- this one call is where category,
        # title and viewer count all come from.
        info = self.stream_info.get(username, {})
        stream = (
            SimpleNamespace(viewers_count=info["viewers"])
            if "viewers" in info
            else None
        )
        return SimpleNamespace(user=SimpleNamespace(
            profile_image_url=value,
            broadcast_settings=SimpleNamespace(
                title=info.get("title"),
                game=(
                    SimpleNamespace(display_name=info["game"])
                    if info.get("game") is not None
                    else None
                ),
            ),
            stream=stream,
        ))

    def get_channel_points_context(self, username):
        if username not in self.balances:
            return SimpleNamespace(community=None)
        return points_response(self.balances[username])

    def with_is_stream_live_query(self, channel_id):
        # created_at is what upstream's parser produces: a timezone-aware
        # datetime, not a string. state.py must convert it, since datetime
        # is not JSON serialisable.
        stream = (
            SimpleNamespace(id=self.stream_id, created_at=self.started_at)
            if self.live.get(channel_id)
            else None
        )
        return SimpleNamespace(user=SimpleNamespace(id=channel_id, stream=stream))

    def get_id_from_login(self, username):
        return SimpleNamespace(id="42" if username == "alpha" else "")

    def channel_follows(self, limit=100, order=None):
        return self.follows


def _one(h, username):
    return h._state([username])[0]


def handler(**kw):
    session = SimpleNamespace(
        gql=FakeGQL(**kw), reload_cookies=lambda: True, is_logged_in=lambda: True
    )
    return Handler(session)


def test_state_returns_exact_integer_balance():
    h = handler(balances={"alpha": 123456}, live={"42": True})
    out = h.handle({"id": 1, "op": "state", "streamers": ["alpha"]})
    assert out["ok"] is True
    assert out["data"]["streamers"][0] == {
        "username": "alpha",
        "channelId": "42",
        "displayName": "Alpha",
        "points": 123456,
        "isOnline": True,
        "pointsEnabled": True,
        "streamId": "s1",
        "streamStartedAt": 1788682500000,
        "multiplier": None,
        "claimPending": False,
        "goal": None,
    }


def test_offline_streamer_reported_as_not_online():
    h = handler(balances={"alpha": 10}, live={"42": False})
    out = h.handle({"id": 1, "op": "state", "streamers": ["alpha"]})
    assert out["data"]["streamers"][0]["isOnline"] is False


def test_unknown_streamer_yields_null_points_not_zero():
    """Zero would be indistinguishable from a real empty balance."""
    h = handler(balances={})
    out = h.handle({"id": 1, "op": "state", "streamers": ["ghost"]})
    assert out["data"]["streamers"][0]["points"] is None


def test_one_failing_streamer_does_not_fail_the_whole_batch():
    class Exploding(FakeGQL):
        def get_channel_points_context(self, username):
            if username == "bad":
                raise RuntimeError("gql exploded")
            return super().get_channel_points_context(username)

    session = SimpleNamespace(
        gql=Exploding(balances={"alpha": 5}, live={"42": True}),
        reload_cookies=lambda: True,
        is_logged_in=lambda: True,
    )
    out = Handler(session).handle(
        {"id": 1, "op": "state", "streamers": ["alpha", "bad"]}
    )
    assert out["ok"] is True
    names = {s["username"]: s for s in out["data"]["streamers"]}
    assert names["alpha"]["points"] == 5
    assert names["bad"]["error"] == "gql exploded"


def test_lookup_resolves_a_real_username():
    h = handler()
    assert h.handle({"id": 1, "op": "lookup", "username": "alpha"})["data"] == {
        "username": "alpha",
        "channelId": "42",
        "exists": True,
    }


def test_lookup_reports_missing_username():
    h = handler()
    assert h.handle({"id": 1, "op": "lookup", "username": "nope"})["data"]["exists"] is False


def test_followers_returns_logins():
    h = handler(follows=["a", "b"])
    assert h.handle({"id": 1, "op": "followers"})["data"] == {"followers": ["a", "b"]}


def test_followers_loads_cookies_before_calling_gql():
    """build_session() leaves the session tokenless until reload_cookies()
    runs, and `followers` is the only op that reaches GQL without first
    going through is_logged_in(). Without an explicit reload it sent
    `Authorization: OAuth None` and Twitch answered 401 three times over.
    """
    calls = []

    class NeedsCookies:
        """Mirrors TwitchLogin: no token until the pickle is loaded."""

        def __init__(self):
            self.loaded = False

        def channel_follows(self, limit=100, order=None):
            calls.append("channel_follows")
            if not self.loaded:
                raise AssertionError("channel_follows called before reload_cookies")
            return ["a", "b"]

    gql = NeedsCookies()

    def reload():
        calls.append("reload_cookies")
        gql.loaded = True
        return True

    session = SimpleNamespace(gql=gql, reload_cookies=reload,
                              is_logged_in=lambda: True)
    out = Handler(session).handle({"id": 1, "op": "followers"})

    assert out["ok"] is True
    assert out["data"] == {"followers": ["a", "b"]}
    assert calls == ["reload_cookies", "channel_follows"]


def test_unknown_op_is_a_bad_request():
    out = handler().handle({"id": 7, "op": "nonsense"})
    assert out == {"id": 7, "ok": False, "error": "unknown op: nonsense",
                   "code": "BAD_REQUEST"}


def test_auth_failure_triggers_one_cookie_reload_then_reports_auth():
    reloads = []

    class AuthFail(FakeGQL):
        def get_channel_points_context(self, username):
            raise RuntimeError("401 Unauthorized")

    session = SimpleNamespace(
        gql=AuthFail(),
        reload_cookies=lambda: (reloads.append(1), True)[1],
        is_logged_in=lambda: False,
    )
    out = Handler(session).handle({"id": 1, "op": "state", "streamers": ["alpha"]})
    assert out["ok"] is False
    assert out["code"] == "AUTH"
    assert len(reloads) == 1


def test_serve_reads_and_writes_one_line_per_request():
    stdin = io.StringIO('{"id":1,"op":"ping"}\n{"id":2,"op":"ping"}\n')
    stdout = io.StringIO()
    serve(handler(), stdin, stdout)
    lines = [json.loads(x) for x in stdout.getvalue().strip().split("\n")]
    assert [l["id"] for l in lines] == [1, 2]
    assert all(l["ok"] for l in lines)


def test_serve_survives_a_malformed_line():
    stdin = io.StringIO('not json\n{"id":2,"op":"ping"}\n')
    stdout = io.StringIO()
    serve(handler(), stdin, stdout)
    lines = [json.loads(x) for x in stdout.getvalue().strip().split("\n")]
    assert lines[0]["ok"] is False
    assert lines[1]["id"] == 2


def _http_error(status_code):
    """A deliberately marker-free message: real proxies/CDNs in front of an
    API do not always echo the status code or the words "unauthorized" /
    "authentication" in the exception text. This is the actual gap a naive
    string match misses -- the only reliable signal is the structural
    `.response.status_code`, not any particular wording.
    """
    response = SimpleNamespace(status_code=status_code)
    return requests.exceptions.HTTPError(
        "Server responded with an error", response=response
    )


def _retry_error_wrapping(exc):
    """Mirrors how AttemptStrategy/__handle_result really build a RetryError:
    RetryError.errors is a list[ExceptionContext], and ExceptionContext.__repr__
    is `f"{self.exception}"` when there's no stack trace (see
    vendor/miner/TwitchChannelPointsMiner/utils/AttemptStrategy.py). We don't
    import ExceptionContext (it's not part of our pinned seam) so we fake the
    same repr behaviour with a minimal stand-in.
    """
    class FakeExceptionContext:
        def __init__(self, exception):
            self.exception = exception

        def __repr__(self):
            return f"{self.exception}"

    return RetryError("SomeOperation", [FakeExceptionContext(exc)])


def test_retry_error_wrapped_401_is_classified_auth():
    """The miner never lets a raw requests.HTTPError escape post_gql_request_single
    -- it always retries and wraps failures in RetryError (see
    Integration.py __handle_result). A real expired-cookie 401 therefore reaches
    us as a RetryError whose nested errors wrap an HTTPError. The HTTPError's
    message text is deliberately marker-free here (see _http_error) so this
    test actually exercises the structural status_code check, not the string
    fallback -- a naive str(exc).lower() match would miss this case, which is
    exactly the defect being fixed. Must be classified AUTH, not GQL, or the
    backend never surfaces LOGIN_REQUIRED on a real expired token."""
    reloads = []

    class AuthFail(FakeGQL):
        def get_channel_points_context(self, username):
            raise _retry_error_wrapping(_http_error(401))

    session = SimpleNamespace(
        gql=AuthFail(),
        reload_cookies=lambda: (reloads.append(1), True)[1],
        is_logged_in=lambda: False,
    )
    out = Handler(session).handle({"id": 1, "op": "state", "streamers": ["alpha"]})
    assert out["ok"] is False
    assert out["code"] == "AUTH"
    assert len(reloads) == 1


def test_genuine_non_auth_gql_failure_stays_gql_and_does_not_reload_cookies():
    """Guards against over-matching: a RetryError with no auth-shaped nested
    error must not be misclassified as AUTH, which would trigger a spurious
    cookie reload / re-login.

    Uses `lookup`, not `state`: a `state` batch already swallows per-streamer
    non-auth errors into an `error` field on that streamer (see
    test_one_failing_streamer_does_not_fail_the_whole_batch) rather than
    surfacing top-level `ok: False`, so it can't distinguish GQL from AUTH at
    the `handle()` level. `lookup` has no such per-item catch, so a raised
    exception reaches `handle()`'s own except block directly.
    """
    reloads = []

    class NonAuthFail(FakeGQL):
        def get_id_from_login(self, username):
            raise _retry_error_wrapping(RuntimeError("connection reset by peer"))

    session = SimpleNamespace(
        gql=NonAuthFail(),
        reload_cookies=lambda: (reloads.append(1), True)[1],
        is_logged_in=lambda: True,
    )
    out = Handler(session).handle({"id": 1, "op": "lookup", "username": "alpha"})
    assert out["ok"] is False
    assert out["code"] == "GQL"
    assert len(reloads) == 0


def _fails_with(exc_factory):
    """Builds a fake GQL whose get_id_from_login raises the given exception.
    Uses `lookup`, not `state`, for the same reason as
    test_genuine_non_auth_gql_failure_stays_gql_and_does_not_reload_cookies:
    a `state` batch swallows non-auth per-streamer errors instead of
    surfacing a top-level code, so it can't distinguish GQL from AUTH here.
    """
    class Failing(FakeGQL):
        def get_id_from_login(self, username):
            raise exc_factory()

    return Failing()


def test_timeout_with_401_as_a_substring_of_a_larger_number_is_not_auth():
    """Regression guard for a real false positive: a bare '401'/'403'
    substring match previously classified this as AUTH because '401' is a
    substring of '40100'. A spurious logout from a timeout message is just
    as damaging as never detecting a real auth failure."""
    reloads = []
    session = SimpleNamespace(
        gql=_fails_with(lambda: TimeoutError("Connection timed out after 40100ms")),
        reload_cookies=lambda: (reloads.append(1), True)[1],
        is_logged_in=lambda: True,
    )
    out = Handler(session).handle({"id": 1, "op": "lookup", "username": "alpha"})
    assert out["ok"] is False
    assert out["code"] == "GQL"
    assert len(reloads) == 0


def test_request_id_containing_401_is_not_auth():
    """Regression guard: a Twitch request id like '8401f' must not trip
    auth detection just because it contains the digits '401'."""
    reloads = []
    session = SimpleNamespace(
        gql=_fails_with(lambda: RuntimeError("server error, request id 8401f")),
        reload_cookies=lambda: (reloads.append(1), True)[1],
        is_logged_in=lambda: True,
    )
    out = Handler(session).handle({"id": 1, "op": "lookup", "username": "alpha"})
    assert out["ok"] is False
    assert out["code"] == "GQL"
    assert len(reloads) == 0


def test_rate_limit_retry_after_403_parameter_is_not_auth():
    """Regression guard for the tricky case: 'retry-after=403' is a
    rate-limit parameter value, not an HTTP status code, even though a
    bare word-boundary regex (\\b(401|403)\\b) alone would still match it
    -- '=' counts as a non-word boundary. We explicitly exclude a status
    code immediately preceded by '=' to rule this out. See
    _text_looks_like_auth's docstring for the full rationale."""
    reloads = []
    session = SimpleNamespace(
        gql=_fails_with(lambda: RuntimeError("rate limited: retry-after=403")),
        reload_cookies=lambda: (reloads.append(1), True)[1],
        is_logged_in=lambda: True,
    )
    out = Handler(session).handle({"id": 1, "op": "lookup", "username": "alpha"})
    assert out["ok"] is False
    assert out["code"] == "GQL"
    assert len(reloads) == 0


def test_genuine_401_client_error_text_still_classifies_as_auth():
    """Regression guard for the fix made in round 1: a plain exception
    (not wrapped in a RetryError/GQLError, and not a requests.HTTPError
    with a structured status_code -- i.e. only the text fallback can catch
    it) whose message is a genuine '401 Client Error: Unauthorized' must
    still classify as AUTH. This is exactly the shape
    test_auth_failure_triggers_one_cookie_reload_then_reports_auth already
    pins for 'state', repeated here through 'lookup' for symmetry with the
    other text-fallback tests in this file."""
    reloads = []
    session = SimpleNamespace(
        gql=_fails_with(lambda: RuntimeError(
            "401 Client Error: Unauthorized for url: https://gql.twitch.tv/gql"
        )),
        reload_cookies=lambda: (reloads.append(1), True)[1],
        is_logged_in=lambda: False,
    )
    out = Handler(session).handle({"id": 1, "op": "lookup", "username": "alpha"})
    assert out["ok"] is False
    assert out["code"] == "AUTH"
    assert len(reloads) == 1


# --- Runnable as a script ----------------------------------------------
# Production spawns this helper as `python <pythonDir>/helpers/state.py`
# (apps/backend/src/index.ts), where sys.path[0] is `python/helpers/` and
# neither the `helpers` package nor the vendored miner is importable. The
# rest of this file exercises state.py as an *import*, which pytest makes
# work via `pythonpath` in pyproject.toml -- a crutch production does not
# have. These tests deliberately run it the way production does, with
# PYTHONPATH cleared, so the import-time path setup cannot regress
# unnoticed again.

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
STATE_SCRIPT = REPO_ROOT / "python" / "helpers" / "state.py"


def _run_as_script(script, stdin_text, tmp_path):
    env = dict(os.environ)
    # Both spellings: pytest's `pythonpath` ini setting never reaches a
    # child, but an inherited PYTHONPATH from the shell would, and would
    # silently restore the crutch this test exists to remove.
    env.pop("PYTHONPATH", None)
    env["PYTHONPATH"] = ""
    env["TWITCH_USERNAME"] = "alex"
    env["COOKIES_DIR"] = str(tmp_path / "cookies")
    return subprocess.run(
        [sys.executable, str(script)],
        input=stdin_text,
        capture_output=True,
        text=True,
        timeout=60,
        cwd=str(tmp_path),
        env=env,
    )


def test_state_py_runs_as_a_script_without_pythonpath(tmp_path):
    """The exact invocation index.ts uses. Fails with ModuleNotFoundError
    if the sys.path setup is left inside main()."""
    proc = _run_as_script(STATE_SCRIPT, '{"id": 1, "op": "ping"}\n', tmp_path)
    assert proc.returncode == 0, f"stderr:\n{proc.stderr}"
    assert json.loads(proc.stdout.strip()) == {
        "id": 1, "ok": True, "data": {"pong": True}
    }


def test_state_py_script_imports_the_vendored_miner(tmp_path):
    """Pins the specific failure: the module-level
    `from TwitchChannelPointsMiner...` import at the top of state.py must
    resolve without help from the environment."""
    proc = _run_as_script(STATE_SCRIPT, "", tmp_path)
    assert "ModuleNotFoundError" not in proc.stderr
    assert "TwitchChannelPointsMiner" not in proc.stderr
    assert proc.returncode == 0, f"stderr:\n{proc.stderr}"


# --- Regression: a nonexistent username is a normal answer, not an error ---


def test_lookup_reports_a_nonexistent_user_when_gql_raises_retry_error():
    """Regression guard for "Internal Server Error" when adding a streamer
    whose name is not a real Twitch user.

    `FakeGQL.get_id_from_login` returns `id=""` for an unknown user, which
    matches `GQL.get_id_from_login`'s docstring ("The id or an empty string
    if the user doesn't exist") but NOT its behaviour: the real parser runs
    `parse_expected_value(data, "user", expect_dict)`, and Twitch answers
    `data.user = null` for an unknown login, so the parse raises
    InvalidJsonShapeError -> RetryError. That must read as
    `exists: False`, not a 500.
    """
    class MissingUser(FakeGQL):
        def get_id_from_login(self, username):
            raise _retry_error_wrapping(
                # Exact shape observed against real Twitch: JsonParentContext
                # appends parents innermost-first, so path is ["user", "data"].
                InvalidJsonShapeError(["user", "data"], "dict expected, got None")
            )

    session = SimpleNamespace(
        gql=MissingUser(), reload_cookies=lambda: True, is_logged_in=lambda: True
    )
    out = Handler(session).handle({"id": 1, "op": "lookup", "username": "nope"})
    assert out["ok"] is True
    assert out["data"] == {"username": "nope", "channelId": "", "exists": False}


def test_lookup_still_reports_a_real_gql_failure_as_an_error():
    """Guards the other side of the fix above: swallowing every RetryError
    into `exists: False` would tell the user "No such Twitch user" when the
    truth is that the network or Twitch is down. Only a missing-user shaped
    parse failure may become `exists: False`.
    """
    session = SimpleNamespace(
        gql=_fails_with(
            lambda: _retry_error_wrapping(RuntimeError("connection reset by peer"))
        ),
        reload_cookies=lambda: True,
        is_logged_in=lambda: True,
    )
    out = Handler(session).handle({"id": 1, "op": "lookup", "username": "alpha"})
    assert out["ok"] is False
    assert out["code"] == "GQL"


def test_avatars_returns_a_login_to_url_mapping():
    h = handler(avatars={"alpha": "https://cdn/a.png", "beta": "https://cdn/b.png"})
    out = h.handle({"id": 1, "op": "profiles", "streamers": ["alpha", "beta"]})
    assert out["ok"] is True
    assert out["data"]["profiles"] == {
        "alpha": {"avatarUrl": "https://cdn/a.png", "game": None,
                  "title": None, "viewers": None},
        "beta": {"avatarUrl": "https://cdn/b.png", "game": None,
                 "title": None, "viewers": None},
    }


def test_avatars_reports_none_for_a_channel_without_one():
    h = handler(avatars={"alpha": None})
    out = h.handle({"id": 1, "op": "profiles", "streamers": ["alpha"]})
    assert out["data"]["profiles"]["alpha"]["avatarUrl"] is None


def test_one_failing_name_does_not_lose_the_rest_of_the_batch():
    h = handler(avatars={
        "alpha": RuntimeError("channel is gone"),
        "beta": "https://cdn/b.png",
    })
    out = h.handle({"id": 1, "op": "profiles", "streamers": ["alpha", "beta"]})
    assert out["ok"] is True
    assert out["data"]["profiles"]["alpha"]["avatarUrl"] is None
    assert out["data"]["profiles"]["beta"]["avatarUrl"] == "https://cdn/b.png"


def test_auth_failure_propagates_rather_than_degrading_to_null():
    # A dead session must be reported, not quietly rendered as a roster of
    # monograms -- the user needs the sign-in prompt.
    response = requests.Response()
    response.status_code = 401
    h = handler(avatars={
        "alpha": requests.exceptions.HTTPError(response=response),
    })
    h.session.is_logged_in = lambda: False
    out = h.handle({"id": 1, "op": "profiles", "streamers": ["alpha"]})
    assert out["ok"] is False
    assert out["code"] == "AUTH"


def test_avatars_requires_the_streamers_field():
    h = handler()
    out = h.handle({"id": 1, "op": "profiles"})
    assert out["ok"] is False
    assert out["code"] == "BAD_REQUEST"


def test_one_reports_stream_identity_and_start():
    """The live query already carries the stream's id and createdAt.

    Twitch's own start time beats deriving one from observed transitions:
    it is correct the first time we look at a stream already running.
    """
    h = handler(
        balances={"alpha": 10},
        live={"42": True},
        stream_id="STREAM-1",
        started_at=datetime.datetime(2026, 9, 6, 8, 15, tzinfo=datetime.timezone.utc),
    )
    out = _one(h, "alpha")
    assert out["streamId"] == "STREAM-1"
    assert out["streamStartedAt"] == 1788682500000
    assert out["isOnline"] is True


def test_one_reports_nulls_when_offline():
    h = handler(balances={"alpha": 10}, live={"42": False})
    out = _one(h, "alpha")
    assert out["streamId"] is None
    assert out["streamStartedAt"] is None
    assert out["isOnline"] is False


def test_stream_start_is_json_serialisable():
    """A datetime here would raise when serve() writes the response."""
    h = handler(balances={"alpha": 10}, live={"42": True})
    json.dumps(h.handle({"id": 1, "op": "state", "streamers": ["alpha"]}))


def test_unknown_channel_returns_the_same_keys():
    """Every path through _one must agree on its shape."""
    h = handler(balances={})
    out = _one(h, "ghost")
    assert out["streamId"] is None
    assert out["streamStartedAt"] is None


def test_state_loads_cookies_when_the_session_has_no_token():
    """A helper spawned while no cookie pickle existed holds no token, and
    `state` reaches GQL without going through is_logged_in() -- so it sent
    `Authorization: OAuth None` and took a 401 on every attempt, forever.

    This became reachable when logging out of Twitch was added: logout
    deletes the pickle and recycles the helper, so the replacement spawns
    tokenless. The later login writes a perfectly good pickle, but nothing
    on the `state` path ever re-read it, leaving a permanent GQL traceback
    on the dashboard of a user who had just signed in successfully.
    """
    calls = []

    class NeedsCookies:
        def __init__(self):
            self.loaded = False

        def get_channel_points_context(self, username):
            calls.append("gql")
            if not self.loaded:
                raise AssertionError("GQL called before reload_cookies")
            return SimpleNamespace(community=None)

    gql = NeedsCookies()

    def reload():
        calls.append("reload_cookies")
        gql.loaded = True
        return True

    session = SimpleNamespace(
        gql=gql, reload_cookies=reload, is_logged_in=lambda: True,
        # Mirrors TwitchLogin before any pickle is loaded.
        login=SimpleNamespace(get_auth_token=lambda: None),
    )
    out = Handler(session).handle(
        {"id": 1, "op": "state", "streamers": ["alpha"]},
    )

    assert out["ok"] is True
    assert calls[0] == "reload_cookies"


def test_state_does_not_reload_when_a_token_is_already_held():
    """The common case must stay a single GQL round trip: re-reading the
    pickle on every poll would be pointless file I/O every 60 seconds.
    """
    calls = []

    class Gql:
        def get_channel_points_context(self, username):
            calls.append("gql")
            return SimpleNamespace(community=None)

    session = SimpleNamespace(
        gql=Gql(),
        reload_cookies=lambda: calls.append("reload_cookies"),
        is_logged_in=lambda: True,
        login=SimpleNamespace(get_auth_token=lambda: "a-live-token"),
    )
    Handler(session).handle({"id": 1, "op": "state", "streamers": ["alpha"]})

    assert calls == ["gql"]


def _ctx(**kw):
    """A handler whose channel-points context carries the extra fields."""
    h = handler(balances={"alpha": 10}, live={"42": True})
    h.session.gql.get_channel_points_context = lambda username: (
        points_response(10, **kw) if username == "alpha"
        else SimpleNamespace(community=None)
    )
    return h


def test_one_sums_active_multipliers_into_a_single_factor():
    """Upstream treats "has any multiplier" as subscribed, but the factor
    is the fact we actually have -- multipliers have sources other than a
    sub, so the UI must not be handed a bare boolean called isSubscribed.
    """
    out = _one(_ctx(multipliers=(1.2,)), "alpha")
    assert out["multiplier"] == 1.2


def test_one_combines_several_multipliers():
    out = _one(_ctx(multipliers=(1.2, 0.3)), "alpha")
    assert out["multiplier"] == 1.5


def test_one_reports_no_multiplier_as_null_not_one():
    """1.0 would be a claim that a neutral multiplier is active; null says
    Twitch gave us none, which is what the card needs to hide the badge."""
    out = _one(_ctx(multipliers=()), "alpha")
    assert out["multiplier"] is None


def test_one_flags_an_unclaimed_bonus():
    out = _one(_ctx(claim="claim-1"), "alpha")
    assert out["claimPending"] is True


def test_one_reports_no_claim_when_none_is_waiting():
    out = _one(_ctx(claim=None), "alpha")
    assert out["claimPending"] is False


def test_one_reports_the_active_community_goal():
    out = _one(_ctx(goals=(goal(),)), "alpha")
    assert out["goal"] == {
        "title": "New emotes", "contributed": 3000, "needed": 10000,
    }


def test_one_ignores_a_finished_or_out_of_stock_goal():
    """A goal that has ended is not something the viewer can contribute to,
    so surfacing it would put a dead progress bar on the card."""
    assert _one(_ctx(goals=(goal(status="ENDED"),)), "alpha")["goal"] is None
    assert _one(_ctx(goals=(goal(in_stock=False),)), "alpha")["goal"] is None


def test_one_picks_one_goal_when_a_channel_runs_several():
    """The card has room for one. The least-complete is the one still
    worth contributing to."""
    out = _one(_ctx(goals=(goal(title="Nearly", contributed=9000),
                      goal(title="Fresh", contributed=100))), "alpha")
    assert out["goal"]["title"] == "Fresh"


def test_one_survives_a_response_without_the_newer_fields():
    """A miner build whose parser predates these fields must degrade to a
    card without badges, never take the whole state poll down."""
    h = handler(balances={"alpha": 10}, live={"42": True})
    h.session.gql.get_channel_points_context = lambda username: SimpleNamespace(
        community=SimpleNamespace(
            display_name="Alpha",
            channel=SimpleNamespace(
                id="42",
                edge=SimpleNamespace(community_points=SimpleNamespace(balance=10)),
                community_points_settings=SimpleNamespace(is_enabled=True),
            ),
        )
    )
    out = _one(h, "alpha")
    assert out["multiplier"] is None
    assert out["claimPending"] is False
    assert out["goal"] is None
    assert out["points"] == 10


def test_unknown_channel_reports_the_new_fields_too():
    """Every path through _one must agree on its shape."""
    out = _one(handler(balances={}), "ghost")
    assert out["multiplier"] is None
    assert out["claimPending"] is False
    assert out["goal"] is None


def test_profiles_reports_category_and_viewers_for_a_live_channel():
    """All three ride the call the avatar lookup already made -- the same
    response carries broadcastSettings and the running stream."""
    h = handler(
        avatars={"alpha": "https://cdn/a.png"},
        stream_info={"alpha": {"game": "Just Chatting", "title": "chill stream",
                               "viewers": 1247}},
    )
    out = h.handle({"id": 1, "op": "profiles", "streamers": ["alpha"]})
    assert out["data"]["profiles"]["alpha"] == {
        "avatarUrl": "https://cdn/a.png",
        "game": "Just Chatting",
        "title": "chill stream",
        "viewers": 1247,
    }


def test_profiles_reports_null_viewers_for_an_offline_channel():
    """An offline channel has no stream, so it has no viewer count -- 0
    would be a claim that nobody is watching a running stream."""
    h = handler(
        avatars={"alpha": "https://cdn/a.png"},
        stream_info={"alpha": {"game": "Just Chatting", "title": "back soon"}},
    )
    out = h.handle({"id": 1, "op": "profiles", "streamers": ["alpha"]})
    row = out["data"]["profiles"]["alpha"]
    assert row["viewers"] is None
    # The category survives the stream ending: it is a broadcast setting,
    # not a property of the running stream.
    assert row["game"] == "Just Chatting"


def test_profiles_handles_a_channel_with_no_category_set():
    h = handler(
        avatars={"alpha": "https://cdn/a.png"},
        stream_info={"alpha": {"game": None, "title": "untitled", "viewers": 5}},
    )
    row = h.handle({"id": 1, "op": "profiles", "streamers": ["alpha"]})["data"]["profiles"]["alpha"]
    assert row["game"] is None
    assert row["viewers"] == 5


def test_profiles_survives_a_response_without_the_newer_fields():
    """A miner build whose parser predates broadcastSettings must still
    yield an avatar rather than failing the whole profile batch."""
    h = handler(avatars={"alpha": "https://cdn/a.png"})
    h.session.gql.video_player_stream_info_overlay_channel = (
        lambda username: SimpleNamespace(
            user=SimpleNamespace(profile_image_url="https://cdn/a.png")
        )
    )
    row = h.handle({"id": 1, "op": "profiles", "streamers": ["alpha"]})["data"]["profiles"]["alpha"]
    assert row == {"avatarUrl": "https://cdn/a.png", "game": None,
                   "title": None, "viewers": None}


def _group(name="Crate", required=60, watched=0, status="IN_PROGRESS", subs=0,
           rewards=("Weapon Charm",), linked=True, link_url=None):
    """One drop as DropChannelCampaignsProgress reports it: a reward group."""
    return SimpleNamespace(
        id=f"group-{name}", name=name,
        progress_criteria=SimpleNamespace(requirements=SimpleNamespace(
            minutes_watched=required, subs=subs, turbo_subs=0,
        )),
        rewards=[
            SimpleNamespace(name=reward, is_account_connected=linked,
                            account_link_url=link_url)
            for reward in rewards
        ],
        self_edge=SimpleNamespace(
            status=status, current_minutes_watched=watched, current_subs=0,
        ),
    )


def _campaign(*groups, end_at=None):
    return SimpleNamespace(
        id="c1", reward_groups=list(groups),
        end_at=end_at or datetime.datetime(
            2026, 9, 15, 12, 0, tzinfo=datetime.timezone.utc),
    )


def _drops_handler(*campaigns):
    h = handler(balances={"alpha": 10}, live={"42": True})
    h.session.gql.drop_channel_campaigns_progress = lambda channel_id: SimpleNamespace(
        campaigns=list(campaigns)
    )
    return h


def _next_drop_row(h, **params):
    request = {"id": 1, "op": "drops", "streamers": {"alpha": "42"}, **params}
    return h.handle(request)["data"]["drops"]["alpha"]


def test_drops_reports_the_next_unclaimed_drop():
    h = _drops_handler(_campaign(_group("Crate", required=60, watched=45)))
    out = h.handle({"id": 1, "op": "drops", "streamers": {"alpha": "42"}})
    assert out["ok"] is True
    assert out["data"]["drops"]["alpha"] == {
        "id": "group-Crate", "name": "Crate", "minutes": 45, "required": 60, "claimable": False,
        "linked": True, "linkRequired": False, "linkUrl": None,
        "benefits": ["Weapon Charm"], "endsAt": 1789473600000,
    }


def test_drops_reports_a_campaign_that_has_not_started():
    """A campaign nobody has watched yet is absent from the inventory, and
    the highlight query leaves out most campaigns, so neither can answer
    this. The miner targets such a campaign all the same."""
    h = _drops_handler(_campaign(_group("Crate", required=60, watched=0)))
    row = _next_drop_row(h)
    assert row["minutes"] == 0
    assert row["required"] == 60


def test_drops_says_when_the_game_account_is_not_linked():
    """ALL mode progresses these, but the miner only claims a drop on a
    linked account, so the card must not promise a claim."""
    h = _drops_handler(_campaign(_group(
        "Crate", required=60, watched=20, linked=False,
        link_url="https://example.com/link",
    )))
    row = _next_drop_row(h, allowUnlinked=["alpha"])
    assert row["linked"] is False
    assert row["linkRequired"] is True
    assert row["linkUrl"] == "https://example.com/link"


def test_drops_picks_the_nearest_drop_when_several_remain():
    """A campaign ladders its drops at 30/60/120 minutes. The one still
    worth waiting for is the next one, not the last."""
    h = _drops_handler(_campaign(
        _group("Emote", required=120, watched=45),
        _group("Crate", required=60, watched=45),
    ))
    row = _next_drop_row(h)
    assert row["name"] == "Crate"
    assert row["required"] == 60


def test_drops_prefers_a_drop_nearly_earned_over_a_shorter_unstarted_one():
    # Unstarted campaigns are reported too, and one with a short first
    # drop must not hide the bar that is about to finish.
    h = _drops_handler(
        _campaign(_group("Crate", required=60, watched=55)),
        _campaign(_group("Emote", required=30, watched=0)),
    )
    assert _next_drop_row(h)["name"] == "Crate"


def test_drops_skips_a_drop_already_claimed():
    h = _drops_handler(_campaign(
        _group("Crate", required=60, watched=60, status="CLAIMED"),
        _group("Emote", required=120, watched=60),
    ))
    assert _next_drop_row(h)["name"] == "Emote"


def test_drops_flags_a_drop_ready_to_claim():
    """A drop sitting there to be collected is a different thing from one
    still accruing."""
    h = _drops_handler(_campaign(
        _group("Crate", required=60, watched=60, status="CLAIMABLE"),
    ))
    assert _next_drop_row(h)["claimable"] is True


def test_drops_reports_null_for_a_channel_with_no_campaign():
    h = _drops_handler()
    assert _next_drop_row(h) is None


def test_drops_reports_null_when_twitch_lists_no_campaigns():
    # An offline channel answers null rather than an empty list.
    h = _drops_handler()
    h.session.gql.drop_channel_campaigns_progress = (
        lambda channel_id: SimpleNamespace(campaigns=None)
    )
    assert _next_drop_row(h) is None


def test_drops_reports_null_when_every_drop_is_claimed():
    # Nothing left to earn here, so the card must not imply there is.
    h = _drops_handler(_campaign(
        _group("Crate", required=60, watched=60, status="CLAIMED"),
    ))
    assert _next_drop_row(h) is None


def test_drops_skips_a_drop_earned_by_subscribing():
    """Sitewide sub campaigns run on nearly every channel. Watching cannot
    earn them, so they would pin a bar at 0/0 on every card."""
    h = _drops_handler(_campaign(_group("Apple TV", required=0, subs=1)))
    assert _next_drop_row(h) is None


def test_drops_skips_a_watched_drop_that_also_needs_a_subscription():
    # The miner will not progress it (Drop.has_enough_subs), so the bar
    # would never fill.
    h = _drops_handler(_campaign(_group("Crate", required=60, subs=1)))
    assert _next_drop_row(h) is None


def test_drops_skips_a_drop_without_progress():
    # Twitch omits it when its integrity check fails, which leaves whether
    # the drop was already claimed unknown.
    group = _group("Crate")
    group.self_edge = None
    h = _drops_handler(_campaign(group))
    assert _next_drop_row(h) is None


_OFF_TWITCH = "https://example.com/link"


def test_drops_skips_an_unlinked_campaign_by_default():
    """LINKED, the default mode: the miner will not progress a campaign
    whose game account is unconnected, so its bar would never move."""
    h = _drops_handler(_campaign(_group("Crate", linked=False, link_url=_OFF_TWITCH)))
    assert _next_drop_row(h) is None


def test_drops_reports_an_unlinked_campaign_where_the_mode_allows_it():
    h = _drops_handler(_campaign(_group("Crate", linked=False, link_url=_OFF_TWITCH)))
    assert _next_drop_row(h, allowUnlinked=["alpha"])["name"] == "Crate"


@pytest.mark.parametrize("link_url", [None, "", "https://www.twitch.tv/drops"])
def test_drops_reports_a_campaign_with_nothing_to_link_by_default(link_url):
    """Twitch calls these unconnected too, but there is no game account to
    link, and the miner progresses them in LINKED mode."""
    h = _drops_handler(_campaign(_group("Crate", linked=False, link_url=link_url)))
    row = _next_drop_row(h)
    assert row["name"] == "Crate"
    assert row["linked"] is False
    assert row["linkRequired"] is False


def test_drops_allows_unlinked_campaigns_per_channel():
    h = _drops_handler(_campaign(_group("Crate", linked=False, link_url=_OFF_TWITCH)))
    out = h.handle({
        "id": 1, "op": "drops", "streamers": {"alpha": "42", "beta": "43"},
        "allowUnlinked": ["beta"],
    })
    assert out["data"]["drops"]["alpha"] is None
    assert out["data"]["drops"]["beta"]["name"] == "Crate"


def test_drops_treats_a_campaign_as_linked_when_any_reward_is():
    # The miner's reading (Campaign.from_gql_stream): connections are per
    # reward, one is enough for the whole campaign.
    group = _group("Crate", rewards=("Charm", "Crate"), linked=False)
    group.rewards[1].is_account_connected = True
    h = _drops_handler(_campaign(group))
    assert _next_drop_row(h)["name"] == "Crate"


def test_drops_survives_one_channel_failing():
    h = _drops_handler()

    def flaky(channel_id):
        if channel_id == "42":
            raise RuntimeError("channel lookup failed")
        return SimpleNamespace(campaigns=[_campaign(_group("Crate"))])

    h.session.gql.drop_channel_campaigns_progress = flaky
    out = h.handle({"id": 1, "op": "drops", "streamers": {"alpha": "42", "beta": "43"}})
    assert out["ok"] is True
    assert out["data"]["drops"]["alpha"] is None
    assert out["data"]["drops"]["beta"]["name"] == "Crate"


def test_drops_reports_auth_failure_rather_than_an_empty_roster():
    response = requests.Response()
    response.status_code = 401
    h = _drops_handler()
    h.session.gql.drop_channel_campaigns_progress = lambda channel_id: (_ for _ in ()).throw(
        requests.exceptions.HTTPError(response=response)
    )
    h.session.is_logged_in = lambda: False
    out = h.handle({"id": 1, "op": "drops", "streamers": {"alpha": "42"}})
    assert out["ok"] is False
    assert out["code"] == "AUTH"


def test_drops_requires_the_streamers_field():
    h = _drops_handler()
    out = h.handle({"id": 1, "op": "drops"})
    assert out["ok"] is False
    assert out["code"] == "BAD_REQUEST"


def test_drops_reports_what_the_drop_actually_awards():
    """The benefit names are what make a drop worth chasing -- "Crate"
    alone says nothing about the reward."""
    h = _drops_handler(_campaign(_group(rewards=("Weapon Charm", "500 Credits"))))
    assert _next_drop_row(h)["benefits"] == ["Weapon Charm", "500 Credits"]


def test_drops_dedupes_repeated_benefit_names():
    # Twitch lists one reward per benefit instance, so a drop awarding two
    # of the same item repeats the name.
    h = _drops_handler(_campaign(_group(rewards=("Crate", "Crate", "Emote"))))
    assert _next_drop_row(h)["benefits"] == ["Crate", "Emote"]


def test_drops_reports_the_campaign_deadline_as_epoch_ms():
    """A datetime is not JSON serialisable and would raise in serve()."""
    h = _drops_handler(_campaign(_group(), end_at=datetime.datetime(
        2026, 10, 1, 0, 0, tzinfo=datetime.timezone.utc,
    )))
    out = h.handle({"id": 1, "op": "drops", "streamers": {"alpha": "42"}})
    assert out["data"]["drops"]["alpha"]["endsAt"] == 1790812800000
    json.dumps(out)


_UNSET = object()


def _inventory_drop(did="d1", watched=30, claimed=False, instance=None,
                    preconditions=_UNSET):
    """A drop as the *inventory* reports it -- progress, via self_edge.

    `preconditions` is left off the edge entirely by default, standing
    for a vendored parser that never set it: the helper must report None
    rather than raise, since a missing attribute is not a closed gate.
    """
    edge = SimpleNamespace(
        current_minutes_watched=watched,
        is_claimed=claimed,
        drop_instance_id=instance,
    )
    if preconditions is not _UNSET:
        edge.has_preconditions_met = preconditions
    return SimpleNamespace(id=did, self_edge=edge)


def _inventory_handler(campaigns=None):
    h = handler(balances={"alpha": 10}, live={"42": True})
    h.session.gql.get_inventory = lambda: SimpleNamespace(
        campaigns=None if campaigns is None else list(campaigns)
    )
    return h


def test_inventory_keys_progress_by_campaign_and_drop():
    h = _inventory_handler([
        SimpleNamespace(id="c1", time_based_drops=[
            _inventory_drop("d1", watched=30),
            _inventory_drop("d2", watched=60, instance="i9"),
        ]),
    ])
    out = h.handle({"id": 1, "op": "inventory"})
    assert out["ok"] is True
    assert out["data"]["inventory"]["c1"]["d1"] == {
        "minutes": 30, "claimed": False, "instanceId": None,
        "preconditionsMet": None,
    }
    assert out["data"]["inventory"]["c1"]["d2"]["instanceId"] == "i9"


def test_inventory_forwards_unmet_preconditions():
    # Twitch's own verdict that the drop is gated behind something
    # watching cannot satisfy -- a sub or a gift sub. The tracker never
    # sets requiresSub, so this is the authoritative signal and the
    # backend cannot apply it unless the helper passes it through.
    h = _inventory_handler([
        SimpleNamespace(id="c1", time_based_drops=[
            _inventory_drop("d1", watched=0, preconditions=False),
        ]),
    ])
    out = h.handle({"id": 1, "op": "inventory"})
    assert out["data"]["inventory"]["c1"]["d1"]["preconditionsMet"] is False


def test_inventory_forwards_met_preconditions():
    h = _inventory_handler([
        SimpleNamespace(id="c1", time_based_drops=[
            _inventory_drop("d1", watched=30, preconditions=True),
        ]),
    ])
    out = h.handle({"id": 1, "op": "inventory"})
    assert out["data"]["inventory"]["c1"]["d1"]["preconditionsMet"] is True


def test_inventory_reports_a_claimed_drop():
    h = _inventory_handler([
        SimpleNamespace(id="c1", time_based_drops=[
            _inventory_drop("d1", watched=60, claimed=True, instance="i1"),
        ]),
    ])
    out = h.handle({"id": 1, "op": "inventory"})
    assert out["data"]["inventory"]["c1"]["d1"]["claimed"] is True


def test_inventory_is_empty_when_nothing_started():
    # Absence means "never began this campaign". The TypeScript side must
    # not read a FAILED call the same way -- that is `available: false`.
    h = _inventory_handler(None)
    out = h.handle({"id": 1, "op": "inventory"})
    assert out["data"]["inventory"] == {}


def test_inventory_skips_a_drop_without_progress():
    """No self_edge means the parser gave us no progress to report."""
    h = _inventory_handler([
        SimpleNamespace(id="c1", time_based_drops=[
            SimpleNamespace(id="d1"),
            _inventory_drop("d2", watched=15),
        ]),
    ])
    out = h.handle({"id": 1, "op": "inventory"})
    assert list(out["data"]["inventory"]["c1"]) == ["d2"]


def _reward(linked, url=None):
    return SimpleNamespace(is_account_connected=linked, account_link_url=url)


def _links_handler(inventory=None, channels=None):
    """`channels` maps channel id -> campaigns ({id: [rewards]}) or an exception."""
    h = _inventory_handler(inventory)
    asked = []

    def progress(channel_id):
        asked.append(channel_id)
        found = (channels or {})[channel_id]
        if isinstance(found, Exception):
            raise found
        return SimpleNamespace(campaigns=[
            SimpleNamespace(id=cid, reward_groups=[SimpleNamespace(rewards=rewards)])
            for cid, rewards in found.items()
        ])

    h.session.gql.drop_channel_campaigns_progress = progress
    h.asked = asked
    return h


def test_inventory_reports_account_links_of_campaigns_in_progress():
    h = _links_handler([
        SimpleNamespace(id="c1", time_based_drops=[], is_account_connected=False,
                        account_link_url="https://example.com/link"),
        SimpleNamespace(id="c2", time_based_drops=[], is_account_connected=True,
                        account_link_url=None),
    ])
    out = h.handle({"id": 1, "op": "inventory"})
    assert out["data"]["links"] == {
        "c1": {"linked": False, "required": True, "url": "https://example.com/link"},
        "c2": {"linked": True, "required": False, "url": None},
    }
    assert h.asked == []


def test_inventory_says_a_link_is_not_required_where_there_is_nothing_to_link():
    h = _links_handler([
        SimpleNamespace(id="c1", time_based_drops=[], is_account_connected=False,
                        account_link_url="https://www.twitch.tv/drops"),
        SimpleNamespace(id="c2", time_based_drops=[], is_account_connected=False,
                        account_link_url=None),
    ])
    links = h.handle({"id": 1, "op": "inventory"})["data"]["links"]
    assert links["c1"]["required"] is False
    assert links["c2"]["required"] is False


def test_inventory_asks_channels_about_campaigns_not_started():
    h = _links_handler([], {
        "42": {"c1": [_reward(False, "https://example.com/a"), _reward(False)]},
        "43": {"c2": [_reward(False), _reward(True, "https://example.com/b")]},
    })
    out = h.handle({"id": 1, "op": "inventory", "channelIds": ["42", "43"]})
    assert out["data"]["links"] == {
        "c1": {"linked": False, "required": True, "url": "https://example.com/a"},
        # Linked when any reward is, as upstream counts it.
        "c2": {"linked": True, "required": False, "url": "https://example.com/b"},
    }


def test_inventory_link_status_wins_over_a_channel_answer():
    h = _links_handler(
        [SimpleNamespace(id="c1", time_based_drops=[], is_account_connected=True,
                         account_link_url=None)],
        {"42": {"c1": [_reward(False)]}},
    )
    out = h.handle({"id": 1, "op": "inventory", "channelIds": ["42"]})
    assert out["data"]["links"]["c1"]["linked"] is True


def test_inventory_skips_a_channel_whose_campaigns_failed():
    # Unknown, not "unlinked": a failed lookup must not raise a warning.
    h = _links_handler([], {
        "42": RuntimeError("lookup failed"),
        "43": {"c2": [_reward(False)]},
    })
    out = h.handle({"id": 1, "op": "inventory", "channelIds": ["42", "43"]})
    assert out["ok"] is True
    assert out["data"]["links"] == {
        "c2": {"linked": False, "required": False, "url": None},
    }


def test_inventory_link_probe_reports_auth_failure():
    response = requests.Response()
    response.status_code = 401
    h = _links_handler([], {"42": requests.exceptions.HTTPError(response=response)})
    h.session.is_logged_in = lambda: False
    out = h.handle({"id": 1, "op": "inventory", "channelIds": ["42"]})
    assert out["ok"] is False
    assert out["code"] == "AUTH"


def _directory_handler(edges=None, error=None, payload=None):
    h = handler(balances={"alpha": 10}, live={"42": True})
    captured = {}

    def fake_post(query, parse):
        captured["op"] = query.name
        captured["json"] = query.data
        if error is not None:
            raise error
        return parse(payload or {
            "data": {"game": {"streams": {"edges": list(edges or [])}}},
        })

    h.session.gql.post_gql_request_single = fake_post
    return h, captured


def _edge(login="alpha", cid="42", viewers=100):
    return {"node": {"id": "s1", "viewersCount": viewers,
                     "broadcaster": {"id": cid, "login": login}}}


def test_directory_lists_live_channels_for_a_game():
    h, captured = _directory_handler([
        _edge("alpha", "42", 500), _edge("beta", "43", 20),
    ])
    out = h.handle({"id": 1, "op": "directory",
                    "slug": "once-human", "limit": 30})
    assert out["ok"] is True
    assert out["data"]["channels"] == [
        {"login": "alpha", "channelId": "42", "viewers": 500},
        {"login": "beta", "channelId": "43", "viewers": 20},
    ]


def test_directory_asks_twitch_to_filter_by_drops():
    """Twitch filters server-side, so we never match localised tags like
    'DropsAktiviert' or 'DropyZapnute' ourselves."""
    h, captured = _directory_handler([_edge()])
    h.handle({"id": 1, "op": "directory",
              "slug": "once-human", "limit": 30})
    variables = captured["json"]["variables"]
    assert variables["options"]["systemFilters"] == ["DROPS_ENABLED"]
    assert variables["slug"] == "once-human"


def test_directory_sends_what_the_persisted_query_requires():
    # Twitch rejects the query outright without includeCostreaming.
    h, captured = _directory_handler([_edge()])
    h.handle({"id": 1, "op": "directory", "slug": "once-human", "limit": 30})
    variables = captured["json"]["variables"]
    assert variables["includeCostreaming"] is True
    assert variables["options"]["broadcasterLanguages"] == []
    assert "name" not in variables


def test_directory_is_empty_when_nobody_is_live():
    h, _ = _directory_handler([])
    out = h.handle({"id": 1, "op": "directory",
                    "slug": "once-human", "limit": 30})
    assert out["data"]["channels"] == []


def test_directory_skips_an_edge_with_no_broadcaster():
    h, _ = _directory_handler([{"node": {"id": "s1", "viewersCount": 5}}, _edge()])
    out = h.handle({"id": 1, "op": "directory",
                    "slug": "once-human", "limit": 30})
    assert [c["login"] for c in out["data"]["channels"]] == ["alpha"]


def test_directory_reports_zero_viewers_rather_than_dropping_a_channel():
    h, _ = _directory_handler([_edge("alpha", "42", None)])
    out = h.handle({"id": 1, "op": "directory",
                    "slug": "once-human", "limit": 30})
    assert out["data"]["channels"][0]["viewers"] == 0


def test_directory_propagates_a_failure_rather_than_saying_nobody_is_live():
    """An empty list is a claim that no channel is streaming the game.
    A failed query is in no position to make it."""
    h, _ = _directory_handler(error=RuntimeError("gql exploded"))
    out = h.handle({"id": 1, "op": "directory",
                    "slug": "once-human", "limit": 30})
    assert out["ok"] is False
    assert out["code"] == "GQL"


def test_directory_fails_when_twitch_rejects_the_query():
    """A rotated hash answers with errors and no data. Reported as nobody
    live, it would empty the pool instead of keeping it."""
    h, _ = _directory_handler(payload={"errors": [
        {"message": "PersistedQueryNotFound"},
    ]})
    out = h.handle({"id": 1, "op": "directory",
                    "slug": "once-human", "limit": 30})
    assert out["ok"] is False
    assert out["code"] == "GQL"


def test_directory_fails_for_a_slug_twitch_does_not_know():
    h, _ = _directory_handler(payload={"data": {"game": None}})
    out = h.handle({"id": 1, "op": "directory", "slug": "nope", "limit": 30})
    assert out["ok"] is False
    assert out["code"] == "GQL"


def _earned_edge(cid="c1", name="Crate", status="CLAIMED", reward_id=None,
                 earned_at="2026-10-31T07:42:44.59Z"):
    """One reward as earnedDropRewards reports it."""
    return {"node": {"id": reward_id or f"r-{cid}-{name}", "campaign": {"id": cid},
                     "item": {"name": name}, "status": status, "earnedAt": earned_at}}


def _earned_handler(campaigns=None, edges=None, error=None, timed_out=False):
    """A handler whose Inventory call answers BOTH halves of the response.

    get_inventory() is the vendored parser's view -- in-progress campaigns
    only. The raw post is how we reach earnedDropRewards, which that parser
    discards.
    """
    h = _inventory_handler(campaigns)

    def fake_post(query, parse):
        if error is not None:
            raise error
        if timed_out:
            return parse({
                "errors": [{"message": "service timeout",
                            "path": ["currentUser", "inventory", "earnedDropRewards"]}],
                "data": {"currentUser": {"inventory": {"earnedDropRewards": None}}},
            })
        return parse({"data": {"currentUser": {"inventory": {
            "earnedDropRewards": {"edges": list(edges or [])},
        }}}})

    h.session.gql.post_gql_request_single = fake_post
    return h


def test_inventory_reports_rewards_claimed_in_a_finished_campaign():
    """A campaign whose drops are ALL claimed leaves dropCampaignsInProgress
    entirely -- the field means "in progress", not "started". Read on its own
    it makes a finished campaign indistinguishable from one never begun, and
    the page badges it "not started". earnedDropRewards is what still knows."""
    h = _earned_handler(campaigns=[], edges=[
        _earned_edge("c1", "Crate"), _earned_edge("c1", "Charm"),
    ])
    out = h.handle({"id": 1, "op": "inventory"})
    assert out["ok"] is True
    assert out["data"]["earned"] == {"c1": ["Crate", "Charm"]}


def test_inventory_lists_each_verified_claim_with_when_it_was_earned():
    """The miner announces a claim before attempting it, so this is what
    says one really happened."""
    h = _earned_handler(campaigns=[], edges=[_earned_edge("c1", "Crate")])
    out = h.handle({"id": 1, "op": "inventory"})
    assert out["data"]["claims"] == [{
        "id": "r-c1-Crate", "name": "Crate", "campaignId": "c1",
        "earnedAt": 1793432564590,
    }]


def test_a_reward_still_waiting_to_be_claimed_is_not_a_claim():
    """What an unlinked campaign leaves behind: earned, never collected."""
    h = _earned_handler(campaigns=[], edges=[_earned_edge(status="CLAIMABLE")])
    assert h.handle({"id": 1, "op": "inventory"})["data"]["claims"] == []


def test_a_claim_with_an_unreadable_date_is_skipped():
    h = _earned_handler(campaigns=[], edges=[_earned_edge(earned_at="soon")])
    assert h.handle({"id": 1, "op": "inventory"})["data"]["claims"] == []


def test_failed_rewards_query_reports_claims_as_unknown():
    """Null, not empty: nothing was learned, which is not "no claims"."""
    h = _earned_handler(campaigns=[], error=RuntimeError("boom"))
    assert h.handle({"id": 1, "op": "inventory"})["data"]["claims"] is None


def test_rewards_twitch_timed_out_on_are_unknown_not_empty():
    """Twitch answers 200 with the field null and the reason in `errors`, so
    nothing raises: read naively it says this account has never earned one."""
    h = _earned_handler(campaigns=[], timed_out=True)
    data = h.handle({"id": 1, "op": "inventory"})["data"]
    assert data["claims"] is None
    assert data["earned"] is None


def test_a_rewards_timeout_leaves_progress_standing():
    h = _earned_handler(
        campaigns=[SimpleNamespace(id="c1", time_based_drops=[
            _inventory_drop("d1", watched=30),
        ])],
        timed_out=True,
    )
    out = h.handle({"id": 1, "op": "inventory"})
    assert out["ok"] is True
    assert out["data"]["inventory"]["c1"]["d1"]["minutes"] == 30


def test_an_account_with_no_rewards_is_a_real_empty_answer():
    h = _earned_handler(campaigns=[], edges=[])
    data = h.handle({"id": 1, "op": "inventory"})["data"]
    assert data["claims"] == []
    assert data["earned"] == {}


def test_inventory_earned_rewards_are_grouped_by_campaign():
    h = _earned_handler(campaigns=[], edges=[
        _earned_edge("c1", "Crate"), _earned_edge("c2", "Hat"),
    ])
    out = h.handle({"id": 1, "op": "inventory"})
    assert out["data"]["earned"] == {"c1": ["Crate"], "c2": ["Hat"]}


def test_inventory_still_reports_progress_alongside_earned_rewards():
    """The two halves are independent: a campaign part-watched reports
    progress, one finished reports earned rewards, and both must survive."""
    h = _earned_handler(
        campaigns=[SimpleNamespace(id="c1", time_based_drops=[
            _inventory_drop("d1", watched=30),
        ])],
        edges=[_earned_edge("c2", "Hat")],
    )
    out = h.handle({"id": 1, "op": "inventory"})
    assert out["data"]["inventory"]["c1"]["d1"]["minutes"] == 30
    assert out["data"]["earned"] == {"c2": ["Hat"]}


def test_inventory_skips_an_earned_reward_missing_its_campaign_or_name():
    """A reward we cannot attribute is dropped rather than guessed at."""
    h = _earned_handler(campaigns=[], edges=[
        {"node": {"item": {"name": "Orphan"}, "status": "CLAIMED"}},
        {"node": {"campaign": {"id": "c1"}, "status": "CLAIMED"}},
        _earned_edge("c1", "Crate"),
    ])
    out = h.handle({"id": 1, "op": "inventory"})
    assert out["data"]["earned"] == {"c1": ["Crate"]}


def test_inventory_counts_only_rewards_actually_claimed():
    """Every status observed live is CLAIMED, but the field exists, so a
    non-claimed status must not be read as a claim."""
    h = _earned_handler(campaigns=[], edges=[
        _earned_edge("c1", "Crate"),
        {"node": {"campaign": {"id": "c1"}, "item": {"name": "Pending"},
                  "status": "PENDING"}},
    ])
    out = h.handle({"id": 1, "op": "inventory"})
    assert out["data"]["earned"] == {"c1": ["Crate"]}


def test_inventory_survives_a_failed_earned_rewards_fetch():
    """The two halves degrade independently.

    Progress is the half the page is mostly read for; losing it because
    the earned-rewards half failed would turn a partial answer into no
    answer. Null says the rewards are unknown, so the caller keeps the
    ones it already holds.
    """
    h = _earned_handler(
        campaigns=[SimpleNamespace(id="c1", time_based_drops=[
            _inventory_drop("d1", watched=30),
        ])],
        error=RuntimeError("boom"),
    )
    out = h.handle({"id": 1, "op": "inventory"})
    assert out["ok"] is True
    assert out["data"]["inventory"]["c1"]["d1"]["minutes"] == 30
    assert out["data"]["earned"] is None


def test_inventory_earned_failure_on_an_expired_session_reports_auth():
    """An expired cookie must still surface as AUTH rather than being
    swallowed as a missing-rewards degradation.

    Wrapped in RetryError, which is how a real 401 arrives: the miner
    never lets a raw HTTPError escape post_gql_request_single (see
    test_retry_error_wrapped_401_is_classified_auth). The session reports
    itself logged out, which is what separates a dead cookie from a
    transient 401 on a session that is still good.
    """
    h = _earned_handler(
        campaigns=[], error=_retry_error_wrapping(_http_error(401))
    )
    h.session.is_logged_in = lambda: False
    out = h.handle({"id": 1, "op": "inventory"})
    assert out["ok"] is False
    assert out["code"] == "AUTH"


def _gift(gid="g1", tier=1, gifter=("123", "badbeard95", "BadBeard95"),
          target=("42", "kdrkitten", "KDRkitten"), product="KDRkitten Sub",
          ends=datetime.datetime(2026, 10, 6, 14, 17, 21, tzinfo=datetime.timezone.utc)):
    """A real upstream GiftSub, so the serialiser is held to the classes the
    miner's parser actually produces rather than to a lookalike."""
    from TwitchChannelPointsMiner.classes.entities.GiftSub import GiftSub, Gifter, Target
    return GiftSub(
        _id=gid,
        target=Target(*target) if target is not None else None,
        gifter=Gifter(*gifter) if gifter is not None else None,
        tier=tier,
        display_name=product,
        ends_at=ends,
    )


def _gift_handler(gifts=None, error=None):
    h = handler()

    def gift_subs(limit=100):
        if error is not None:
            raise error
        return list(gifts or [])

    h.session.gql.gift_subs = gift_subs
    return h


def test_gift_subs_reports_a_channel_gift():
    h = _gift_handler([_gift()])
    out = h.handle({"id": 1, "op": "gift_subs"})
    assert out["ok"] is True
    assert out["data"]["giftSubs"] == [{
        "id": "g1",
        "tier": 1,
        "product": "KDRkitten Sub",
        "gifter": {"login": "badbeard95", "displayName": "BadBeard95"},
        "target": {"channelId": "42", "login": "kdrkitten", "displayName": "KDRkitten"},
        "endsAt": 1791296241000,
    }]


def test_gift_subs_reports_an_anonymous_gifter_as_null():
    h = _gift_handler([_gift(gifter=None)])
    out = h.handle({"id": 1, "op": "gift_subs"})
    assert out["data"]["giftSubs"][0]["gifter"] is None


def test_gift_subs_keeps_a_non_channel_gift_with_a_null_target():
    """Turbo has no channel. It still belongs in the account-wide list."""
    h = _gift_handler([_gift(target=None, tier="Custom", product="Twitch Turbo")])
    out = h.handle({"id": 1, "op": "gift_subs"})
    gift = out["data"]["giftSubs"][0]
    assert gift["target"] is None
    assert gift["tier"] == "Custom"
    assert gift["product"] == "Twitch Turbo"


def test_gift_subs_is_json_serialisable():
    h = _gift_handler([_gift()])
    json.dumps(h.handle({"id": 1, "op": "gift_subs"}))


def test_gift_subs_propagates_a_failure_rather_than_reporting_none():
    """An empty list says there are no gifts, which a failed query cannot
    know -- the backend keeps its last list on an error instead."""
    h = _gift_handler(error=RuntimeError("gql exploded"))
    out = h.handle({"id": 1, "op": "gift_subs"})
    assert out["ok"] is False
    assert out["code"] == "GQL"


# --- channel_campaigns -----------------------------------------------------

def _campaigns_handler(by_channel):
    h = handler(balances={"alpha": 10}, live={"42": True})

    def progress(channel_id):
        ids = by_channel[channel_id]
        if isinstance(ids, Exception):
            raise ids
        return SimpleNamespace(
            campaigns=None if ids is None
            else [SimpleNamespace(id=campaign_id) for campaign_id in ids]
        )

    h.session.gql.drop_channel_campaigns_progress = progress
    return h


def test_channel_campaigns_lists_each_channels_campaign_ids():
    h = _campaigns_handler({"42": ["c1", "c2"], "43": []})
    out = h.handle({"id": 1, "op": "channel_campaigns", "channelIds": ["42", "43"]})
    assert out["ok"] is True
    assert out["data"]["campaigns"] == {"42": ["c1", "c2"], "43": []}


def test_channel_campaigns_reads_no_campaigns_when_twitch_lists_none():
    # Twitch answers null, not an empty list, for a channel that runs none.
    # That is a real answer, unlike the null reported for a failed lookup.
    h = _campaigns_handler({"42": None})
    out = h.handle({"id": 1, "op": "channel_campaigns", "channelIds": ["42"]})
    assert out["data"]["campaigns"] == {"42": []}


def test_channel_campaigns_reports_null_for_a_channel_that_failed():
    # Null is "could not say", not "runs nothing" -- the engine must not
    # read a failed lookup as proof a channel lacks the campaign.
    h = _campaigns_handler({"42": RuntimeError("lookup failed"), "43": ["c1"]})
    out = h.handle({"id": 1, "op": "channel_campaigns", "channelIds": ["42", "43"]})
    assert out["data"]["campaigns"] == {"42": None, "43": ["c1"]}


def test_channel_campaigns_reports_auth_failure():
    response = requests.Response()
    response.status_code = 401
    h = _campaigns_handler({"42": requests.exceptions.HTTPError(response=response)})
    h.session.is_logged_in = lambda: False
    out = h.handle({"id": 1, "op": "channel_campaigns", "channelIds": ["42"]})
    assert out["ok"] is False
    assert out["code"] == "AUTH"


class BatchingGQL(FakeGQL):
    """FakeGQL plus the batch call, answering through the single calls."""

    def __init__(self, fail_batches=(), **kw):
        super().__init__(**kw)
        self.batches = []
        self.fail_batches = fail_batches
        self.singles = 0
        self.parser = SimpleNamespace(
            parse_channel_points_context_response=lambda r: r,
            parse_with_is_stream_live_query=lambda r: r,
            parse_drop_channel_campaigns_progress=lambda r: r,
            parse_video_player_stream_info_overlay_channel_data=lambda r: r,
        )

    def post_gql_request_batch(self, queries, parser):
        operation_name = queries[0].name
        self.batches.append((operation_name, len(queries)))
        if operation_name in self.fail_batches:
            raise RuntimeError("batch refused")
        answers = {
            "ChannelPointsContext": lambda v: FakeGQL.get_channel_points_context(
                self, v["channelLogin"]),
            "WithIsStreamLiveQuery": lambda v: FakeGQL.with_is_stream_live_query(
                self, v["id"]),
            "DropChannelCampaignsProgress": lambda v: SimpleNamespace(
                campaigns=[_campaign(_group("Crate", required=60, watched=45))]),
        }
        return [answers[operation_name](q.data["variables"]) for q in queries]

    def get_channel_points_context(self, username):
        self.singles += 1
        return super().get_channel_points_context(username)


def _batching(**kw):
    gql = BatchingGQL(**kw)
    session = SimpleNamespace(gql=gql, login=None, is_logged_in=lambda: True)
    return Handler(session), gql


def test_state_asks_for_a_whole_roster_in_one_request():
    h, gql = _batching(balances={"alpha": 100, "beta": 200})
    out = h.handle({"id": 1, "op": "state", "streamers": ["alpha", "beta"]})
    assert [r["points"] for r in out["data"]["streamers"]] == [100, 200]
    assert ("ChannelPointsContext", 2) in gql.batches
    assert gql.singles == 0


def test_drops_ask_for_every_channel_in_one_request():
    h, gql = _batching()
    out = h.handle({"id": 1, "op": "drops", "streamers": {"alpha": "42", "beta": "43"}})
    assert gql.batches == [("DropChannelCampaignsProgress", 2)]
    assert out["data"]["drops"]["alpha"]["name"] == "Crate"
    assert out["data"]["drops"]["beta"]["name"] == "Crate"


def test_state_splits_a_long_roster_into_chunks_twitch_accepts():
    names = [f"user{i}" for i in range(45)]
    h, gql = _batching(balances={n: 1 for n in names})
    h.handle({"id": 1, "op": "state", "streamers": names})
    sizes = [n for op, n in gql.batches if op == "ChannelPointsContext"]
    assert sizes == [20, 20, 5]


def test_a_refused_batch_falls_back_to_asking_one_at_a_time():
    """One bad channel fails a whole batch, and it must not cost the others."""
    h, gql = _batching(balances={"alpha": 100, "beta": 200},
                       fail_batches=("ChannelPointsContext",))
    out = h.handle({"id": 1, "op": "state", "streamers": ["alpha", "beta"]})
    assert [r["points"] for r in out["data"]["streamers"]] == [100, 200]
    assert gql.singles == 2


def test_an_auth_failure_in_a_batch_is_reported_rather_than_retried_singly():
    h, gql = _batching(balances={"alpha": 100})
    def refuse(*a):
        raise _http_error(401)
    gql.post_gql_request_batch = refuse
    h.session.reload_cookies = lambda: None
    h.session.is_logged_in = lambda: False
    out = h.handle({"id": 1, "op": "state", "streamers": ["alpha"]})
    assert out["code"] == "AUTH"
    assert gql.singles == 0

"""Isolated unit and async tests for Mio gateway modules."""

import asyncio
import json
import os
import socket
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import aiohttp
from aiohttp import web
from aiohttp.test_utils import make_mocked_request

ROOT = Path(__file__).resolve().parents[2]
GATEWAY_DIR = ROOT / "gateway"
_TMP = tempfile.TemporaryDirectory(prefix="mio-gateway-test-")
os.environ["DUAL_STATE"] = _TMP.name

if str(GATEWAY_DIR) not in sys.path:
    sys.path.insert(0, str(GATEWAY_DIR))

import access  # noqa: E402
import enroll  # noqa: E402
import hosted  # noqa: E402
import monitor  # noqa: E402
import pool  # noqa: E402
import proxy  # noqa: E402
import share_policy  # noqa: E402
import transport  # noqa: E402


class FakeResponse:
    def __init__(self, status=200, payload=None, json_error=False):
        self.status = status
        self._payload = payload
        self._json_error = json_error

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def json(self, content_type=None):
        if self._json_error:
            raise ValueError("invalid json")
        return self._payload


class FakeClient:
    def __init__(self, responses):
        self._responses = list(responses)
        self.calls = []

    def post(self, url, **kwargs):
        self.calls.append(("POST", url, kwargs))
        return self._responses.pop(0)

    def get(self, url, **kwargs):
        self.calls.append(("GET", url, kwargs))
        return self._responses.pop(0)


class FakeNode:
    def __init__(self, node_id, *, online=True, publish=False, standalone=False,
                 local=False, url="https://share.example.com", accounts=None,
                 token_value="owner-secret-token", host_client=None):
        self.id = node_id
        self.online = online
        self.local = local
        self.url = url
        self.cfg = {"id": node_id, "name": node_id, "publish": publish, "standalone": standalone}
        self.proc = object()
        self.via = "直连"
        self.cache = None
        self.catalog = None
        self.seen_models = frozenset()
        self.seen_models = frozenset()
        self.error = ""
        self.policy_task = None
        self.host_client = host_client
        self.admin_port = 19430
        self.client = None
        self.on_connect = None
        self.on_disconnect = None
        self._token = token_value
        self.keyfile = Path(_TMP.name) / f"key-{node_id}.key"
        self.keyfile.write_text(token_value)
        if accounts is not None:
            self.quota = (time.monotonic() + 60, accounts)
            self.last_accounts = accounts
        else:
            self.quota = None
            self.last_accounts = []

    def token(self):
        return self._token


class PoolAndOwnerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        db_path = Path(os.environ["DUAL_STATE"]) / "affinity.sqlite"
        db_path.unlink(missing_ok=True)
        self.p = pool.Pool()

    def tearDown(self):
        self.p.close()

    def test_account_view_includes_reset_monthly_and_masks_email(self):
        row = {
            "accountId": "acct-raw-12345",
            "email": "alice@example.com",
            "planType": "pro",
            "status": "active",
            "usage": {
                "primaryRemainingPercent": 90,
                "secondaryRemainingPercent": 80,
                "monthlyRemainingPercent": 70,
            },
            "resetAtPrimary": "2026-12-25T10:00:00Z",
            "resetAtSecondary": "2026-12-30T10:00:00Z",
            "resetAtMonthly": "2027-01-01T00:00:00Z",
        }
        view = pool.account_view(row, 0)
        self.assertEqual(view["alias"], "al•••@example.com")
        self.assertEqual(view["resetPrimary"], "2026-12-25T10:00:00Z")
        self.assertEqual(view["resetWeekly"], "2026-12-30T10:00:00Z")
        self.assertEqual(view["resetMonthly"], "2027-01-01T00:00:00Z")

    def test_score_and_ranked_skip_exhausted_accounts(self):
        rows = [
            {
                "id": "mac",
                "online": True,
                "manageable": True,
                "accounts": [{"status": "active", "weekly": 0, "primary": 100, "monthly": None}],
            },
            {
                "id": "gpu",
                "online": True,
                "manageable": True,
                "accounts": [{"status": "active", "weekly": 82, "primary": 95, "monthly": None}],
            },
        ]
        self.assertEqual(pool.ranked(rows, "mac"), ["gpu"])
        self.assertEqual(pool.best(rows, "mac"), "gpu")

    def test_owner_first_non_streaming_json_records_affinity_and_served(self):
        turn_uuid = "11111111-2222-3333-4444-555555555555"
        req = make_mocked_request(
            "POST",
            "/v1/responses",
            headers={
                "thread-id": "thread-nonstream",
                "x-codex-turn-metadata": json.dumps({"turn_id": turn_uuid}),
            },
        )
        owner = pool.Owner(self.p, "gpu", request=req)
        sid = pool.ident("session", "thread-nonstream")
        cache = pool.ident("cache", "cache-key-1")
        owner.initial = (sid, cache)
        owner.recent = (pool.ident("recent", "dev-1"), "acct-abcdef")

        payload = json.dumps({"id": "resp_nonstream_001", "model": "gpt-6.3-astra"}).encode()
        owner.first(payload)

        self.assertTrue(owner.seen)
        self.assertIsNone(owner.initial)
        self.assertEqual(self.p.find([sid]), "gpu")
        self.assertEqual(self.p.find([cache]), "gpu")
        self.assertEqual(self.p.find([pool.ident("response", "resp_nonstream_001")]), "gpu")
        self.assertEqual(self.p.find([pool.ident("recent", "dev-1")]), "acct-abcdef")

        nodes = {"gpu": FakeNode("gpu")}
        served = self.p.served("thread-nonstream", nodes)
        self.assertEqual(served["served"]["model"], "gpt-6.3-astra")
        self.assertEqual(served["history"][0]["turnId"], turn_uuid)

    def test_owner_first_sse_records_created_response(self):
        req = make_mocked_request("POST", "/v1/responses", headers={"thread-id": "thread-sse"})
        owner = pool.Owner(self.p, "mac", request=req)
        sid = pool.ident("session", "thread-sse")
        owner.initial = (sid, None)

        sse = b'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_sse_1","model":"gpt-6.3-astra"}}\n\n'
        owner.first(sse)

        self.assertTrue(owner.seen)
        self.assertEqual(self.p.find([sid]), "mac")
        self.assertEqual(self.p.find([pool.ident("response", "resp_sse_1")]), "mac")

    def test_owner_records_served_model_when_json_arrives_in_multiple_chunks(self):
        turn_uuid = "11111111-2222-3333-4444-555555555555"
        req = make_mocked_request("POST", "/v1/responses", headers={
            "thread-id": "thread-split",
            "x-codex-turn-metadata": json.dumps({"turn_id": turn_uuid}),
        })
        owner = pool.Owner(self.p, "gpu", request=req)
        owner.first(b'{"id":"resp_split",')
        owner.first(b'"model":"gpt-6.3-astra","output":[]}')
        self.assertEqual(self.p.find([pool.ident("response", "resp_split")]), "gpu")
        receipt = self.p.served("thread-split", {"gpu": FakeNode("gpu")})
        self.assertIn("served", receipt)
        self.assertEqual(receipt["served"]["model"], "gpt-6.3-astra")
        self.assertEqual(receipt["history"][0]["turnId"], turn_uuid)

    def test_pool_find_rejects_conflicting_owners(self):
        k1 = pool.ident("session", "s1")
        k2 = pool.ident("response", "r1")
        self.p.bind(k1, "mac")
        self.p.bind(k2, "gpu")
        with self.assertRaises(transport.ContinuationUnavailable):
            self.p.find([k1, k2])

    async def test_independent_input_validation(self):
        async def req_with(body):
            raw = json.dumps(body).encode()
            r = make_mocked_request("POST", "/v1/responses", headers={"Content-Type": "application/json"})
            async def read():
                return raw
            r.read = read
            return r

        self.assertTrue(await pool.independent_input(await req_with({"input": "hello"})))
        self.assertFalse(await pool.independent_input(await req_with({"input": "hi", "previous_response_id": "resp_1"})))
        self.assertFalse(await pool.independent_input(await req_with({
            "input": [{"role": "user", "content": "hi"}, {"type": "function_call_output", "call_id": "orphan"}]
        })))


class AutomaticModelTests(unittest.IsolatedAsyncioTestCase):
    sol, astra, luna = "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6-luna"

    def setUp(self):
        self.gateway = proxy.Gateway.__new__(proxy.Gateway)
        self.gateway.pool = pool.Pool()
        self.addCleanup(self.gateway.pool.close)
        self.gateway.default, self.gateway.auto, self.gateway.client_key = "mac", True, "desktop"
        self.gateway.registry = {"model": self.sol}
        self.nodes = self.gateway.nodes = {
            "mac": self.source("mac", [self.sol, self.astra], primary=34, weekly=87),
            "gpu": self.source("gpu", [self.luna, "gpt-5.6-luna"], monthly=100),
        }

    def source(self, name, models, **usage):
        node = FakeNode(name, local=name == "mac", accounts=[{"id": name, "status": "active", **usage}])
        if not node.local:
            node.cfg["host"] = name
        node.cfg["apiRef"] = "api-" + ("1" if node.local else "2") * 32
        node.catalog = (time.monotonic() + 60, models, 10, [])
        node.address = lambda: (node, "https://fixture.invalid")
        return node

    def request(self, model=None, *, thread=None, path="/backend-api/codex/responses",
                websocket=False, data=None):
        headers = {"Authorization": "Bearer desktop"}
        if thread:
            headers["thread-id"] = thread
        if websocket:
            headers["Upgrade"] = "websocket"
        if model:
            body = json.dumps({"model": model, "input": "fixture", **(data or {})}).encode()
            headers.update({"Content-Type": "application/json", "Content-Length": str(len(body))})
        req = make_mocked_request("POST" if model else "GET", path, headers=headers)
        if model:
            req.read = AsyncMock(return_value=body)
        return req

    async def test_automatic_catalog_and_selected_requests_use_the_same_sources(self):
        route = await self.gateway.handle_control(make_mocked_request("GET", "/control/studio-route",
                                                       headers={"X-Dual": "1"}))
        self.assertTrue(json.loads(route.text).get("automatic"))
        visited = []

        async def relay(req, node, base, path, token, **kwargs):
            visited.append((node.id, path))
            if path.endswith("/models"):
                names = node.catalog[1]
                return web.json_response({"models": [{"slug": name, "visibility": "list"} for name in names],
                                          "data": [{"id": name} for name in names]})
            return web.json_response({"source": node.id})

        with patch.object(proxy, "relay", side_effect=relay):
            catalog = await self.gateway.model(self.request(path="/backend-api/codex/models"), "desktop")
            rows = json.loads(catalog.text)["models"]
            self.assertEqual([row["slug"] for row in rows], [self.sol, self.astra, self.luna, "gpt-5.6-luna"])
            visited.clear()
            for model, node in ((self.sol, "mac"), (self.luna, "gpu")):
                result = await self.gateway.model(self.request(model), "desktop")
                self.assertEqual(json.loads(result.text)["source"], node)
            self.assertEqual(visited, [("mac", "/backend-api/codex/responses"),
                                       ("gpu", "/backend-api/codex/responses")])

    async def test_model_filter_applies_to_fallback_and_keeps_expired_catalog_eligible(self):
        calls = []

        async def send(node, owner):
            calls.append(node)
            if node == "mac":
                return transport.reject(503, "no_accounts", "fixture")
            return web.json_response({"source": node})

        async def forward():
            return await self.gateway.pool.forward(self.request(self.sol), self.nodes, "mac", True, send)

        self.assertEqual((await forward()).status, 503)
        self.assertEqual(calls, ["mac"])
        for expired in (None, (time.monotonic() - 1, [self.luna], 10, [])):
            calls.clear()
            self.nodes["gpu"].catalog = expired
            self.assertEqual((await forward()).status, 200)
            self.assertEqual(calls, ["mac", "gpu"])

    async def test_expired_catalog_still_decides_which_source_is_tried_first(self):
        send = AsyncMock(return_value=web.json_response({}))
        for node in self.nodes.values():
            node.seen_models, node.catalog = frozenset(node.catalog[1]), None
        # The empty-window account ranks first on quota but never listed Sol.
        await self.gateway.pool.forward(self.request(self.sol), self.nodes, "mac", True, send)
        self.assertEqual(send.await_args.args[0], "mac")
        await self.gateway.pool.forward(self.request(self.luna), self.nodes, "mac", True, send)
        self.assertEqual(send.await_args.args[0], "gpu")

    async def test_merged_catalog_survives_one_silent_source(self):
        async def relay(req, node, base, path, token, **kwargs):
            if node.id == "gpu":
                raise aiohttp.ClientConnectionError("fixture")
            self.assertNotIn("Accept-Encoding", req.headers)
            return web.json_response({"models": [{"slug": self.sol}]})

        with patch.object(proxy, "relay", side_effect=relay):
            req = self.request(path="/backend-api/codex/models")
            catalog = await self.gateway.model(req, "desktop")
        self.assertEqual([m["slug"] for m in json.loads(catalog.text)["models"]], [self.sol])

    async def test_merged_catalog_refreshes_positive_and_negative_routing_evidence(self):
        new_model = "gpt-6.4-sol"
        self.nodes["mac"].catalog = (time.monotonic() + 60, [self.sol], 10, [])

        async def relay(req, node, base, path, token, **kwargs):
            if path.endswith("/models"):
                names = [self.sol, new_model] if node.id == "mac" else [self.luna]
                return web.json_response({
                    "models": [{"slug": name, "visibility": "list"} for name in names],
                    "data": [{"id": name} for name in names],
                })
            return web.json_response({"source": node.id})

        with patch.object(proxy, "relay", side_effect=relay):
            catalog = await self.gateway.model(self.request(path="/backend-api/codex/models"), "desktop")
            self.assertIn(new_model, [m["slug"] for m in json.loads(catalog.text)["models"]])
            result = await self.gateway.model(self.request(new_model), "desktop")
        self.assertEqual(result.status, 200)
        self.assertEqual(json.loads(result.text)["source"], "mac")

    async def test_bound_owner_model_mismatch_does_not_move_or_submit_the_turn(self):
        router = self.gateway.pool
        sid = pool.ident("session", "existing")
        previous = pool.ident("response", "resp_existing")
        router.bind(sid, "gpu")
        router.bind(previous, "gpu")
        send = AsyncMock(return_value=web.json_response({"unexpected": True}))
        req = self.request(self.sol, thread="existing", data={"previous_response_id": "resp_existing"})
        with self.assertRaisesRegex(transport.ContinuationUnavailable, "gpu.*gpt-6.2-sol"):
            await router.forward(req, self.nodes, "mac", True, send)
        send.assert_not_awaited()
        self.assertEqual(router.find([sid]), "gpu")
        self.assertEqual(router.find([previous]), "gpu")

    async def test_automatic_websocket_waits_for_a_model_via_http_on_heterogeneous_sources(self):
        send = AsyncMock(return_value=web.json_response({"source": "gpu"}))
        router = self.gateway.pool
        req = self.request(thread="fresh", websocket=True)
        result = await router.forward(req, self.nodes, "mac", True, send)
        self.assertEqual(result.status, 426)
        send.assert_not_awaited()
        router.bind(pool.ident("session", "existing"), "gpu")
        result = await router.forward(self.request(thread="existing", websocket=True),
                                      self.nodes, "mac", True, send)
        self.assertEqual(result.status, 200)
        self.assertEqual(send.await_args.args[0], "gpu")

    async def test_large_unbound_request_uses_model_without_replaying_the_body(self):
        router = self.gateway.pool
        send = AsyncMock(return_value=web.json_response({}))
        req = self.request(self.sol, data={"input": "x" * transport.AFFINITY_LIMIT})
        await router.forward(req, self.nodes, "mac", True, send)
        self.assertEqual(send.await_args.args[0], "mac")
        self.assertFalse(send.await_args.args[1].retry_auth)
        req.read.assert_awaited_once()

    async def test_model_filter_keeps_manual_and_shared_account_routes_scoped(self):
        router = self.gateway.pool
        send = AsyncMock(return_value=web.json_response({}))
        await router.forward(self.request(self.sol), self.nodes, "gpu", False, send)
        self.assertEqual(send.await_args.args[0], "gpu")

        await router.forward(self.request(self.sol), self.nodes, "mac", True, send,
                             members={"mac": [], "gpu": ["gpu"]}, namespace="device",
                             pins={"acct-fixture": ("gpu", "gpu", "fixture")}, choice="acct-fixture")
        self.assertEqual(send.await_args.args[0], "acct-fixture")


class SharingAndHostedTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.state = Path(os.environ["DUAL_STATE"])
        for name in ("sharing.json", "host-policy.json", "host-control.sock", "affinity.sqlite"):
            (self.state / name).unlink(missing_ok=True)
        self.p = pool.Pool()

    def tearDown(self):
        self.p.close()

    async def test_sharing_panel_handles_account_view_without_keyerror(self):
        acct = pool.account_view({
            "accountId": "real-id-999",
            "email": "secret@example.com",
            "planType": "pro",
            "status": "active",
            "usage": {"primaryRemainingPercent": 88, "secondaryRemainingPercent": 77, "monthlyRemainingPercent": None},
            "resetAtPrimary": "2026-12-25T10:00:00Z",
            "resetAtSecondary": "2026-12-30T10:00:00Z",
        }, 0)
        node = FakeNode("gpu", publish=True, local=True, accounts=[acct])
        sharing = access.Sharing({"gpu": node}, self.p)
        item = {"id": "dev1", "name": "Laptop", "active": True, "digest": "d", "tokens": {"gpu": {"scope": [acct["id"]], "key": "k"}}}
        sharing.plan = {"members": {"gpu": [acct["id"]]}, "keys": [item]}

        req = make_mocked_request("GET", "/v1/mio/accounts")
        resp = await sharing.panel(req, item, {"gpu": node}, {"gpu": [acct["id"]]})
        self.assertEqual(resp.status, 200)
        body = json.loads(resp.text)
        self.assertEqual(len(body["accounts"]), 1)
        self.assertIsNone(body["accounts"][0]["resetMonthly"])
        self.assertNotIn("secret@example.com", resp.text)
        self.assertNotIn("real-id-999", resp.text)

    async def test_sharing_flush_and_device_ready_safe_without_home(self):
        sharing = access.Sharing({}, self.p)
        sharing.pending.add("missing-node")
        await sharing.flush()  # Must not raise AttributeError when home is None
        self.assertFalse(sharing.standalone)
        self.assertFalse(sharing.device_ready({"active": True, "tokens": {}}))

    async def test_hosted_rpc_checks_client_and_http_errors(self):
        node_no_client = FakeNode("gpu", host_client=None)
        with self.assertRaises(ConnectionError):
            await share_policy.hosted(node_no_client, "policy", {})

        node_409 = FakeNode("gpu", host_client=FakeClient([FakeResponse(status=409)]))
        with self.assertRaises(ValueError):
            await share_policy.hosted(node_409, "invite", {"key": "k", "model": "m"})

        node_500 = FakeNode("gpu", host_client=FakeClient([FakeResponse(status=500)]))
        with self.assertRaises(RuntimeError):
            await share_policy.hosted(node_500, "policy", {})

        node_ok = FakeNode("gpu", host_client=FakeClient([FakeResponse(status=200, payload={"ok": True})]))
        self.assertEqual(await share_policy.hosted(node_ok, "policy", {}), {"ok": True})

    async def test_hosted_invite_handles_conflict_with_source_client_status_checking(self):
        class StatusCheckingClient(FakeClient):
            def post(self, url, **kwargs):
                response = super().post(url, **kwargs)
                if kwargs.get("raise_for_status", True):
                    raise aiohttp.ClientResponseError(None, (), status=response.status)
                return response

        node = FakeNode("gpu", host_client=StatusCheckingClient([FakeResponse(status=409)]))
        with self.assertRaisesRegex(ValueError, "尚未同步此设备"):
            await share_policy.hosted(node, "invite", {"key": "k", "model": "m"})

    async def test_hosted_sharing_replaces_stale_socket_and_handles_policy_and_invite(self):
        # Create a stale Unix socket file to simulate a previous crash.
        sock_path = share_policy.HOST_SOCKET
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.bind(str(sock_path))
        s.close()
        self.assertTrue(sock_path.is_socket())

        key_plain = "dual-api-test-device-secret-123456"
        digest = share_policy.fingerprint(key_plain)
        initial_plan = {
            "origin": "https://share.example.com",
            "private": share_policy.fingerprint("owner-secret"),
            "members": {"local": ["acct1"]},
            "keys": [{
                "id": "k1",
                "name": "Dev1",
                "active": True,
                "serviceTier": "default",
                "digest": digest,
                "choice": "acct-keep",
                "tokens": {"local": {"id": "t1", "key": "bk1", "scope": ["acct1"]}},
            }],
        }
        share_policy.HOST_POLICY.write_text(json.dumps(initial_plan))
        node = FakeNode("local", local=True, publish=True, url="https://share.example.com")
        hs = hosted.HostedSharing(node)
        await hs.start()
        try:
            async with aiohttp.ClientSession(connector=aiohttp.UnixConnector(path=str(sock_path))) as client:
                # Bad invite payload -> 400
                async with client.post("http://localhost/invite", json={"key": 123}) as r:
                    self.assertEqual(r.status, 400)
                # Unknown device -> 409
                async with client.post("http://localhost/invite", json={"key": "unknown", "model": "gpt-6.3-astra"}) as r:
                    self.assertEqual(r.status, 409)
                # Known device -> 200 with link
                async with client.post("http://localhost/invite", json={"key": key_plain, "model": "gpt-6.3-astra"}) as r:
                    self.assertEqual(r.status, 200)
                    data = await r.json()
                    self.assertIn("https://share.example.com", data["link"])
                # Policy update preserves choice when tokens match
                updated = json.loads(json.dumps(initial_plan))
                updated["keys"][0].pop("choice")
                async with client.post("http://localhost/policy", json=updated) as r:
                    self.assertEqual(r.status, 200)
                self.assertEqual(hs.plan["keys"][0]["choice"], "acct-keep")
                # Activity endpoint returns revision
                async with client.get("http://localhost/activity") as r:
                    self.assertEqual(r.status, 200)
                    act = await r.json()
                    self.assertIn("revision", act)
        finally:
            await hs.close()
        self.assertFalse(sock_path.exists())


class DeviceNameTests(unittest.TestCase):
    def test_unnamed_device_takes_the_first_free_number(self):
        named = lambda *names: [{"name": name} for name in names]
        self.assertEqual(access.unnamed([]), "设备 1")
        self.assertEqual(access.unnamed(named("实验室", "设备 1", "设备 3")), "设备 2")
        self.assertEqual(access.unnamed(named("设备 12-24 08:48:24")), "设备 1")


class MonitorAndTransportTests(unittest.IsolatedAsyncioTestCase):
    async def test_snapshot_marks_resident_activity_unseen_until_a_valid_sample_arrives(self):
        home = FakeNode("gpu", online=False, publish=True, standalone=True)
        home.cfg["name"] = "4090"
        sharing = SimpleNamespace(home=home, standalone=True, plan={"keys": [], "members": {}})
        mon = monitor.Monitor({}, sharing)
        mon.ingress = (home.url, time.monotonic() + 60, {"configured": True, "online": True})
        offline = await mon.snapshot({})
        self.assertEqual((offline["activeUnseen"], offline["active"]), ("4090", []))

        home.online = True
        home.host_client = FakeClient([
            FakeResponse(payload={"revision": 1}),
            FakeResponse(status=503),
            FakeResponse(payload={"revision": 2, "active": []}),
        ])
        for _ in range(2):
            result = await mon.snapshot({})
            self.assertEqual((result["activeUnseen"], result["active"]), ("4090", []))
        result = await mon.snapshot({})
        self.assertEqual((result["activeUnseen"], result["active"]), (None, []))

    async def test_monitor_host_activity_handles_http_and_json_errors(self):
        sharing = SimpleNamespace(home=None, plan={"keys": [], "members": {}}, standalone=False)
        mon = monitor.Monitor({}, sharing)

        bad_500 = FakeNode("gpu", host_client=FakeClient([FakeResponse(status=500, payload={"error": "boom"})]))
        self.assertEqual(await mon.host_activity(bad_500), {})

        bad_json = FakeNode("gpu", host_client=FakeClient([FakeResponse(status=200, json_error=True)]))
        self.assertEqual(await mon.host_activity(bad_json), {})

        missing_rev = FakeNode("gpu", host_client=FakeClient([FakeResponse(status=200, payload={"ok": True})]))
        self.assertEqual(await mon.host_activity(missing_rev), {})

        good = FakeNode("gpu", host_client=FakeClient([FakeResponse(status=200, payload={"revision": 3, "active": []})]))
        self.assertEqual((await mon.host_activity(good))["revision"], 3)

    async def test_monitor_says_when_resident_server_activity_cannot_be_read(self):
        for standalone, reply, unseen in (
            (True, FakeResponse(status=500), "gpu"),
            (True, FakeResponse(status=200, payload={"revision": 1, "active": []}), None),
            (False, FakeResponse(status=500), None),
        ):
            home = FakeNode("gpu", online=True, publish=True, standalone=standalone, host_client=FakeClient([reply]))
            sharing = SimpleNamespace(home=home, plan={"keys": [], "members": {}}, standalone=standalone)
            mon = monitor.Monitor({}, sharing)
            mon.ingress_status = dict
            data = await mon.snapshot({})
            self.assertEqual((data["active"], data["activeUnseen"]), ([], unseen))

    def test_transport_route_and_header_sanitization(self):
        req_ok = make_mocked_request("POST", "/v1/responses", headers={
            "Authorization": "Bearer leaked",
            "Cookie": "sid=1",
            "X-Forwarded-For": "1.2.3.4",
            "CF-Connecting-IP": "5.6.7.8",
            "Content-Type": "application/json",
            "thread-id": "t-1",
        })
        self.assertTrue(transport.valid(req_ok, "/v1/responses"))
        self.assertFalse(transport.valid(make_mocked_request("GET", "/v1/responses"), "/v1/responses"))
        self.assertTrue(transport.valid(
            make_mocked_request("GET", "/v1/responses", headers={"Upgrade": "websocket"}), "/v1/responses"
        ))
        self.assertFalse(transport.valid(make_mocked_request("GET", "/api/accounts"), "/api/accounts"))

        cleaned = transport.headers(req_ok, token="broker-token")
        self.assertEqual(cleaned["Authorization"], "Bearer broker-token")
        self.assertEqual(cleaned["thread-id"], "t-1")
        for forbidden in ("Cookie", "X-Forwarded-For", "CF-Connecting-IP"):
            self.assertNotIn(forbidden, cleaned)


class EnrollDuplicateGuardTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.orig_home = os.environ.get("HOME")
        self.tmp_home = tempfile.TemporaryDirectory(prefix="mio-enroll-home-")
        os.environ["HOME"] = self.tmp_home.name
        codex_dir = Path(self.tmp_home.name) / ".codex"
        codex_dir.mkdir(mode=0o700)
        self.auth_file = codex_dir / "auth.json"
        self.auth_file.write_text(json.dumps({"tokens": {"access_token": "tok"}}))
        os.chmod(self.auth_file, 0o600)
        self.orig_attach = enroll.ATTACH
        self.orig_client_key = enroll.CLIENT_KEY
        enroll.ATTACH = Path(self.tmp_home.name) / "native.json"
        enroll.CLIENT_KEY = Path(self.tmp_home.name) / "desktop.key"

    def tearDown(self):
        enroll.ATTACH = self.orig_attach
        enroll.CLIENT_KEY = self.orig_client_key
        if self.orig_home is None:
            os.environ.pop("HOME", None)
        else:
            os.environ["HOME"] = self.orig_home
        self.tmp_home.cleanup()

    def _install_fake_auth_module(self, uid):
        fake_auth = SimpleNamespace(
            parse_auth_json=lambda raw: SimpleNamespace(
                tokens=SimpleNamespace(id_token="id-tok", access_token="acc-tok")
            ),
            claims_from_auth=lambda ident: SimpleNamespace(
                account_id="acct-raw", email="u@example.com", workspace_id=None, workspace_label=None
            ),
            generate_unique_account_id=lambda *args: uid,
            token_expiry_epoch_ms=lambda tok: int((time.time() + 3600) * 1000),
        )
        saved_mods = {}
        for name, mod in (
            ("app", SimpleNamespace()),
            ("app.core", SimpleNamespace()),
            ("app.core.auth", fake_auth),
        ):
            saved_mods[name] = sys.modules.get(name)
            sys.modules[name] = mod
        return saved_mods

    def _restore_mods(self, saved_mods):
        for name, prev in saved_mods.items():
            if prev is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = prev

    async def test_enroll_disables_import_without_overwrite_before_updating_existing_native_grant(self):
        uid = "acct-raw_12345678"
        enroll.save_json(enroll.ATTACH, {"account": uid, "active": True, "mtime": 1, "expires": 1})
        saved_mods = self._install_fake_auth_module(uid)
        calls = []
        state = {"importWithoutOverwrite": True, "version": 5}

        async def fake_api(session, method, endpoint, **kwargs):
            calls.append((method, endpoint, kwargs.get("json")))
            if method == "GET" and endpoint == "/api/accounts":
                return {"accounts": [{
                    "accountId": uid,
                    "status": "reauth_required",
                    "auth": {"refresh": {"state": "missing"}},
                }]}
            if method == "GET" and endpoint == "/api/settings":
                return dict(state)
            if method == "PUT" and endpoint == "/api/settings":
                state.update(kwargs["json"])
                state["version"] += 1
                return dict(state)
            if method == "POST" and endpoint == "/api/accounts/import":
                if state["importWithoutOverwrite"]:
                    return {"accountId": uid + "__copy2"}
                return {"accountId": uid}
            raise AssertionError(f"Unexpected call {method} {endpoint}")

        orig_api = enroll.api
        enroll.api = fake_api
        try:
            await enroll.enroll(object(), initial=False)
        finally:
            enroll.api = orig_api
            self._restore_mods(saved_mods)

        self.assertFalse(state["importWithoutOverwrite"])
        self.assertIn(("PUT", "/api/settings", {"expectedVersion": 5, "importWithoutOverwrite": False}), calls)
        updated = json.loads(enroll.ATTACH.read_text())
        self.assertEqual(updated["account"], uid)
        self.assertEqual(updated["mtime"], self.auth_file.stat().st_mtime_ns)

    async def test_enroll_deletes_accidental_copy_when_import_returns_mismatched_id(self):
        uid = "acct-raw_12345678"
        enroll.save_json(enroll.ATTACH, {"account": uid, "active": True, "mtime": 1, "expires": 1})
        saved_mods = self._install_fake_auth_module(uid)
        calls = []

        async def fake_api(session, method, endpoint, **kwargs):
            calls.append((method, endpoint))
            if method == "GET" and endpoint == "/api/accounts":
                return {"accounts": [{
                    "accountId": uid,
                    "status": "active",
                    "auth": {"refresh": {"state": "missing"}},
                }]}
            if method == "GET" and endpoint == "/api/settings":
                return {"importWithoutOverwrite": False, "version": 2}
            if method == "POST" and endpoint == "/api/accounts/import":
                return {"accountId": uid + "__copy2"}
            if method == "DELETE" and endpoint == f"/api/accounts/{uid}__copy2?delete_history=true":
                return {"status": "deleted"}
            raise AssertionError(f"Unexpected call {method} {endpoint}")

        orig_api = enroll.api
        enroll.api = fake_api
        try:
            with self.assertRaises(RuntimeError):
                await enroll.enroll(object(), initial=False)
        finally:
            enroll.api = orig_api
            self._restore_mods(saved_mods)

        self.assertIn(("DELETE", f"/api/accounts/{uid}__copy2?delete_history=true"), calls)


if __name__ == "__main__":
    unittest.main()

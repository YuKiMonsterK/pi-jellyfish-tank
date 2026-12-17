import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import HTTPCookieProcessor, Request, build_opener

from simulation import PartyTank


class PartyClockTest(unittest.TestCase):
    def test_round_stops_at_deadline(self):
        tank = PartyTank()
        self.addCleanup(tank.database.close)
        tank.start_round(100)
        self.assertEqual(tank.round_snapshot(129.5)["seconds"], 1)
        self.assertFalse(tank.round_snapshot(130)["playing"])
        self.assertEqual(tank.round_snapshot(130)["seconds"], 0)
        tank.step(0.05, 130)
        self.assertEqual(tank.elapsed, 0)


class AccountIsolationTest(unittest.TestCase):
    def setUp(self):
        self.data = Path(self.enterContext(tempfile.TemporaryDirectory()))
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            self.port = listener.getsockname()[1]
        self.base = f"http://127.0.0.1:{self.port}"
        self.start_server()

    def start_server(self, debug=False):
        server = subprocess.Popen(
            [sys.executable, str(Path(__file__).with_name("simulation.py"))],
            env={
                **os.environ,
                "TANK_DATA_DIR": str(self.data),
                "TANK_HOST": "127.0.0.1",
                "TANK_PORT": str(self.port),
                "TANK_SECURE_COOKIE": "0",
                "TANK_DEBUG": "1" if debug else "0",
            },
            stdout=subprocess.DEVNULL,
        )
        self.addCleanup(self.stop_server, server)
        self.server = server
        for _ in range(60):
            try:
                self.request(self.client(), "/api/session", status=401)
                return
            except URLError:
                if server.poll() is not None:
                    break
                time.sleep(0.05)
        self.fail("The local simulation server did not start")

    @staticmethod
    def stop_server(server):
        if server.poll() is None:
            server.terminate()
            server.wait(timeout=5)

    @staticmethod
    def client():
        return build_opener(HTTPCookieProcessor(CookieJar()))

    def request(self, client, path, payload=None, *, user=None, status=200):
        headers = {"X-Tank-Account": user} if user else {}
        data = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(payload).encode()
        request = Request(self.base + path, data, headers)
        try:
            response = client.open(request, timeout=2)
        except HTTPError as error:
            response = error
        with response:
            body = response.read()
            self.assertEqual(response.code, status, body)
            return json.loads(body)

    def test_party_round_is_shared_and_keeps_the_diary_tank_separate(self):
        player, projector = self.client(), self.client()
        creds = {"username": "party_demo", "password": "party-demo-password"}
        user = creds["username"]
        party = "/api/state?mode=party"
        self.request(player, "/api/register", creds, status=201)
        self.request(projector, "/api/login", creds)
        self.request(player, "/api/party/feed", {}, user=user, status=409)
        started = self.request(player, "/api/party/start", {}, user=user)
        self.assertEqual(started["seconds"], 30)
        self.assertTrue(self.request(projector, party)["round"]["playing"])
        self.request(player, "/api/party/start", {}, user=user, status=409)

        def wait_for(condition, timeout=8):
            end = time.monotonic() + timeout
            while time.monotonic() < end:
                state = self.request(projector, party)
                if condition(state):
                    return state
                time.sleep(0.1)
            self.fail(f"Party condition timed out. Last round: {state['round']}")

        for score in range(1, 4):
            self.request(player, "/api/party/feed", {}, user=user)
            self.request(player, "/api/party/feed", {}, user=user, status=409)
            wait_for(lambda state: state["round"]["score"] == score)
            if score == 1:
                impulse = {
                    "x": 0, "y": 0, "wave": {"force": 270, "lift": 90, "shake": 900},
                    "frame": {"owner": "test", "held": True, "x": 0, "y": 0,
                              "vx": 0, "vy": 0, "angle": 0, "spin": 0},
                }
                for _ in range(2):
                    self.request(player, "/api/current?mode=party", impulse, user=user)
                self.assertEqual(self.request(projector, party)["round"]["score"], 0)
                wait_for(lambda state: state["round"]["score"] == 1, timeout=12)

        result = self.request(projector, party)["round"]
        self.assertIsNotNone(result["finishTime"])
        self.assertFalse(result["playing"])
        private_tank = self.request(player, "/api/state")
        self.assertEqual(private_tank["eaten"], 0)
        self.assertFalse(private_tank["dailyFeed"]["claimed"])
        self.assertEqual(self.request(player, "/api/party/start", {}, user=user)["score"], 0)
        self.assertEqual(self.request(projector, party)["round"]["remaining"], 3)

    def test_two_accounts_have_independent_tanks(self):
        alice, bob = self.client(), self.client()
        alice_credentials = {"username": "alice", "password": "alice-demo-password"}
        bob_credentials = {"username": "bob", "password": "bob-demo-password"}
        self.request(alice, "/api/state", status=401)
        self.request(alice, "/api/diary", {"content": "guest"}, status=401)
        self.request(alice, "/api/register", alice_credentials, status=201)
        self.request(bob, "/api/register", bob_credentials, status=201)
        self.request(self.client(), "/api/register", alice_credentials, status=409)
        self.request(self.client(), "/api/login", {**alice_credentials, "password": "incorrect"}, status=401)

        entry = self.request(alice, "/api/diary", {"content": "Alice private diary"}, user="alice", status=201)
        self.assertTrue(entry["rewardClaimed"])
        self.assertTrue(self.request(alice, "/api/state")["food"])
        untouched = self.request(bob, "/api/state?tank_id=alice", user="bob")
        self.assertEqual(untouched["food"], [])
        self.assertEqual(untouched["satiety"], 60)
        self.assertFalse(untouched["dailyFeed"]["claimed"])
        self.assertEqual(self.request(bob, "/api/diary")["entries"], [])
        self.request(bob, "/api/state", user="alice", status=401)
        self.request(bob, "/api/current", {"x": 14, "y": 0}, user="alice", status=401)

        for _ in range(100):
            if self.request(alice, "/api/state")["satiety"] == 80:
                break
            time.sleep(0.1)
        else:
            self.fail("Alice's jellyfish did not eat its pellet")
        self.assertEqual(self.request(bob, "/api/state")["satiety"], 60)

        self.request(alice, "/api/current", {
            "x": 14,
            "y": 0,
            "wave": {"force": 70, "lift": 20},
            "frame": {"owner": "alice-tab", "held": True, "x": 0.1, "y": 0, "vx": 0, "vy": 0,
                      "angle": 0.2, "spin": 0},
        }, user="alice")
        moved = self.request(alice, "/api/state")
        self.assertGreater(moved["flow"]["x"], 0)
        self.assertEqual(moved["frame"]["owner"], "alice-tab")
        self.assertTrue(any(moved["wave"]["speeds"]))
        untouched = self.request(bob, "/api/state")
        self.assertEqual(untouched["flow"], {"x": 0, "y": 0})
        self.assertIsNone(untouched["frame"]["owner"])
        self.assertFalse(any(untouched["wave"]["speeds"]))

        repeat = self.request(alice, "/api/diary", {"content": "Alice again"}, user="alice", status=201)
        self.assertFalse(repeat["rewardClaimed"])
        bob_entry = self.request(bob, "/api/diary", {"content": "Bob private diary"}, user="bob", status=201)
        self.assertTrue(bob_entry["rewardClaimed"])

        self.stop_server(self.server)
        self.start_server()
        self.assertEqual(self.request(alice, "/api/state")["satiety"], 80)
        self.assertEqual([item["content"] for item in self.request(alice, "/api/diary")["entries"]],
                         ["Alice again", "Alice private diary"])
        self.assertEqual([item["content"] for item in self.request(bob, "/api/diary")["entries"]],
                         ["Bob private diary"])
        self.request(alice, "/api/logout", {}, user="alice")
        self.request(alice, "/api/diary", status=401)
        self.assertEqual(self.request(bob, "/api/session"), {"username": "bob"})
        self.request(alice, "/api/login", alice_credentials)
        self.assertEqual(self.request(alice, "/api/session"), {"username": "alice"})

    def test_debug_controls_require_opt_in_and_preserve_diary(self):
        username = "keeper"
        client = self.client()
        self.request(client, "/api/register", {
            "username": username, "password": "keeper-demo-password",
        }, status=201)
        self.request(client, "/api/debug/satiety-up", {}, user=username, status=403)
        self.request(client, "/api/jellyfish", {}, user=username, status=404)
        self.stop_server(self.server)
        self.start_server(debug=True)

        self.request(client, "/api/debug/satiety-up", {}, user=username)
        self.assertEqual(self.request(client, "/api/state")["satiety"], 80)
        self.request(client, "/api/debug/satiety-down", {}, user=username)
        self.assertEqual(self.request(client, "/api/state")["satiety"], 60)

        first = self.request(client, "/api/diary", {"content": "before reset"}, user=username, status=201)
        self.assertTrue(first["rewardClaimed"])
        self.request(client, "/api/debug/reset-diary", {}, user=username)
        history = self.request(client, "/api/diary")
        self.assertFalse(history["dailyFeed"]["claimed"])
        self.assertEqual([entry["content"] for entry in history["entries"]], ["before reset"])
        second = self.request(client, "/api/diary", {"content": "after reset"}, user=username, status=201)
        self.assertTrue(second["rewardClaimed"])

    def test_stream_updates_same_account_and_combined_shakes_burst(self):
        operator, observer, other = self.client(), self.client(), self.client()
        credentials = {"username": "swinger", "password": "swinger-demo-password"}
        self.request(operator, "/api/register", credentials, status=201)
        self.request(observer, "/api/login", credentials)
        self.request(other, "/api/register", {**credentials, "username": "other"}, status=201)
        self.request(other, "/api/stream?account=swinger", status=401)

        def read_state(stream):
            line = stream.readline()
            self.assertTrue(line.startswith(b"data: "), line)
            self.assertEqual(stream.readline(), b"\n")
            return json.loads(line[6:])

        with observer.open(self.base + "/api/stream?account=swinger", timeout=2) as stream:
            self.assertEqual(stream.headers["X-Accel-Buffering"], "no")
            self.assertFalse(read_state(stream)["jelly"].get("broken"))
            packet = {
                "x": 0, "y": 0,
                "wave": {"force": 0, "lift": 0, "shake": 40},
                "frame": {"owner": "swing-tab", "held": True, "x": 0.1, "y": 0,
                          "vx": 0, "vy": 0, "angle": 0, "spin": 0},
            }
            self.request(operator, "/api/current", packet, user="swinger")
            self.assertFalse(read_state(stream)["jelly"].get("broken"))
            packet["wave"]["shake"] = 800
            for _ in range(2):
                self.request(operator, "/api/current", packet, user="swinger")
            for _ in range(5):
                state = read_state(stream)
                if state["jelly"].get("broken"):
                    break
            self.assertTrue(state["jelly"].get("broken"))
            self.assertTrue(state["bursts"])
            self.assertFalse(self.request(other, "/api/state")["jelly"].get("broken"))


if __name__ == "__main__":
    unittest.main()

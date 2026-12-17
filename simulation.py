import hashlib
import hmac
import json
import math
import os
import re
import secrets
import sqlite3
import threading
import time
from datetime import date, datetime
from http.cookies import CookieError, SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

accounts_lock = threading.Lock()
tanks = {}
party_tanks = {}
party_seconds = 30
party_pellets = 3
session_seconds = 7 * 24 * 60 * 60
secure_cookie = os.environ.get("TANK_SECURE_COOKIE") == "1"
web_dir = Path(__file__).resolve().parent / "web"


def resolve_data_dir():
    configured = os.environ.get("TANK_DATA_DIR")
    if configured:
        return Path(configured)
    docker_data = Path("/data")
    if docker_data.exists() or Path("/.dockerenv").exists():
        return docker_data
    return Path(__file__).resolve().parent / "data"


data_dir = resolve_data_dir()
ascend_seconds = 18.0
descend_seconds = 7.0
pulse_seconds = 3.0
contract_seconds = 0.6
pulse_strength = 1.4
food_speed = 16.0
feeder_x = 120
food_start_y = 9
food_floor_y = 86
max_diary_length = 4000
max_diary_body_bytes = 24576
shopkeeper_reply_claimed = "店主收到今天的日記了。已為你從投餵口放下一份飼料，水母正在游過去。"
shopkeeper_reply_already_claimed = "店主收到這篇日記了。今天的飼料已經領過囉，每天依本地日期最多領取一份，明天再來領取吧！"
crush_seconds = 0.8
fragment_seconds = 5.0
floating_food_seconds = 5.0
full_shake_threshold = 950
debug_enabled = os.environ.get("TANK_DEBUG") == "1"


def burst_threshold(satiety):
    # The rendered jellyfish grows with satiety. At 40, keep the original threshold.
    return 1200 + (satiety - 40) * 10


def local_now():
    return datetime.now().astimezone()


class WaterWaves:
    step_seconds = 1 / 120
    columns = 41

    def __init__(self):
        self.heights = [0.0] * self.columns
        self.speeds = [0.0] * self.columns
        self.gravity_angle = 0.0
        self.push = self.pressure = 0.0
        self.remaining = 0.0
        self.revision = 0

    def stir(self, force, lift):
        if not (force or lift):
            return
        kick = max(-270, min(270, force))
        bounce = max(-90, min(90, lift))
        for i, speed in enumerate(self.speeds):
            side = 2 * i / (self.columns - 1) - 1
            self.speeds[i] = max(-190, min(190, speed + kick * side + bounce * (1 / 3 - side ** 2)))

    def update(self, seconds, angle):
        step = self.step_seconds
        self.remaining += min(seconds, 0.15)
        while self.remaining >= step:
            self.remaining -= step
            turn = math.remainder(angle - self.gravity_angle, math.tau)
            tilt = -math.sin(turn) * 28
            self.gravity_angle += turn * (1 - math.exp(-step * 11))
            # Mirror the neighboring column at each wall to reflect the waves.
            for i, height in enumerate(self.heights):
                left = self.heights[i - 1] if i else self.heights[1]
                right = self.heights[i + 1] if i < self.columns - 1 else self.heights[-2]
                side = 2 * i / (self.columns - 1) - 1
                spread = (left + right - 2 * height) * 640
                self.speeds[i] += (spread + (side * tilt - height) * 23 - self.speeds[i] * 2.3) * step
            for i, speed in enumerate(self.speeds):
                self.heights[i] += speed * step
            self.revision += 1

    def update_current_effects(self, seconds, flow):
        surge = max(-55, min(55, self.heights[0] - self.heights[-1]))
        push = max(-1, min(1, flow["x"] / 40 + surge / 52))
        pressure = min(1, math.hypot(flow["x"], flow["y"]) / 38 + abs(surge) / 65)
        self.push += (push - self.push) * (1 - math.exp(-seconds * 7))
        self.pressure += (pressure - self.pressure) * (1 - math.exp(-seconds * 8))

    def snapshot(self):
        return {
            "revision": self.revision,
            "heights": [round(height, 2) for height in self.heights],
            "speeds": [round(speed, 1) for speed in self.speeds],
            "gravityAngle": round(math.remainder(self.gravity_angle, math.tau), 4),
            "push": round(self.push, 4),
            "pressure": round(self.pressure, 4),
        }




class TankFrame:
    def __init__(self):
        self.x = self.y = self.vx = self.vy = self.angle = self.spin = 0.0
        self.owner = None
        self.sensor = False
        self.deadline = self.coast_until = 0.0

    def move(self, owner, held, x, y, vx, vy, angle, spin, now, sensor=False):
        if self.owner and owner != self.owner and now < self.deadline:
            return False
        if not held and self.owner != owner:
            return False
        self.x = max(-0.18, min(0.18, x))
        self.y = max(-0.16, min(0.16, y))
        self.vx = max(-2, min(2, vx))
        self.vy = max(-2, min(2, vy))
        self.angle = math.remainder(angle, math.tau)
        self.spin = max(-15, min(15, spin))
        self.owner = owner if held else None
        self.sensor = sensor
        self.deadline = now + 1.8
        self.coast_until = now + (0.27 if not held and self.spin else 0)
        return True

    def update(self, seconds, now):
        if self.owner:
            if now < self.deadline:
                return
            self.owner = None
            self.spin = self.vx = self.vy = 0.0
        if not (self.angle or self.spin or self.x or self.y or self.vx or self.vy):
            return
        dt = min(seconds, 0.05)
        self.vx += (-self.x * 17 - self.vx * 8) * dt
        self.vy += (-self.y * 17 - self.vy * 8) * dt
        self.x += self.vx * dt
        self.y += self.vy * dt
        if now < self.coast_until:
            self.spin *= math.exp(-dt * 3)
        else:
            self.spin += (-math.remainder(self.angle, math.tau) * 16 - self.spin * 7) * dt
        self.angle += self.spin * dt
        if abs(math.remainder(self.angle, math.tau)) < 0.002 and abs(self.spin) < 0.02:
            self.angle = self.spin = 0.0
        if math.hypot(self.x, self.y) < 0.00035 and math.hypot(self.vx, self.vy) < 0.001:
            self.x = self.y = self.vx = self.vy = 0.0

    def snapshot(self):
        return {
            "x": round(self.x, 5),
            "y": round(self.y, 5),
            "vx": round(self.vx, 5),
            "vy": round(self.vy, 5),
            "angle": round(math.remainder(self.angle, math.tau), 4),
            "spin": round(self.spin, 3),
            "owner": self.owner,
            "sensor": self.sensor,
        }




def swimming_pose(phase):
    cycle = phase % (ascend_seconds + descend_seconds)
    rising = cycle < ascend_seconds
    leg = cycle if rising else cycle - ascend_seconds
    rate = math.pi / (ascend_seconds if rising else descend_seconds)
    direction = 1 if rising else -1
    contraction = 0.0
    speed_scale = 1.0
    if rising:
        beat = leg % pulse_seconds
        glide_seconds = pulse_seconds - contract_seconds
        if beat < contract_seconds:
            pulse_angle = math.pi * beat / contract_seconds
            contraction = (1 - math.cos(pulse_angle)) / 2
            offset = -contract_seconds * math.sin(pulse_angle) / (2 * math.pi)
        else:
            pulse_angle = math.pi * (beat - contract_seconds) / glide_seconds
            contraction = (1 + math.cos(pulse_angle)) / 2
            offset = glide_seconds * math.sin(pulse_angle) / (2 * math.pi)
        # Integrate the speed change over each beat so the ascent keeps its endpoints.
        leg += pulse_strength * offset
        speed_scale += pulse_strength * (contraction - 0.5)
    angle = leg * rate
    return {
        "x": 120 + 68 * math.sin(phase / 4),
        "y": 55 + 25 * direction * math.cos(angle),
        "vx": 17 * math.cos(phase / 4),
        "vy": -25 * direction * rate * math.sin(angle) * speed_scale,
        "contraction": contraction,
    }


def move_toward(jelly, previous, target, dt, speed):
    dx, dy = target["x"] - previous["x"], target["y"] - previous["y"]
    distance = math.hypot(dx, dy)
    if dt <= 0:
        jelly.update(x=previous["x"], y=previous["y"], vx=0, vy=0)
        return
    travel = min(1, speed * dt / max(distance, 0.001))
    jelly.update(x=previous["x"] + dx * travel, y=previous["y"] + dy * travel)
    jelly["vx"], jelly["vy"] = dx * travel / dt, dy * travel / dt


def drift_food(pellet, now, elapsed, dt, current, waves):
    if "returned_at" not in pellet and not pellet.get("floating") and pellet["y"] < 24:
        pellet["y"] = min(24, pellet["y"] + food_speed * dt)
        return

    pellet["floating"] = True
    gx = math.sin(waves.gravity_angle)
    gy = math.cos(waves.gravity_angle)
    # Sample the wave in the same direction as the rendered water surface.
    tangent = (pellet["x"] - 120) * gy - (pellet["y"] - 45) * gx
    span = abs(gy) * 120 + abs(gx) * 45
    column = round((1 + tangent / span) * (waves.columns - 1) / 2)
    column = max(0, min(waves.columns - 1, column))
    across = waves.push * 48
    depth = (pellet["x"] - 120) * gx + (pellet["y"] - 45) * gy
    down = (9 - depth) * 0.7 + waves.speeds[column] * 0.28 + math.sin(elapsed * 2) * 1.6
    vx = current["x"] + across * gy + down * gx
    vy = current["y"] - across * gx + down * gy
    if "returned_at" in pellet:
        launch = math.exp(-2.5 * max(0, now - pellet["returned_at"]))
        vx += pellet["launch_x"] * launch
        vy += pellet["launch_y"] * launch
    pellet["x"] = max(52, min(188, pellet["x"] + vx * dt))
    pellet["y"] = max(food_start_y, min(food_floor_y, pellet["y"] + vy * dt))


def upsert_tank(database, next_state, phase):
    database.execute(
        "INSERT OR REPLACE INTO tank (id, state, phase) VALUES (1, ?, ?)",
        (json.dumps(next_state), phase),
    )


def save(database, next_state, phase):
    with database:
        upsert_tank(database, next_state, phase)


def random_jelly_rgb(previous=None):
    while True:
        rgb = [80 + secrets.randbelow(161) for _ in range(3)]
        if max(rgb) - min(rgb) >= 48 and (previous is None or math.dist(rgb, previous) >= 75):
            return rgb


def load(tank_dir):
    if tank_dir is not None:
        tank_dir.mkdir(parents=True, exist_ok=True)
    database = sqlite3.connect(
        ":memory:" if tank_dir is None else tank_dir / "tank.sqlite3",
        check_same_thread=False
    )

    database.execute(
        """
        CREATE TABLE IF NOT EXISTS tank (
            id INTEGER PRIMARY KEY,
            state TEXT NOT NULL,
            phase REAL NOT NULL
        )
        """
    )

    database.execute(
        """
        CREATE TABLE IF NOT EXISTS feeding_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            fed_at TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT '等待食用',
            eaten_at TEXT
        )
        """
    )

    database.execute(
        """
        CREATE TABLE IF NOT EXISTS diary_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entry_date TEXT NOT NULL,
            content TEXT NOT NULL,
            shopkeeper_reply TEXT NOT NULL,
            reward_claimed INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )
        """
    )

    database.execute(
        """
        CREATE TABLE IF NOT EXISTS daily_claims (
            claim_date TEXT PRIMARY KEY,
            diary_id INTEGER NOT NULL,
            feeding_id INTEGER,
            claimed_at TEXT NOT NULL
        )
        """
    )

    row = database.execute(
        "SELECT state, phase FROM tank WHERE id = 1"
    ).fetchone()

    if row is not None:
        return database, json.loads(row[0]), row[1]

    initial_state = {"food": [], "satiety": 60, "eaten": 0, "jelly": swimming_pose(0),
                     "jellyRgb": random_jelly_rgb()}
    save(database, initial_state, 0.0)

    return database, initial_state, 0.0


def daily_feed_status(database, today=None):
    target_date = today or local_now().date().isoformat()
    row = database.execute(
        "SELECT claimed_at FROM daily_claims WHERE claim_date = ?",
        (target_date,),
    ).fetchone()
    return {
        "date": target_date,
        "claimed": row is not None,
        "claimedAt": row[0] if row is not None else None,
    }


def list_diary_entries(database, limit=50):
    rows = database.execute(
        """
        SELECT id, entry_date, content, shopkeeper_reply, reward_claimed, created_at
        FROM diary_entries
        ORDER BY id DESC
        LIMIT ?
        """,
        (limit,),
    ).fetchall()
    return [
        {
            "id": row[0],
            "date": row[1],
            "content": row[2],
            "shopkeeperReply": row[3],
            "rewardClaimed": bool(row[4]),
            "createdAt": row[5],
        }
        for row in rows
    ]


def submit_diary_entry(database, state, elapsed, content):
    now = local_now()
    today = now.date().isoformat()
    now_iso = now.isoformat(timespec="seconds")
    next_state = None
    with database:
        existing_claim = database.execute(
            "SELECT claimed_at FROM daily_claims WHERE claim_date = ?",
            (today,),
        ).fetchone()
        reward_claimed = existing_claim is None
        reply = shopkeeper_reply_claimed if reward_claimed else shopkeeper_reply_already_claimed
        diary_cursor = database.execute(
            """
            INSERT INTO diary_entries (entry_date, content, shopkeeper_reply, reward_claimed, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (today, content, reply, int(reward_claimed), now_iso),
        )
        diary_id = diary_cursor.lastrowid
        if reward_claimed:
            feed_cursor = database.execute(
                """
                INSERT INTO feeding_history (fed_at, status)
                VALUES (?, ?)
                """,
                (now_iso, "等待食用"),
            )
            feeding_id = feed_cursor.lastrowid
            database.execute(
                """
                INSERT INTO daily_claims (claim_date, diary_id, feeding_id, claimed_at)
                VALUES (?, ?, ?, ?)
                """,
                (today, diary_id, feeding_id, now_iso),
            )
            pellet = {
                "x": feeder_x,
                "y": food_start_y,
                "feeding_id": feeding_id,
            }
            next_state = {**state, "food": [*state["food"], pellet]}
            upsert_tank(database, next_state, elapsed)
    if next_state is not None:
        state.update(next_state)
    entry = {
        "id": diary_id,
        "date": today,
        "content": content,
        "shopkeeperReply": reply,
        "rewardClaimed": reward_claimed,
        "createdAt": now_iso,
    }
    return entry, reward_claimed, daily_feed_status(database, today)


class Tank:
    def __init__(self, account_id):
        tank_dir = None if account_id is None else data_dir / "accounts" / str(account_id)
        self.database, self.state, self.elapsed = load(tank_dir)
        self.lock = threading.Lock()
        self.current = {"x": 0.0, "y": 0.0}
        self.water_waves = WaterWaves()
        self.tank_frame = TankFrame()
        self.shake_pressure = 0.0
        self.last_save = time.monotonic()
        self.satiety_date = date.fromisoformat(self.state["satiety_date"]) if "satiety_date" in self.state else None

    def update_daily_satiety(self, today):
        if self.satiety_date is not None and today <= self.satiety_date:
            return
        days = (today - self.satiety_date).days if self.satiety_date is not None else 0
        next_state = {
            **self.state,
            "satiety": max(0, self.state["satiety"] - days * 10),
            "satiety_date": today.isoformat(),
        }
        save(self.database, next_state, self.elapsed)
        self.state.update(next_state)
        self.satiety_date = today

    def step(self, step, now):
        state = self.state
        current = self.current
        database = self.database
        self.elapsed += step
        self.update_daily_satiety(local_now().date())
        previous_angle = state["jelly"].get("angle", 0.0)
        decay = math.exp(-2.1 * step)
        current["x"] *= decay
        current["y"] *= decay
        self.tank_frame.update(step, now)
        self.water_waves.update(step, self.tank_frame.angle)
        self.water_waves.update_current_effects(step, current)
        self.shake_pressure *= math.exp(-0.45 * step)
        wall_time = time.time()
        if "bursts" in state:
            state["bursts"] = [
                burst for burst in state["bursts"] if wall_time - burst["started"] < crush_seconds + fragment_seconds
            ]
        jelly = state["jelly"]
        if state["satiety"] <= 0 and not jelly.get("broken"):
            jelly = {**jelly, "broken": True, "starved": True}
            next_state = {**state, "satiety": 0, "jelly": jelly}
            save(database, next_state, self.elapsed)
            state.update(next_state)
        returned = next((pellet for pellet in state["food"] if "returned_at" in pellet), None)
        target = returned if returned and wall_time - returned["returned_at"] >= floating_food_seconds else next(
            (pellet for pellet in state["food"] if "returned_at" not in pellet
             and (pellet.get("floating") or pellet["y"] >= 24)), None
        )
        if not jelly.get("broken"):
            previous = jelly
            jelly = swimming_pose(self.elapsed)
            righting = math.remainder(-self.water_waves.gravity_angle - previous_angle, math.tau)
            jelly["angle"] = math.remainder(previous_angle + righting * (1 - math.exp(-step * 2.2)), math.tau)
            if target is not None:
                jelly["recovering"] = True
                move_toward(jelly, previous, target, step, 11 if target is returned else 18)
            elif previous.get("recovering") and math.hypot(jelly["x"] - previous["x"], jelly["y"] - previous["y"]) > 5:
                jelly["recovering"] = True
                move_toward(jelly, previous, jelly.copy(), step, 26)
            state["jelly"] = jelly
        remaining_food = list(state["food"])
        consumed = False
        for pellet in list(remaining_food):
            drift_food(pellet, wall_time, self.elapsed, step, current, self.water_waves)
            if "returned_at" in pellet:
                if (not jelly.get("broken") and wall_time - pellet["returned_at"] >= floating_food_seconds
                        and math.hypot(pellet["x"] - jelly["x"], pellet["y"] - jelly["y"]) < 6):
                    remaining_food.remove(pellet)
                    next_state = {**state, "food": remaining_food, "satiety": min(100, state["satiety"] + 20)}
                    save(database, next_state, self.elapsed)
                    state.update(next_state)
                    consumed = True
                continue
            if not jelly.get("broken") and math.hypot(pellet["x"] - jelly["x"], pellet["y"] - jelly["y"]) < 12:
                remaining_food = [item for item in remaining_food if item is not pellet]
                next_state = {
                    **state,
                    "food": remaining_food,
                    "satiety": min(100, state["satiety"] + 20),
                    "eaten": state["eaten"] + 1,
                }
                feeding_id = pellet.get("feeding_id")
                with database:
                    if feeding_id is not None:
                        eaten_at = local_now().isoformat(timespec="seconds")
                        database.execute(
                            """
                            UPDATE feeding_history
                            SET status = ?, eaten_at = ?
                            WHERE id = ?
                            """,
                            ("已食用", eaten_at, feeding_id),
                        )
                    upsert_tank(database, next_state, self.elapsed)
                state.update(next_state)
                consumed = True
        # Keep motion close to the last position without writing on every frame.
        if consumed:
            self.last_save = now
        elif now - self.last_save >= 1:
            save(database, state, self.elapsed)
            self.last_save = now


class PartyTank(Tank):
    def __init__(self):
        super().__init__(None)
        self.deadline = 0
        self.started = False
        self.remaining = party_pellets
        self.finish_time = None

    def score(self):
        return self.state["eaten"] - sum("returned_at" in pellet for pellet in self.state["food"])

    def playing(self, now):
        return now < self.deadline and self.finish_time is None

    def start_round(self, now):
        self.state.update(food=[], satiety=80, eaten=0, jelly=swimming_pose(0),
                          generation=self.state.get("generation", 0) + 1)
        self.elapsed = 0
        self.current = {"x": 0.0, "y": 0.0}
        self.water_waves = WaterWaves()
        self.tank_frame = TankFrame()
        self.shake_pressure = 0
        self.remaining = party_pellets
        self.started = True
        self.finish_time = None
        self.deadline = now + party_seconds

    def step(self, step, now):
        round_step = min(step, now - (self.deadline - party_seconds))
        if self.playing(now) and round_step > 0:
            super().step(round_step, now)
            if self.score() == party_pellets:
                self.finish_time = round(party_seconds - (self.deadline - now), 1)

    def update_daily_satiety(self, today):
        pass

    def round_snapshot(self, now):
        return {
            "playing": self.playing(now),
            "started": self.started,
            "seconds": max(0, math.ceil(self.deadline - now)) if self.finish_time is None else 0,
            "remaining": self.remaining,
            "score": self.score(),
            "finishTime": self.finish_time,
        }


def simulate():
    previous_tick = time.monotonic()
    while True:
        now = time.monotonic()
        with accounts_lock:
            active_tanks = [*tanks.values(), *party_tanks.values()]
        for tank in active_tanks:
            with tank.lock:
                tank.step(now - previous_tick, now)
        previous_tick = now
        time.sleep(0.05)


def party_tank_for(tank):
    with accounts_lock:
        if tank not in party_tanks:
            party_tanks[tank] = PartyTank()
        return party_tanks[tank]


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(web_dir), **kwargs)

    def log_request(self, code="-", size="-"):
        path = urlparse(self.path).path
        if path == "/api/state" and str(code) == "200":
            return
        self.log_message('"%s %s" %s %s', self.command, path, str(code), str(size))

    def session_hash(self):
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except CookieError:
            return None
        session = cookie.get("tank_session")
        if session is None or not re.fullmatch(r"[A-Za-z0-9_-]{43}", session.value):
            return None
        return hashlib.sha256(session.value.encode()).digest()

    def account(self):
        token_hash = self.session_hash()
        if token_hash is None:
            return None
        with accounts_lock:
            row = accounts_db.execute(
                """SELECT accounts.id, accounts.username FROM sessions
                   JOIN accounts ON accounts.id = sessions.account_id
                   WHERE token_hash = ? AND expires_at > ?""",
                (token_hash, int(time.time())),
            ).fetchone()
            if row:
                account_id, username = row
                return username, tanks[account_id]
        return None

    @staticmethod
    def cookie(token, max_age):
        secure = "; Secure" if secure_cookie else ""
        return f"tank_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}{secure}"

    def authenticate(self, register):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 0 < length <= 2048:
                raise ValueError
            payload = json.loads(self.rfile.read(length))
            username = payload["username"].strip().lower()
            password = payload["password"]
            if not re.fullmatch(r"[a-z0-9_]{3,24}", username) or not isinstance(password, str) or not 8 <= len(password) <= 128:
                raise ValueError
            password_bytes = password.encode()
        except (ValueError, TypeError, KeyError, AttributeError):
            self.reply(400, {"error": "帳號須為 3–24 個英文字母、數字或底線，密碼須為 8–128 個字元"})
            return

        with accounts_lock:
            existing = accounts_db.execute(
                "SELECT id, salt, password_hash FROM accounts WHERE username = ?", (username,)
            ).fetchone()
        salt = existing[1] if existing and not register else secrets.token_bytes(16)
        password_hash = hashlib.scrypt(password_bytes, salt=salt, n=32768, r=8, p=1, maxmem=64 * 1024 * 1024)
        if not register and (existing is None or not hmac.compare_digest(existing[2], password_hash)):
            self.reply(401, {"error": "帳號或密碼錯誤"})
            return

        token = secrets.token_urlsafe(32)
        now = int(time.time())
        with accounts_lock:
            try:
                with accounts_db:
                    if register:
                        account_id = secrets.randbits(63)
                        accounts_db.execute(
                            "INSERT INTO accounts (id, username, salt, password_hash) VALUES (?, ?, ?, ?)",
                            (account_id, username, salt, password_hash),
                        )
                        tank = Tank(account_id)
                    else:
                        account_id = existing[0]
                    accounts_db.execute(
                        "DELETE FROM sessions WHERE expires_at <= ? OR token_hash = ?", (now, self.session_hash())
                    )
                    accounts_db.execute(
                        "INSERT INTO sessions VALUES (?, ?, ?)",
                        (hashlib.sha256(token.encode()).digest(), account_id, now + session_seconds),
                    )
                if register:
                    tanks[account_id] = tank
            except sqlite3.IntegrityError:
                self.reply(409, {"error": "這個帳號已有人使用"})
                return
        self.reply(201 if register else 200, {"username": username}, self.cookie(token, session_seconds))

    def reply(self, status, data, cookie=None):
        body = json.dumps(data, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        if path not in {"/api/session", "/api/state", "/api/stream", "/api/diary"}:
            if path in {"/", "/index.html", "/tank.js", "/tank-frame.js", "/tank-motion.js", "/tank-renderer.js", "/tank-water.js", "/style.css", "/tank-pixel-ui.woff2", "/Cubic_11.ttf"}:
                super().do_GET()
            else:
                self.reply(404, {})
            return
        account = self.account()
        if account is None:
            self.reply(401, {"error": "請先登入"})
            return
        username, tank = account
        if path == "/api/session":
            self.reply(200, {"username": username})
            return
        if self.headers.get("X-Tank-Account", username) != username:
            self.reply(401, {"error": "帳號已切換，請重新登入"})
            return
        party = parse_qs(parsed.query).get("mode") == ["party"]
        if path == "/api/state":
            self.reply(200, self.tank_snapshot(party_tank_for(tank) if party else tank))
            return
        if path == "/api/stream":
            self.stream_tank(username, tank, party)
            return
        if path == "/api/diary":
            with tank.lock:
                payload = {
                    "dailyFeed": daily_feed_status(tank.database),
                    "entries": list_diary_entries(tank.database),
                }
            self.reply(200, payload)
            return
        self.reply(404, {})

    def tank_snapshot(self, tank):
        with tank.lock:
            state = tank.state
            now = time.time()
            snapshot = {
                **state,
                "flow": {axis: round(speed, 3) for axis, speed in tank.current.items()},
                "wave": tank.water_waves.snapshot(),
                "frame": tank.tank_frame.snapshot(),
                "jelly": state["jelly"].copy(),
                "debug": debug_enabled,
                "food": [pellet.copy() for pellet in state["food"]],
                "dailyFeed": None if isinstance(tank, PartyTank) else daily_feed_status(tank.database),
                "bursts": [
                    {"x": burst["x"], "y": burst["y"], "age": round(max(0, now - burst["started"]), 3),
                     "crushSeconds": crush_seconds, "generation": burst.get("generation", 0),
                     "jellyRgb": burst.get("jellyRgb")}
                    for burst in state.get("bursts", [])
                ],
            }
            if isinstance(tank, PartyTank):
                snapshot["round"] = tank.round_snapshot(time.monotonic())
        snapshot.pop("extra_jellyfish", None)
        return snapshot

    def stream_tank(self, username, tank, party):
        if parse_qs(urlparse(self.path).query).get("account") != [username]:
            self.reply(401, {"error": "帳號已切換，請重新登入"})
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        self.connection.settimeout(5)
        view = party_tank_for(tank) if party else tank
        try:
            while self.account() == (username, tank):
                snapshot = self.tank_snapshot(view)
                data = json.dumps(snapshot, separators=(",", ":")).encode()
                self.wfile.write(b"data: " + data + b"\n\n")
                frame = snapshot["frame"]
                moving = frame["owner"] or frame["angle"] or frame["x"] or frame["y"]
                time.sleep(0.06 if moving or snapshot["bursts"] else 0.15)
        except (ConnectionError, TimeoutError):
            pass

    def do_HEAD(self):
        self.send_error(405)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        if self.headers.get("Sec-Fetch-Site") == "cross-site":
            self.reply(403, {"error": "請從水母缸頁面操作"})
            return
        if path in {"/api/register", "/api/login"}:
            self.authenticate(register=path == "/api/register")
            return
        account = self.account()
        if account is None or self.headers.get("X-Tank-Account") != account[0]:
            self.reply(401, {"error": "請先登入或重新整理頁面"})
            return
        _, tank = account
        if path == "/api/logout":
            with accounts_lock, accounts_db:
                accounts_db.execute("DELETE FROM sessions WHERE token_hash = ?", (self.session_hash(),))
            self.reply(200, {}, self.cookie("", 0))
            return
        if path == "/api/current":
            party = parse_qs(parsed.query).get("mode") == ["party"]
            self.adjust_current(party_tank_for(tank) if party else tank)
            return
        if path in {"/api/party/start", "/api/party/feed"}:
            self.play_party(party_tank_for(tank), path)
            return
        if path in {"/api/debug/satiety-up", "/api/debug/satiety-down", "/api/debug/reset-diary"}:
            self.debug_tank(tank, path)
            return
        if path == "/api/rebirth":
            self.rebirth(tank)
            return
        if path == "/api/diary":
            self.submit_diary(tank, parsed.query)
            return
        if path == "/api/feed":
            self.reply(403, {"error": "請透過送出每日日記領取飼料"})
            return
        self.reply(404, {})

    def play_party(self, tank, path):
        with tank.lock:
            now = time.monotonic()
            playing = tank.playing(now)
            accepted = False
            if path == "/api/party/start" and not playing:
                tank.start_round(now)
                accepted = True
            elif path == "/api/party/feed" and playing and tank.remaining > 0 and not tank.state["food"]:
                tank.state["food"].append({"x": feeder_x, "y": food_start_y})
                tank.remaining -= 1
                accepted = True
            snapshot = tank.round_snapshot(now)
        self.reply(200 if accepted else 409, snapshot)

    def submit_diary(self, tank, query):
        if query:
            self.reply(400, {"error": "日記內容請放在 POST 本文，不可放在網址參數中"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= max_diary_body_bytes:
                raise ValueError
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict) or not isinstance(payload.get("content"), str):
                raise ValueError
        except (ValueError, TypeError, json.JSONDecodeError):
            self.reply(400, {"error": "日記格式無效"})
            return

        content = payload["content"].strip()
        if not content:
            self.reply(400, {"error": "請先寫一點日記內容再送出"})
            return
        if len(content) > max_diary_length:
            self.reply(400, {"error": f"日記內容請控制在 {max_diary_length} 字以內"})
            return

        with tank.lock:
            entry, reward_claimed, daily_feed = submit_diary_entry(tank.database, tank.state, tank.elapsed, content)
        self.reply(201, {
            "entry": entry,
            "rewardClaimed": reward_claimed,
            "dailyFeed": daily_feed,
        })


    def debug_tank(self, tank, path):
        if not debug_enabled:
            self.reply(403, {"error": "調試功能未啟用"})
            return
        with tank.lock:
            if path.endswith("/reset-diary"):
                with tank.database:
                    tank.database.execute("DELETE FROM daily_claims WHERE claim_date = ?", (local_now().date().isoformat(),))
            else:
                state = tank.state
                change = 20 if path.endswith("-up") else -20
                state["satiety"] = max(0, min(100, state["satiety"] + change))
                if state["satiety"] and state["jelly"].get("starved"):
                    state["jelly"] = swimming_pose(tank.elapsed)
                elif not state["satiety"] and not state["jelly"].get("broken"):
                    state["jelly"].update(broken=True, starved=True)
                save(tank.database, state, tank.elapsed)
        self.reply(200, {})

    def rebirth(self, tank):
        with tank.lock:
            state = tank.state
            bursts = state.get("bursts", [])
            ready = state["jelly"].get("broken") and (
                state["jelly"].get("starved") or not bursts or time.time() - bursts[-1]["started"] >= crush_seconds
            )
            if ready:
                next_state = {**state, "jelly": swimming_pose(tank.elapsed), "satiety": 60,
                              "generation": state.get("generation", 0) + 1,
                              "jellyRgb": random_jelly_rgb(state.get("jellyRgb"))}
                save(tank.database, next_state, tank.elapsed)
                state.update(next_state)
                tank.shake_pressure = 0.0
        self.reply(200 if ready else 409, {"reborn": bool(ready)})

    def adjust_current(self, tank):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 512:
                raise ValueError
            impulse = json.loads(self.rfile.read(length))
            x, y = float(impulse["x"]), float(impulse["y"])
            wave_input = impulse.get("wave")
            shake = 0 if wave_input is None else float(wave_input.get("shake", 0))
            wave_values = None if wave_input is None else (
                float(wave_input["force"]), float(wave_input["lift"])
            )
            frame_input = impulse.get("frame")
            frame_values = ()
            if frame_input is not None:
                owner, held = frame_input["owner"], frame_input["held"]
                sensor = frame_input.get("sensor", False)
                if not isinstance(owner, str) or not 1 <= len(owner) <= 48 or not isinstance(held, bool) or not isinstance(sensor, bool):
                    raise ValueError
                frame_values = tuple(float(frame_input[key]) for key in ("x", "y", "vx", "vy", "angle", "spin"))
            if not all(math.isfinite(value) for value in (x, y, shake, *(wave_values or ()), *frame_values)):
                raise ValueError
        except (ValueError, TypeError, KeyError, OverflowError):
            self.reply(400, {"error": "invalid current"})
            return
        with tank.lock:
            party = isinstance(tank, PartyTank)
            if party and not tank.playing(time.monotonic()):
                self.reply(409, tank.current)
                return
            state = tank.state
            current = tank.current
            water_waves = tank.water_waves
            accepted = not frame_values or tank.tank_frame.move(owner, held, *frame_values, time.monotonic(), sensor=sensor)
            if accepted:
                current["x"] = max(-36, min(36, current["x"] + max(-14, min(14, x))))
                current["y"] = max(-24, min(24, current["y"] + max(-10, min(10, y))))
                if wave_values is not None:
                    water_waves.stir(*wave_values)
                    if frame_values and not state["jelly"].get("broken"):
                        force, lift = wave_values
                        impact = math.hypot(min(270, abs(force)), min(90, abs(lift)) * 1.8)
                        impact = max(impact, min(900, shake))
                        now = time.time()
                        returned = next((pellet for pellet in state["food"] if "returned_at" in pellet), None)
                        if not returned or now - returned["returned_at"] > 1.5:
                            tank.shake_pressure += max(0, impact - 45)
                        full = state["satiety"] == 100 and not returned
                        threshold = full_shake_threshold if full else burst_threshold(state["satiety"])
                        if tank.shake_pressure >= threshold and (not party or full):
                            tank.shake_pressure = 0
                            jelly = state["jelly"]
                            if full:
                                pellet = {
                                    "x": jelly["x"], "y": jelly["y"], "returned_at": now,
                                    "launch_x": math.copysign(64, force), "launch_y": -28,
                                }
                                next_state = {**state, "satiety": 80, "food": [*state["food"], pellet]}
                            else:
                                burst = {"started": now, "x": jelly["x"], "y": jelly["y"],
                                         "generation": state.get("generation", 0),
                                         "jellyRgb": state.get("jellyRgb")}
                                next_state = {
                                    **state, "jelly": {**jelly, "broken": True},
                                    "bursts": [*state.get("bursts", []), burst],
                                }
                            save(tank.database, next_state, tank.elapsed)
                            state.update(next_state)
                water_waves.revision += 1
            flow = current.copy()
        self.reply(200 if accepted else 409, flow)


if __name__ == "__main__":
    data_dir.mkdir(parents=True, exist_ok=True)
    accounts_db = sqlite3.connect(data_dir / "accounts.sqlite3", check_same_thread=False)
    accounts_db.executescript("""
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS accounts (
            id INTEGER PRIMARY KEY,
            username TEXT UNIQUE NOT NULL,
            salt BLOB NOT NULL,
            password_hash BLOB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash BLOB PRIMARY KEY,
            account_id INTEGER NOT NULL REFERENCES accounts(id),
            expires_at INTEGER NOT NULL
        );
    """)
    for (account_id,) in accounts_db.execute("SELECT id FROM accounts"):
        tanks[account_id] = Tank(account_id)
    threading.Thread(target=simulate, daemon=True).start()
    host = os.environ.get("TANK_HOST", "127.0.0.1")
    port = int(os.environ.get("TANK_PORT", "8000"))
    ThreadingHTTPServer((host, port), Handler).serve_forever()

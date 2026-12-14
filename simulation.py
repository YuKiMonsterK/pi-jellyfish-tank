import json
import math
import os
import sqlite3
import threading
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

lock = threading.Lock()


def resolve_data_dir():
    configured = os.environ.get("TANK_DATA_DIR")
    if configured:
        return Path(configured)
    docker_data = Path("/data")
    if docker_data.exists() or Path("/.dockerenv").exists():
        return docker_data
    return Path(__file__).resolve().parent / "data"


data_dir = resolve_data_dir()
state = {"food": [], "satiety": 0, "eaten": 0, "jelly": {"x": 120, "y": 66}}
elapsed = 0.0
current = {"x": 0.0, "y": 0.0}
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


water_waves = WaterWaves()


class TankFrame:
    def __init__(self):
        self.x = self.y = self.vx = self.vy = self.angle = self.spin = 0.0
        self.owner = None
        self.deadline = self.coast_until = 0.0

    def move(self, owner, held, x, y, vx, vy, angle, spin, now):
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
        self.deadline = now + 0.75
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
            "angle": round(math.remainder(self.angle, math.tau), 4),
            "spin": round(self.spin, 3),
            "owner": self.owner,
        }


tank_frame = TankFrame()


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


def aim_food(phase):
    # Find when the descending pellet crosses the jellyfish's predicted height.
    earliest = 0.0
    latest = (food_floor_y - food_start_y) / food_speed
    for _ in range(12):
        travel = (earliest + latest) / 2
        if food_start_y + food_speed * travel < swimming_pose(phase + travel)["y"]:
            earliest = travel
        else:
            latest = travel
    return {"x": swimming_pose(phase + latest)["x"], "y": food_start_y}


def upsert_tank(database, next_state, phase):
    database.execute(
        "INSERT OR REPLACE INTO tank (id, state, phase) VALUES (1, ?, ?)",
        (json.dumps(next_state), phase),
    )


def save(database, next_state, phase):
    with database:
        upsert_tank(database, next_state, phase)


def load():
    data_dir.mkdir(exist_ok=True)
    database = sqlite3.connect(
        data_dir / "tank.sqlite3",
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

    seed = data_dir / "initial-state.json"
    initial_state = json.loads(seed.read_text()) if seed.exists() else state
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


def submit_diary_entry(database, content):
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
                "drop_x": aim_food(elapsed)["x"],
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


def simulate():
    global elapsed
    previous_tick = time.monotonic()
    last_save = previous_tick
    while True:
        now = time.monotonic()
        with lock:
            step = now - previous_tick
            elapsed += step
            previous_tick = now
            previous_angle = state["jelly"].get("angle", 0.0)
            decay = math.exp(-2.1 * step)
            current["x"] *= decay
            current["y"] *= decay
            tank_frame.update(step, now)
            water_waves.update(step, tank_frame.angle)
            water_waves.update_current_effects(step, current)
            jelly = swimming_pose(elapsed)
            righting = math.remainder(-water_waves.gravity_angle - previous_angle, math.tau)
            jelly["angle"] = math.remainder(previous_angle + righting * (1 - math.exp(-step * 2.2)), math.tau)
            state["jelly"] = jelly
            remaining_food = list(state["food"])
            consumed = False
            for pellet in list(remaining_food):
                pellet.setdefault("drop_x", pellet["x"])
                return_speed = (pellet["drop_x"] - pellet["x"]) * 0.9
                pellet["x"] = max(52, min(188, pellet["x"] + (return_speed + current["x"] * 0.36) * step))
                pellet["y"] = max(food_start_y, min(
                    food_floor_y, pellet["y"] + (food_speed + current["y"] * 0.18) * step
                ))
                if math.hypot(pellet["x"] - jelly["x"], pellet["y"] - jelly["y"]) < 12:
                    remaining_food = [item for item in remaining_food if item is not pellet]
                    next_state = {
                        **state,
                        "food": remaining_food,
                        "satiety": min(100, state["satiety"] + 20),
                        "eaten": state["eaten"] + 1,
                    }
                    feeding_id = pellet.get("feeding_id")
                    if feeding_id is not None:
                        eaten_at = local_now().isoformat(timespec="seconds")
                        with database:
                            database.execute(
                                """
                                UPDATE feeding_history
                                SET status = ?, eaten_at = ?
                                WHERE id = ?
                                """,
                                ("已食用", eaten_at, feeding_id),
                            )
                    save(database, next_state, elapsed)
                    state.update(next_state)
                    consumed = True
            # Keep motion close to the last position without writing on every frame.
            if consumed:
                last_save = now
            elif now - last_save >= 1:
                save(database, state, elapsed)
                last_save = now
        time.sleep(0.05)


class Handler(BaseHTTPRequestHandler):
    def log_request(self, code="-", size="-"):
        path = urlparse(self.path).path
        self.log_message('"%s %s" %s %s', self.command, path, str(code), str(size))

    def reply(self, status, data):
        body = json.dumps(data, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/state":
            with lock:
                snapshot = {
                    **state,
                    "flow": {axis: round(speed, 3) for axis, speed in current.items()},
                    "wave": water_waves.snapshot(),
                    "frame": tank_frame.snapshot(),
                    "jelly": state["jelly"].copy(),
                    "food": [pellet.copy() for pellet in state["food"]],
                    "dailyFeed": daily_feed_status(database),
                }
            self.reply(200, snapshot)
            return
        if path == "/api/diary":
            with lock:
                payload = {
                    "dailyFeed": daily_feed_status(database),
                    "entries": list_diary_entries(database),
                }
            self.reply(200, payload)
            return
        self.reply(404, {})

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        if path == "/api/current":
            self.adjust_current()
            return
        if path == "/api/diary":
            self.submit_diary(parsed.query)
            return
        if path == "/api/feed":
            self.reply(403, {"error": "請透過送出每日日記領取飼料"})
            return
        self.reply(404, {})

    def submit_diary(self, query):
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

        with lock:
            entry, reward_claimed, daily_feed = submit_diary_entry(database, content)
        self.reply(201, {
            "entry": entry,
            "rewardClaimed": reward_claimed,
            "dailyFeed": daily_feed,
        })


    def adjust_current(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 512:
                raise ValueError
            impulse = json.loads(self.rfile.read(length))
            x, y = float(impulse["x"]), float(impulse["y"])
            wave_input = impulse.get("wave")
            wave_values = None if wave_input is None else (
                float(wave_input["force"]), float(wave_input["lift"])
            )
            frame_input = impulse.get("frame")
            frame_values = ()
            if frame_input is not None:
                owner, held = frame_input["owner"], frame_input["held"]
                if not isinstance(owner, str) or not 1 <= len(owner) <= 48 or not isinstance(held, bool):
                    raise ValueError
                frame_values = tuple(float(frame_input[key]) for key in ("x", "y", "vx", "vy", "angle", "spin"))
            if not all(math.isfinite(value) for value in (x, y, *(wave_values or ()), *frame_values)):
                raise ValueError
        except (ValueError, TypeError, KeyError, OverflowError):
            self.reply(400, {"error": "invalid current"})
            return
        with lock:
            accepted = not frame_values or tank_frame.move(owner, held, *frame_values, time.monotonic())
            if accepted:
                current["x"] = max(-36, min(36, current["x"] + max(-14, min(14, x))))
                current["y"] = max(-24, min(24, current["y"] + max(-10, min(10, y))))
                if wave_values is not None:
                    water_waves.stir(*wave_values)
                water_waves.revision += 1
            flow = current.copy()
        self.reply(200 if accepted else 409, flow)


if __name__ == "__main__":
    database, state, elapsed = load()
    threading.Thread(target=simulate, daemon=True).start()
    ThreadingHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()

import { createFrameController } from "./tank-frame.js?v=shared-tank";
import { createWater } from "./tank-water.js?v=shared-tank-2";
import { createRenderer } from "./tank-renderer.js?v=diary-1";

const canvas = document.querySelector("canvas");
const status = document.querySelector("#tank-status");
const meter = document.querySelector("meter");
const value = document.querySelector("#value");
const feedStatus = document.querySelector("#daily-feed-status");
const diaryForm = document.querySelector("#diary-form");
const diaryInput = document.querySelector("#diary-input");
const diaryCount = document.querySelector("#diary-count");
const diarySubmit = document.querySelector("#diary-submit");
const shopkeeperReply = document.querySelector("#shopkeeper-reply");
const diaryList = document.querySelector("#diary-list");
const narrowScreen = matchMedia("(max-width: 600px)");

let latestState;
let pose;
let previousFrame;
let lastFeedKey = "";
let noticeText = "";
let noticeUntil = 0;
let submittingDiary = false;
let connected = false;
const noFlow = { x: 0, y: 0 };

const frame = createFrameController(document.querySelector(".tank"), postCurrent);
const water = createWater(canvas);
const draw = createRenderer(canvas, water);

function resizeTank() {
  canvas.width = narrowScreen.matches ? 168 : 240;
  canvas.height = narrowScreen.matches ? 176 : 112;
  water.resize();
}

function postCurrent(impulse) {
  return fetch("/api/current", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(impulse),
  });
}

function setNotice(message, durationMs = 4500) {
  noticeText = message;
  noticeUntil = performance.now() + durationMs;
  status.textContent = message;
}

function updateFeedUI(dailyFeed) {
  const claimed = Boolean(dailyFeed?.claimed);
  feedStatus.textContent = claimed
    ? `今日飼料（${dailyFeed.date}）：已領取`
    : dailyFeed?.date
      ? `今日飼料（${dailyFeed.date}）：尚未領取`
      : "今日飼料：尚未領取";
  feedStatus.classList.toggle("is-claimed", claimed);
  diarySubmit.textContent = claimed
    ? "送出日記（今日飼料已領取）"
    : "送出日記並領取飼料";
  diarySubmit.disabled = submittingDiary || !connected;
}

function renderDiaryEntries(entries) {
  diaryList.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement("li");
    empty.className = "diary-entry";
    const text = document.createElement("p");
    text.className = "diary-empty";
    text.textContent = "目前還沒有日記紀錄，寫下第一篇就能領取今天的水母飼料。";
    empty.append(text);
    diaryList.append(empty);
    return;
  }

  for (const entry of entries) {
    const item = document.createElement("li");
    item.className = "diary-entry";

    const meta = document.createElement("div");
    meta.className = "entry-meta";

    const dateLabel = document.createElement("span");
    dateLabel.textContent = entry.date;

    const badge = document.createElement("span");
    badge.className = entry.rewardClaimed ? "entry-badge" : "entry-badge is-note";
    badge.textContent = entry.rewardClaimed ? "已領取今日飼料" : "純日記紀錄";

    meta.append(dateLabel, badge);

    const content = document.createElement("p");
    content.className = "entry-content";
    content.textContent = entry.content;

    const reply = document.createElement("p");
    reply.className = "entry-reply";
    reply.textContent = `店主：${entry.shopkeeperReply}`;

    item.append(meta, content, reply);
    diaryList.append(item);
  }
}

async function loadDiary() {
  try {
    const response = await fetch("/api/diary");
    if (!response.ok) throw new Error();
    const data = await response.json();
    updateFeedUI(data.dailyFeed);
    renderDiaryEntries(data.entries ?? []);
    if (data.entries?.length) {
      shopkeeperReply.textContent = data.entries[0].shopkeeperReply;
    }
  } catch {
    // Keep existing UI; refresh() reports connectivity.
  }
}

function animate(now) {
  const dt = Math.min((now - (previousFrame ?? now)) / 1000, 0.05);
  const frameView = frame.update(dt, now, latestState?.frame);
  const flow = latestState?.flow ?? noFlow;
  water.update(dt, now / 1000, frameView, latestState?.wave);
  water.updateTracers(dt, flow);
  if (latestState) {
    const target = latestState.jelly;
    pose ??= {
      x: target.x,
      y: target.y,
      vy: target.vy ?? 0,
      contraction: target.contraction ?? 0,
      trailX: target.vx ?? 0,
      angle: target.angle ?? 0,
      distance: 0,
    };
    const follow = 1 - Math.exp(-dt * 14);
    const trailing = 1 - Math.exp(-dt * 4);
    const dx = (target.x - pose.x) * follow;
    const dy = (target.y - pose.y) * follow;
    pose.x += dx;
    pose.y += dy;
    pose.distance += Math.hypot(dx, dy);
    pose.trailX += ((target.vx ?? 0) - pose.trailX) * trailing;
    pose.vy += ((target.vy ?? 0) - pose.vy) * follow;
    pose.contraction += ((target.contraction ?? 0) - pose.contraction) * follow;
    const righting = (target.angle ?? -water.gravity.angle) - pose.angle;
    pose.angle += Math.atan2(Math.sin(righting), Math.cos(righting)) * follow;
  }
  draw(latestState, pose, now / 1000, narrowScreen.matches);
  previousFrame = now;
  requestAnimationFrame(animate);
}

async function refresh() {
  try {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error();
    const state = await response.json();
    latestState = state;
    connected = true;
    meter.value = state.satiety;
    value.textContent = state.satiety + " / 100";
    updateFeedUI(state.dailyFeed);

    const nextFeedKey = `${state.dailyFeed?.date ?? ""}:${Boolean(state.dailyFeed?.claimed)}`;
    if (nextFeedKey !== lastFeedKey) {
      lastFeedKey = nextFeedKey;
      loadDiary();
    }

    if (state.food.length > 0) {
      status.textContent = "飼料已由投餵口投入魚缸";
    } else if (noticeText && performance.now() < noticeUntil) {
      status.textContent = noticeText;
    } else {
      noticeText = "";
      status.textContent = "";
    }
  } catch {
    connected = false;
    diarySubmit.disabled = true;
    status.textContent = "無法連到水母缸，正在重試。";
  } finally {
    const shared = latestState?.frame;
    const moving = shared?.owner || shared?.spin || shared?.angle
      || latestState?.wave?.pressure > 0.02 || latestState?.food.length;
    setTimeout(refresh, moving ? 80 : 200);
  }
}

diaryInput.addEventListener("input", () => {
  diaryCount.textContent = `${diaryInput.value.length} / 4000`;
});

diaryForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (submittingDiary) return;

  const content = diaryInput.value.trim();
  if (!content) {
    setNotice("請先寫一點日記內容再送出。", 3000);
    diaryInput.focus();
    return;
  }

  submittingDiary = true;
  diarySubmit.disabled = true;
  try {
    const response = await fetch("/api/diary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    });
    const data = await response.json();
    if (!response.ok) {
      setNotice(data.error ?? "送出日記失敗，請稍後重試。", 4000);
      return;
    }

    diaryInput.value = "";
    diaryCount.textContent = "0 / 4000";
    shopkeeperReply.textContent = data.entry.shopkeeperReply;
    updateFeedUI(data.dailyFeed);
    lastFeedKey = `${data.dailyFeed?.date ?? ""}:${Boolean(data.dailyFeed?.claimed)}`;
    await loadDiary();
    setNotice(
      data.rewardClaimed
        ? "日記已保存，今日飼料正從投餵口落入魚缸！"
        : "日記已保存（今天已經領取過一份飼料了）。",
      5000
    );
  } catch {
    setNotice("日記送出連線失敗，請稍後重試。", 4000);
  } finally {
    submittingDiary = false;
    diarySubmit.disabled = !connected;
  }
});

narrowScreen.addEventListener("change", resizeTank);
resizeTank();
requestAnimationFrame(animate);
refresh();

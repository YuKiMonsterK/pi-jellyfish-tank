import { createFrameController } from "./tank-frame.js?v=desktop-rotation";
import { setupPhoneMotion } from "./tank-motion.js?v=phone-roll";
import { createWater } from "./tank-water.js?v=local-waves";
import { createRenderer } from "./tank-renderer.js?v=jelly-rgb";

const canvas = document.querySelector("canvas");
const status = document.querySelector("#tank-status");
const rebirth = document.querySelector("#rebirth");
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
const accountPanel = document.querySelector("#account-panel");
const accountForm = document.querySelector("#account-form");
const accountStatus = document.querySelector("#account-status");
const privateTank = document.querySelector("#private-tank");
const logout = document.querySelector("#logout");
const debugPanel = document.querySelector("#tank-debug");
const pageQuery = new URLSearchParams(location.search);
const partyMode = pageQuery.get("mode") === "party";
const projector = partyMode && pageQuery.get("view") === "projector";
const modeQuery = partyMode ? "?mode=party" : "";
const partyStart = document.querySelector("#party-start");
const partyFeed = document.querySelector("#party-feed");
const partyResult = document.querySelector("#party-result");
let partyRequestPending = false;

if (partyMode) {
  document.querySelector("#party-panel").hidden = false;
  document.querySelector("#diary-controls").hidden = true;
  const partyLink = document.querySelector("#party-link");
  partyLink.href = location.pathname;
  partyLink.textContent = "返回日記水母缸";
}
if (projector) {
  document.querySelector("#party-actions").style.display = "none";
  document.querySelector(".tank").style.pointerEvents = "none";
}
let username;
let updatingDebug = false;

let latestState;
let reaction;
let startled = false;

function trackReaction(state) {
  const previous = latestState;
  const pressure = state.wave?.pressure ?? 0;
  const strongShake = !startled && pressure >= 0.62;
  if (pressure >= 0.62) startled = true;
  else if (pressure <= 0.30) startled = false;
  if (!previous || state.jelly.broken) {
    reaction = undefined;
    return;
  }
  const returned = snapshot => snapshot.food.filter(pellet => pellet.returned_at).length;
  let kind;
  if (previous.jelly.broken || state.generation !== previous.generation) kind = "reborn";
  else if (state.eaten > previous.eaten || returned(state) < returned(previous)) kind = "eat";
  else if (strongShake) kind = "scared";
  else if (state.food.some(pellet => pellet.y >= 24) && !previous.food.some(pellet => pellet.y >= 24)) kind = "notice";
  if (kind) reaction = { kind, started: state.receivedAt };
}
let pose;
let previousFrame;
let lastFeedKey = "";
let noticeText = "";
let noticeUntil = 0;
let submittingDiary = false;
let connected = false;
const noFlow = { x: 0, y: 0 };

const water = createWater(canvas);
const frame = createFrameController(document.querySelector(".tank"), postCurrent, water.stir);
const motion = projector ? null : setupPhoneMotion(frame);
const draw = createRenderer(canvas, water);

async function tankRequest(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { ...options.headers, "X-Tank-Account": username },
  });
  if (response.status === 401) {
    privateTank.hidden = true;
    window.location.reload();
    throw new Error("Account changed");
  }
  return response;
}

function resizeTank() {
  canvas.width = narrowScreen.matches ? 168 : 240;
  canvas.height = narrowScreen.matches ? 176 : 112;
  water.resize();
}

function postCurrent(impulse) {
  if (projector) return Promise.resolve();
  return tankRequest("/api/current" + modeQuery, {
    method: "POST",
    signal: AbortSignal.timeout(2000),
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
    const response = await tankRequest("/api/diary");
    if (!response.ok) throw new Error();
    const data = await response.json();
    updateFeedUI(data.dailyFeed);
    renderDiaryEntries(data.entries ?? []);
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
    // Keep swimming between snapshots without extrapolating through an outage.
    const drift = target.broken ? 0 : Math.min(0.5, Math.max(0, now / 1000 - latestState.receivedAt));
    const targetX = target.x + (target.vx ?? 0) * drift;
    const targetY = target.y + (target.vy ?? 0) * drift;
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
    const dx = (targetX - pose.x) * follow;
    const dy = (targetY - pose.y) * follow;
    pose.x += dx;
    pose.y += dy;
    pose.distance += Math.hypot(dx, dy);
    pose.trailX += ((target.vx ?? 0) - pose.trailX) * trailing;
    pose.vy += ((target.vy ?? 0) - pose.vy) * follow;
    pose.contraction += ((target.contraction ?? 0) - pose.contraction) * follow;
    const righting = (target.angle ?? -water.gravity.angle) - pose.angle;
    pose.angle += Math.atan2(Math.sin(righting), Math.cos(righting)) * follow;
  }
  draw(latestState, pose, now / 1000, narrowScreen.matches, reaction);
  previousFrame = now;
  requestAnimationFrame(animate);
}

let rebirthing = false;
function updateParty(round, food) {
  document.querySelector("#party-time").textContent = `${round.started ? round.seconds : 30} 秒`;
  document.querySelector("#party-score").textContent = `吃下 ${round.score} / 3`;
  document.querySelector("#party-remaining").textContent = `剩餘飼料 ${round.remaining} 顆`;
  partyStart.disabled = partyRequestPending || round.playing;
  partyStart.textContent = round.started && !round.playing ? "下一局" : "開始挑戰";
  partyFeed.disabled = partyRequestPending || !round.playing || round.remaining === 0 || food.length > 0;
  if (round.finishTime !== null) {
    partyResult.textContent = `挑戰成功！用時 ${round.finishTime} 秒。`;
  } else if (round.started && !round.playing) {
    partyResult.textContent = `時間到！吃下 ${round.score} 顆。`;
  } else if (round.playing) {
    partyResult.textContent = food.some(pellet => pellet.returned_at) ? "吐出一顆！等水母游回去吃。"
      : food.length > 0 ? "飼料在缸裡，等水母吃到再餵下一顆。" : "";
  } else {
    partyResult.textContent = "等待開始";
  }
}

async function playParty(action) {
  partyRequestPending = true;
  partyStart.disabled = true;
  partyFeed.disabled = true;
  try {
    const response = await tankRequest("/api/party/" + action, {
      method: "POST",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok && response.status !== 409) throw new Error();
  } catch {
    status.textContent = "操作未確認，請等魚缸同步後再試。";
  } finally {
    partyRequestPending = false;
  }
}

partyStart.addEventListener("click", () => playParty("start"));
partyFeed.addEventListener("click", () => playParty("feed"));

function applyTankState(state) {
  const receivedAt = performance.now();
  state.receivedAt = receivedAt / 1000;
  state.frame.receivedAt = receivedAt;
  if (latestState && !state.jelly.broken &&
      (latestState.jelly.broken || latestState.generation !== state.generation)) pose = undefined;
  trackReaction(state);
  latestState = state;
  connected = true;
  if (state.round) {
    updateParty(state.round, state.food);
    status.textContent = "";
    return;
  }
  debugPanel.hidden = !state.debug;
  meter.value = state.satiety;
  value.textContent = state.satiety + " / 100";
  const burst = state.bursts?.at(-1);
  const crushing = Boolean(state.jelly.broken && !state.jelly.starved && burst && burst.age < (burst.crushSeconds ?? 0.28));
  rebirth.hidden = !state.jelly.broken || crushing;
  rebirth.disabled = rebirthing;
  updateFeedUI(state.dailyFeed);

  const nextFeedKey = `${state.dailyFeed?.date ?? ""}:${Boolean(state.dailyFeed?.claimed)}`;
  if (nextFeedKey !== lastFeedKey) {
    lastFeedKey = nextFeedKey;
    loadDiary();
  }

  status.classList.toggle("is-warning", crushing);
  if (crushing) {
    status.textContent = "阿巴，撒呦那啦！";
  } else if (state.food.some(pellet => pellet.returned_at)) {
    status.textContent = "水母吐出的飼料正在水裡漂浮";
  } else if (state.food.length > 0) {
    status.textContent = "飼料已由投餵口投入魚缸";
  } else if (noticeText && performance.now() < noticeUntil) {
    status.textContent = noticeText;
  } else {
    noticeText = "";
    status.textContent = "";
  }
}

debugPanel.addEventListener("click", async event => {
  const action = event.target.dataset.debug;
  if (!action || !connected || updatingDebug) return;
  updatingDebug = true;
  try {
    const response = await tankRequest("/api/debug/" + action, {
      method: "POST",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      const data = await response.json();
      setNotice(data.error ?? "調試操作失敗。");
      return;
    }
    setNotice(action === "reset-diary" ? "今日飼料領取次數已重置。" : "飽食度已調整。");
  } catch {
    setNotice("操作逾時，請先查看魚缸狀態。");
  } finally {
    updatingDebug = false;
  }
});

function startTankSync() {
  if (!window.EventSource) {
    refresh();
    return;
  }
  const stream = new EventSource("/api/stream?account=" + encodeURIComponent(username) +
    (partyMode ? "&mode=party" : ""));
  let deadline = setTimeout(usePolling, 5000);
  function usePolling() {
    clearTimeout(deadline);
    stream.close();
    refresh();
  }
  stream.onerror = usePolling;
  stream.onmessage = event => {
    clearTimeout(deadline);
    deadline = setTimeout(usePolling, 5000);
    applyTankState(JSON.parse(event.data));
  };
}

async function refresh() {
  const startedAt = performance.now();
  try {
    const response = await tankRequest("/api/state" + modeQuery, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error();
    const state = await response.json();
    applyTankState(state);
  } catch {
    connected = false;
    status.classList.remove("is-warning");
    diarySubmit.disabled = true;
    rebirth.disabled = true;
    partyStart.disabled = true;
    partyFeed.disabled = true;
    status.textContent = "無法連到水母缸，正在重試。";
  } finally {
    const shared = latestState?.frame;
    const moving = shared?.owner || shared?.spin || shared?.angle || shared?.x || shared?.y
      || latestState?.wave?.pressure > 0.02 || latestState?.food.length || latestState?.bursts?.length;
    const interval = moving ? 80 : 200;
    const delay = connected ? Math.max(50, interval - (performance.now() - startedAt)) : 1000;
    setTimeout(refresh, delay);
  }
}

rebirth.addEventListener("click", async () => {
  rebirthing = true;
  rebirth.disabled = true;
  try {
    const response = await tankRequest("/api/rebirth", { method: "POST" });
    if (response.ok) rebirth.hidden = true;
    else if (response.status !== 409) throw new Error();
  } catch {
    status.textContent = "水母重生失敗，請稍後重試。";
  } finally {
    rebirthing = false;
  }
});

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
    const response = await tankRequest("/api/diary", {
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

accountForm.addEventListener("submit", async event => {
  event.preventDefault();
  const fields = new FormData(accountForm);
  const buttons = accountForm.querySelectorAll("button");
  buttons.forEach(button => { button.disabled = true; });
  try {
    const action = event.submitter?.value === "register" ? "register" : "login";
    const response = await fetch(`/api/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(fields)),
    });
    if (response.ok) {
      window.location.reload();
      return;
    }
    accountStatus.textContent = (await response.json()).error;
  } catch {
    accountStatus.textContent = "無法連線，請稍後再試。";
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
});

logout.addEventListener("click", async () => {
  logout.disabled = true;
  try {
    const response = await tankRequest("/api/logout", { method: "POST" });
    if (!response.ok) throw new Error();
    privateTank.hidden = true;
    window.location.reload();
  } catch {
    setNotice("登出失敗，請稍後重試。");
    logout.disabled = false;
  }
});

async function start() {
  try {
    const response = await fetch("/api/session");
    if (response.status === 401) {
      accountPanel.hidden = false;
      return;
    }
    if (!response.ok) throw new Error();
    ({ username } = await response.json());
    document.querySelector("#signed-in-user").textContent = username;
    privateTank.hidden = false;
    narrowScreen.addEventListener("change", resizeTank);
    resizeTank();
    requestAnimationFrame(animate);
    startTankSync();
    motion?.enable();
  } catch {
    accountPanel.hidden = false;
    accountStatus.textContent = "無法連到水母缸，請稍後再試。";
  }
}

start();

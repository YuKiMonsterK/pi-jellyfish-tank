import { createFrameController } from "./tank-frame.js?v=shared-tank";
import { createWater } from "./tank-water.js?v=shared-tank-2";
import { createRenderer } from "./tank-renderer.js?v=shared-tank";

const canvas = document.querySelector("canvas");
const button = document.querySelector("button");
const status = document.querySelector('[role="status"]');
const meter = document.querySelector("meter");
const value = document.querySelector("#value");
const narrowScreen = matchMedia("(max-width: 600px)");

let latestState;
let pose;
let previousFrame;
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

let feeding = false;
async function refresh() {
  try {
    const response = await fetch("/api/state");
    if (!response.ok) throw new Error();
    const state = await response.json();
    latestState = state;
    meter.value = state.satiety;
    value.textContent = state.satiety + " / 100";
    button.disabled = feeding || state.food.length > 0;
    status.textContent = state.food.length ? "飼料已投入" : "";
  } catch {
    button.disabled = true;
    status.textContent = "無法連到水母缸，正在重試。";
  } finally {
    const shared = latestState?.frame;
    const moving = shared?.owner || shared?.spin || shared?.angle
      || latestState?.wave?.pressure > 0.02 || latestState?.food.length;
    setTimeout(refresh, moving ? 80 : 200);
  }
}

button.addEventListener("click", async () => {
  feeding = true;
  button.disabled = true;
  try {
    await fetch("/api/feed", { method: "POST" });
  } catch {
    status.textContent = "投餵連線失敗，請稍後重試。";
  } finally {
    feeding = false;
  }
});

narrowScreen.addEventListener("change", resizeTank);
resizeTank();
requestAnimationFrame(animate);
refresh();

export function setupPhoneMotion(button, frame) {
  let enabled = false;
  let userDisabled = false;
  let permissionGranted = false;
  let starting = false;
  let waitingGesture = false;
  let neutral, lastTime, angle;
  let timeout;
  const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));

  function stop(label = "啟用手機感測") {
    enabled = false;
    clearTimeout(timeout);
    window.removeEventListener("devicemotion", onMotion);
    frame.releaseSensor();
    button.textContent = label;
    button.setAttribute("aria-pressed", "false");
  }

  function reset() {
    neutral = lastTime = undefined;
    angle = 0;
    frame.releaseSensor();
  }

  function onMotion(event) {
    const gravity = event.accelerationIncludingGravity;
    if (!Number.isFinite(gravity?.x) || !Number.isFinite(gravity?.y)) return;
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      stop();
      if (!userDisabled) startSensor({ auto: true });
    }, 1800);
    const rotation = (screen.orientation?.angle ?? window.orientation ?? 0) * Math.PI / 180;
    const cos = Math.cos(rotation), sin = Math.sin(rotation);
    const lateral = gravity.x * cos - gravity.y * sin;
    if (neutral === undefined) neutral = lateral;
    const dt = lastTime === undefined ? 0 : Math.min((event.timeStamp - lastTime) / 1000, 0.05);
    lastTime = event.timeStamp;
    const target = clamp((lateral - neutral) / 9.81, 1.1);
    const twist = Number.isFinite(event.rotationRate?.gamma) ? event.rotationRate.gamma : 0;
    const turn = clamp(twist * Math.PI / 180, 12) * dt;
    const next = clamp(angle + turn * 0.35 + (target - angle) * (1 - Math.exp(-dt * 10)), 1.2);
    const linear = event.acceleration;
    const ax = Number.isFinite(linear?.x) ? linear.x : 0;
    const ay = Number.isFinite(linear?.y) ? linear.y : 0;
    const shake = (value, deadzone) => Math.sign(value) * Math.max(0, Math.abs(value) - deadzone);
    const force = (next - angle) * 390 + clamp(shake(ax * cos - ay * sin, 1.5), 22) * dt * 310;
    const lift = clamp(shake(ax * sin + ay * cos, 1.5), 18) * dt * 145;
    angle = next;
    frame.moveWithSensor(angle, force, lift, event.timeStamp);
  }

  function clearGestureWait() {
    if (!waitingGesture) return;
    waitingGesture = false;
    document.removeEventListener("touchend", onFirstGesture, true);
    document.removeEventListener("click", onFirstGesture, true);
  }

  function onFirstGesture(event) {
    if (button.contains(event.target)) return;
    clearGestureWait();
    if (!enabled && !userDisabled) startSensor({ auto: false });
  }

  function armGestureFallback() {
    if (waitingGesture) return;
    waitingGesture = true;
    button.textContent = "輕觸畫面啟用手機感測";
    document.addEventListener("touchend", onFirstGesture, true);
    document.addEventListener("click", onFirstGesture, true);
  }

  async function startSensor({ auto = false } = {}) {
    if (enabled || starting) return;
    if (!window.isSecureContext) {
      button.textContent = "手機感測需要 HTTPS";
      return;
    }
    const motion = window.DeviceMotionEvent;
    if (!motion) {
      button.textContent = "此瀏覽器無法讀取動作感測器";
      return;
    }
    const needsPermission = typeof motion.requestPermission === "function" && !permissionGranted;
    if (auto && needsPermission) {
      // iOS Safari rejects DeviceMotionEvent.requestPermission() outside a user gesture.
      armGestureFallback();
      return;
    }
    clearGestureWait();
    starting = true;
    button.disabled = true;
    try {
      if (needsPermission) {
        if (await motion.requestPermission() !== "granted") {
          throw new Error("Motion permission denied");
        }
        permissionGranted = true;
      }
      reset();
      enabled = true;
      window.addEventListener("devicemotion", onMotion);
      button.textContent = "關閉手機感測";
      button.setAttribute("aria-pressed", "true");
      timeout = setTimeout(() => {
        stop(auto ? "啟用手機感測" : "未收到感測資料，點此重試");
      }, 2500);
    } catch {
      stop(auto ? "啟用手機感測" : "感測權限未開啟，點此重試");
    } finally {
      starting = false;
      button.disabled = false;
    }
  }

  button.addEventListener("click", () => {
    if (enabled) {
      userDisabled = true;
      clearGestureWait();
      return stop();
    }
    userDisabled = false;
    startSensor({ auto: false });
  });
  screen.orientation?.addEventListener("change", reset);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && enabled) stop();
    else if (!document.hidden && !enabled && !userDisabled) startSensor({ auto: true });
  });
  window.addEventListener("pagehide", () => stop());

  return {
    enable() {
      if (!userDisabled) startSensor({ auto: true });
    },
  };
}

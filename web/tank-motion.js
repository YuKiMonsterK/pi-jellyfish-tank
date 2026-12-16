export function setupPhoneMotion(frame) {
  let enabled = false;
  let permissionGranted = false;
  let starting = false;
  let waitingGesture = false;
  let gravitySign, lastTime, angle;
  let filteredX, filteredY;
  let timeout;
  const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));

  function stop() {
    enabled = false;
    clearTimeout(timeout);
    window.removeEventListener("devicemotion", onMotion);
    frame.releaseSensor();
  }

  function reset() {
    gravitySign = lastTime = filteredX = filteredY = undefined;
    angle = 0;
    frame.releaseSensor();
  }

  function onMotion(event) {
    const gravity = event.accelerationIncludingGravity;
    const linear = event.acceleration;
    const hasGravity = Number.isFinite(gravity?.x) && Number.isFinite(gravity?.y);
    if (!hasGravity && !Number.isFinite(linear?.x) && !Number.isFinite(linear?.y) && !Number.isFinite(linear?.z)) return;
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      stop();
      startSensor();
    }, 1800);
    const rotation = (screen.orientation?.angle ?? window.orientation ?? 0) * Math.PI / 180;
    const cos = Math.cos(rotation), sin = Math.sin(rotation);
    if (gravitySign === undefined && hasGravity) {
      const vertical = gravity.x * sin + gravity.y * cos;
      if (Math.abs(vertical) > 3) gravitySign = vertical >= 0 ? -1 : 1;
    }
    const sign = gravitySign ?? -1;
    const dt = lastTime === undefined ? 0 : Math.max(0, Math.min((event.timeStamp - lastTime) / 1000, 0.05));
    lastTime = event.timeStamp;
    let fallbackX = 0, fallbackY = 0;
    if (hasGravity) {
      filteredX ??= gravity.x;
      filteredY ??= gravity.y;
      const follow = 1 - Math.exp(-dt * 4);
      filteredX += (gravity.x - filteredX) * follow;
      filteredY += (gravity.y - filteredY) * follow;
      fallbackX = gravity.x - filteredX;
      fallbackY = gravity.y - filteredY;
    }
    const lateral = hasGravity ? (filteredX * cos - filteredY * sin) * sign : 0;
    const down = hasGravity ? -(filteredX * sin + filteredY * cos) * sign : 0;
    const target = !hasGravity ? angle : Math.hypot(lateral, down) > 2 ? Math.atan2(lateral, down) : 0;
    const delta = Math.atan2(Math.sin(target - angle), Math.cos(target - angle));
    const turn = delta * (1 - Math.exp(-dt * 12));
    const ax = Number.isFinite(linear?.x) ? linear.x : fallbackX;
    const ay = Number.isFinite(linear?.y) ? linear.y : fallbackY;
    const az = Number.isFinite(linear?.z) ? linear.z : 0;
    const shake = (value, deadzone) => Math.sign(value) * Math.max(0, Math.abs(value) - deadzone);
    const axScreen = (ax * cos - ay * sin) * sign;
    const ayScreen = -(ax * sin + ay * cos) * sign;
    const force = turn * 390 + clamp(shake(axScreen, 1.25), 22) * dt * 405;
    const lift = clamp(shake(ayScreen + 0.55 * az, 1.25), 18) * dt * 190;
    const strength = Math.min(22, Math.max(0, Math.hypot(ax, ay, az) - 2)) * dt * 405;
    angle = Math.atan2(Math.sin(angle + turn), Math.cos(angle + turn));
    frame.moveWithSensor(angle, force, lift, event.timeStamp, strength);
  }

  function clearGestureWait() {
    if (!waitingGesture) return;
    waitingGesture = false;
    document.removeEventListener("touchend", onFirstGesture, true);
    document.removeEventListener("click", onFirstGesture, true);
  }

  function onFirstGesture() {
    clearGestureWait();
    if (!enabled) startSensor();
  }

  function armGestureFallback() {
    if (waitingGesture) return;
    waitingGesture = true;
    document.addEventListener("touchend", onFirstGesture, true);
    document.addEventListener("click", onFirstGesture, true);
  }

  async function startSensor() {
    if (enabled || starting) return;
    if (!window.isSecureContext || !window.DeviceMotionEvent) return;
    const motion = window.DeviceMotionEvent;
    const needsPermission = typeof motion.requestPermission === "function" && !permissionGranted;
    starting = true;
    try {
      if (needsPermission) {
        if (await motion.requestPermission() !== "granted") return;
        permissionGranted = true;
      }
      clearGestureWait();
      reset();
      enabled = true;
      window.addEventListener("devicemotion", onMotion);
      timeout = setTimeout(() => {
        stop();
        armGestureFallback();
      }, 2500);
    } catch {
      if (needsPermission) armGestureFallback();
      stop();
    } finally {
      starting = false;
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && enabled) stop();
    else if (!document.hidden && !enabled) startSensor();
  });
  window.addEventListener("pagehide", stop);

  return {
    enable: startSensor,
  };
}

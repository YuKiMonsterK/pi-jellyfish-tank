export function setupPhoneMotion(frame) {
  let enabled = false;
  let permissionGranted = false;
  let starting = false;
  let waitingGesture = false;
  let gravitySign, neutral, lastTime, angle;
  let timeout;
  const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));

  function stop() {
    enabled = false;
    clearTimeout(timeout);
    window.removeEventListener("devicemotion", onMotion);
    frame.releaseSensor();
  }

  function reset() {
    gravitySign = neutral = lastTime = undefined;
    angle = 0;
    frame.releaseSensor();
  }

  function onMotion(event) {
    const gravity = event.accelerationIncludingGravity;
    if (!Number.isFinite(gravity?.x) || !Number.isFinite(gravity?.y)) return;
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      stop();
      startSensor();
    }, 1800);
    const rotation = (screen.orientation?.angle ?? window.orientation ?? 0) * Math.PI / 180;
    const cos = Math.cos(rotation), sin = Math.sin(rotation);
    if (gravitySign === undefined) {
      const vertical = gravity.x * sin + gravity.y * cos;
      if (Math.abs(vertical) > 2) gravitySign = vertical >= 0 ? -1 : 1;
      else gravitySign = typeof window.DeviceMotionEvent?.requestPermission === "function" ? 1 : -1;
    }
    const lateral = (gravity.x * cos - gravity.y * sin) * gravitySign;
    if (neutral === undefined) neutral = lateral;
    const dt = lastTime === undefined ? 0 : Math.min((event.timeStamp - lastTime) / 1000, 0.05);
    lastTime = event.timeStamp;
    const target = clamp((lateral - neutral) / 9.81, 1.1);
    const next = clamp(angle + (target - angle) * (1 - Math.exp(-dt * 12)), 1.2);
    const linear = event.acceleration;
    const ax = Number.isFinite(linear?.x) ? linear.x : 0;
    const ay = Number.isFinite(linear?.y) ? linear.y : 0;
    const shake = (value, deadzone) => Math.sign(value) * Math.max(0, Math.abs(value) - deadzone);
    const axScreen = (ax * cos - ay * sin) * gravitySign;
    const ayScreen = -(ax * sin + ay * cos) * gravitySign;
    const force = (next - angle) * 390 + clamp(shake(axScreen, 1.5), 22) * dt * 310;
    const lift = clamp(shake(ayScreen, 1.5), 18) * dt * 145;
    angle = next;
    frame.moveWithSensor(angle, force, lift, event.timeStamp);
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
      timeout = setTimeout(stop, 2500);
    } catch {
      if (needsPermission) armGestureFallback();
      stop();
    } finally {
      starting = false;
    }
  }

  screen.orientation?.addEventListener("change", reset);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && enabled) stop();
    else if (!document.hidden && !enabled) startSensor();
  });
  window.addEventListener("pagehide", stop);

  return {
    enable: startSensor,
  };
}

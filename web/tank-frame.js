export function createFrameController(tank, postCurrent, stirWater) {
  const owner = Array.from(crypto.getRandomValues(new Uint32Array(2)), n => n.toString(36)).join("-");
  const view = { x: 0, y: 0, angle: 0, spin: 0 };
  const input = { x: 0, y: 0, force: 0, lift: 0 };
  let sensorAngle = 0;
  let sharedFrame;
  let drag;
  let release;
  let localReturn;
  let sending = false;
  let lastSent = -Infinity;

  function clamp(value, limit) {
    return Math.max(-limit, Math.min(limit, value));
  }

  function render() {
    tank.style.setProperty("--tank-x", view.x * innerWidth + "px");
    tank.style.setProperty("--tank-y", view.y * innerHeight + "px");
    tank.style.setProperty("--tank-angle", view.angle + "rad");
  }

  function flush(now) {
    if (sending || (!drag && !release)) return;
    const active = input.x || input.y || input.force || input.lift;
    if (!release && now - lastSent < (active ? 65 : 230)) return;
    const ending = release;
    const frame = ending ?? { ...view, owner, held: true, vx: drag.vx, vy: drag.vy };
    const packet = {
      x: +input.x.toFixed(2),
      y: +input.y.toFixed(2),
      wave: { force: +input.force.toFixed(2), lift: +input.lift.toFixed(2) },
      frame,
    };
    Object.assign(input, { x: 0, y: 0, force: 0, lift: 0 });
    lastSent = now;
    sending = true;
    postCurrent(packet).then(response => {
      if (response.status === 409 && drag) clearDrag();
    }).catch(() => {
      // The Pi releases the frame if the input connection is lost.
    }).finally(() => {
      if (ending === release) release = undefined;
      sending = false;
      if (release) flush(performance.now());
    });
  }

  function update(dt, now, snapshot) {
    sharedFrame = snapshot;
    if (localReturn && (release || !snapshot || snapshot.owner === owner)) {
      localReturn.vx += (-view.x * 17 - localReturn.vx * 8) * dt;
      localReturn.vy += (-view.y * 17 - localReturn.vy * 8) * dt;
      view.x += localReturn.vx * dt;
      view.y += localReturn.vy * dt;
      const angle = Math.atan2(Math.sin(view.angle), Math.cos(view.angle));
      view.spin += (-angle * 16 - view.spin * 7) * dt;
      view.angle += view.spin * dt;
    } else if (!drag && snapshot) {
      localReturn = undefined;
      const follow = 1 - Math.exp(-dt * 24);
      const age = snapshot.owner ? 0 : Math.min(0.5, Math.max(0, (now - snapshot.receivedAt) / 1000));
      // Ease the extrapolation so late snapshots cannot send the frame flying past center.
      const travel = (1 - Math.exp(-age * 6)) / 6;
      const turn = snapshot.angle + snapshot.spin * travel - view.angle;
      view.angle += Math.atan2(Math.sin(turn), Math.cos(turn)) * follow;
      view.x += (snapshot.x + (snapshot.vx ?? 0) * travel - view.x) * follow;
      view.y += (snapshot.y + (snapshot.vy ?? 0) * travel - view.y) * follow;
      view.spin = snapshot.spin;
      if (!snapshot.angle && !snapshot.spin && Math.abs(Math.sin(view.angle / 2)) < 0.001) view.angle = 0;
      if (!snapshot.x && Math.abs(view.x) < 0.0002) view.x = 0;
      if (!snapshot.y && Math.abs(view.y) < 0.0002) view.y = 0;
    }
    if (drag?.id !== null) sensorAngle *= Math.exp(-dt * 11);
    if (Math.abs(sensorAngle) < 0.001) sensorAngle = 0;
    flush(now);
    render();
    return { ...view, angle: view.angle + sensorAngle };
  }

  tank.addEventListener("pointerdown", event => {
    if (event.target !== tank || event.pointerType !== "mouse" || event.button !== 0 || drag || release) return;
    if (sharedFrame?.owner && sharedFrame.owner !== owner) return;
    localReturn = undefined;
    const bounds = tank.getBoundingClientRect();
    const x = event.clientX - (bounds.left + bounds.width / 2);
    const y = event.clientY - (bounds.top + bounds.height / 2);
    const localX = x * Math.cos(view.angle) + y * Math.sin(view.angle);
    const localY = y * Math.cos(view.angle) - x * Math.sin(view.angle);
    if (Math.abs(localX) > tank.clientWidth / 2 || Math.abs(localY) > tank.clientHeight / 2) return;
    view.spin = 0;
    drag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      centerX: event.clientX - x - view.x * innerWidth,
      centerY: event.clientY - y - view.y * innerHeight,
      time: event.timeStamp,
      vx: 0,
      vy: 0,
    };
    lastSent = -Infinity;
    tank.setPointerCapture(event.pointerId);
    tank.classList.add("is-dragging");
    event.preventDefault();
    flush(performance.now());
  });

  window.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    const x = drag.x - drag.centerX - view.x * innerWidth;
    const y = drag.y - drag.centerY - view.y * innerHeight;
    const radius = Math.max(28, Math.hypot(x, y));
    const turn = Math.atan2(x * dy - y * dx, x * (x + dx) + y * (y + dy));
    const dt = Math.max(0.008, Math.min(0.08, (event.timeStamp - drag.time) / 1000));
    const radial = (x * dx + y * dy) / radius;
    const nextX = clamp(view.x + x / radius * radial / innerWidth, 0.18);
    const nextY = clamp(view.y + y / radius * radial / innerHeight, 0.16);
    const shiftX = (nextX - view.x) * innerWidth;
    const shiftY = (nextY - view.y) * innerHeight;
    view.spin = 0.35 * view.spin + 0.65 * clamp(turn / dt, 15);
    drag.vx = clamp(shiftX / dt, 450) / innerWidth;
    drag.vy = clamp(shiftY / dt, 450) / innerHeight;
    view.angle += turn;
    view.x = nextX;
    view.y = nextY;
    input.force += turn * 390 - shiftX * 1.6;
    input.lift -= shiftY * 1.8;
    stirWater(turn * 390 - shiftX * 1.6, -shiftY * 1.8);
    input.x += turn * 18 - shiftX * 0.55;
    input.y -= shiftY * 0.55;
    drag.x = event.clientX;
    drag.y = event.clientY;
    drag.time = event.timeStamp;
    render();
    flush(performance.now());
  });

  function clearDrag() {
    const id = drag.id;
    drag = undefined;
    tank.classList.remove("is-dragging");
    if (id !== null && tank.hasPointerCapture(id)) tank.releasePointerCapture(id);
  }

  function endDrag(event) {
    if (drag?.id !== event.pointerId) return;
    const heldStill = event.timeStamp - drag.time > 100 || event.type !== "pointerup";
    releaseDrag(heldStill);
  }

  function releaseDrag(heldStill) {
    release = {
      ...view,
      owner,
      held: false,
      vx: heldStill ? 0 : drag.vx,
      vy: heldStill ? 0 : drag.vy,
      spin: heldStill ? 0 : view.spin,
    };
    localReturn = { vx: release.vx, vy: release.vy };
    view.spin = release.spin;
    clearDrag();
    flush(performance.now());
  }

  function moveWithSensor(angle, force, lift, now) {
    if (release || (drag && drag.id !== null) || (sharedFrame?.owner && sharedFrame.owner !== owner)) return;
    if (!drag) {
      if (Math.abs(angle) < 0.025 && Math.abs(force) < 3 && Math.abs(lift) < 3) return;
      drag = { id: null, time: now, vx: 0, vy: 0 };
      localReturn = undefined;
    }
    sensorAngle = angle;
    drag.time = now;
    input.force += force;
    input.lift += lift;
    input.x += force / 22;
    input.y += lift / 10;
    stirWater(force, lift);
    flush(now);
  }

  window.addEventListener("pointerup", endDrag);
  window.addEventListener("pointercancel", endDrag);
  tank.addEventListener("lostpointercapture", endDrag);
  return {
    update, moveWithSensor,
    releaseSensor() {
      sensorAngle = 0;
      if (drag?.id === null) releaseDrag(true);
    },
  };
}

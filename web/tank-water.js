export function createWater(canvas) {
  const surfaceLevel = 24;
  const wave = Array.from({ length: 41 }, () => ({ height: 0, speed: 0 }));
  const localWave = wave.map(() => ({ height: 0, speed: 0 }));
  const crestHeights = new Float64Array(wave.length);
  const depthBins = new Uint16Array(512);
  const gravity = { angle: 0, x: 0, y: 1, span: 120, waterline: 0 };
  const wallWash = [0, 0];
  const wallContact = [null, null];
  const lastSplash = [-Infinity, -Infinity];
  const droplets = [];
  const tracers = [];
  let waterPush = 0;
  let waterPressure = 0;

  function clamp(value, low, high) {
    return Math.max(low, Math.min(high, value));
  }

  function tangentAt(x, y) {
    return (x - canvas.width / 2) * gravity.y - (y - canvas.height / 2) * gravity.x;
  }

  function wavePosition(x, y) {
    return clamp((1 + tangentAt(x, y) / gravity.span) / 2, 0, 1) * (wave.length - 1);
  }

  function waterElevation(x, y) {
    const position = wavePosition(x, y);
    const index = Math.min(Math.floor(position), wave.length - 2);
    const a = crestHeights[index];
    const b = crestHeights[index + 1];
    const ripple = a + (b - a) * (position - index);
    return (x - canvas.width / 2) * gravity.x + (y - canvas.height / 2) * gravity.y - ripple;
  }

  function waterDepth(x, y) {
    return waterElevation(x, y) - gravity.waterline;
  }

  function updateWaterline(dt, angle) {
    const turn = angle - gravity.angle;
    gravity.angle += Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-dt * 11));
    gravity.x = Math.sin(gravity.angle);
    gravity.y = Math.cos(gravity.angle);
    gravity.span = (Math.abs(gravity.y) * canvas.width + Math.abs(gravity.x) * canvas.height) / 2;
    wave.forEach((column, index) => {
      crestHeights[index] = 25 * Math.tanh((column.height + localWave[index].height) / 25);
    });

    // Keep the same air area when the tank tilts or turns upside down.
    depthBins.fill(0);
    for (let y = 1; y < canvas.height; y += 2) {
      for (let x = 1; x < canvas.width; x += 2) {
        depthBins[Math.floor(waterElevation(x, y) + 256)]++;
      }
    }
    let air = canvas.width * surfaceLevel / 4;
    for (let bin = 0; bin < depthBins.length; bin++) {
      if (air < depthBins[bin]) {
        gravity.waterline = bin - 256 + air / depthBins[bin];
        break;
      }
      air -= depthBins[bin];
    }
  }

  function findWallContacts() {
    const width = canvas.width;
    const height = canvas.height;
    wallContact.fill(null);
    for (const [x, y, dx, dy, length, nx, ny] of [
      [0, 0, 1, 0, width, 0, 1],
      [0, height, 1, 0, width, 0, -1],
      [0, 0, 0, 1, height, 1, 0],
      [width, 0, 0, 1, height, -1, 0],
    ]) {
      let previous = waterDepth(x, y);
      for (let distance = 2; distance <= length; distance += 2) {
        const px = x + dx * distance;
        const py = y + dy * distance;
        const depth = waterDepth(px, py);
        if ((depth >= 0) !== (previous >= 0)) {
          const u = tangentAt(px, py);
          const side = u < 0 ? 0 : 1;
          const contact = wallContact[side];
          if (!contact || Math.abs(u) > Math.abs(contact.u)) wallContact[side] = { x: px, y: py, nx, ny, u };
        }
        previous = depth;
      }
    }
  }

  function stir(force, lift) {
    localWave.forEach((column, i) => {
      const side = 2 * i / (localWave.length - 1) - 1;
      column.speed = clamp(column.speed + force * side + lift * (1 / 3 - side ** 2), -130, 130);
    });
  }

  function update(dt, now, frame, snapshot) {
    // The Pi advances the wave. This only blends the last received positions and velocities.
    const follow = 1 - Math.exp(-dt * 22);
    if (snapshot?.heights.length === wave.length && snapshot.speeds.length === wave.length) {
      wave.forEach((column, i) => {
        column.height += (snapshot.heights[i] - column.height) * follow;
        column.speed += (snapshot.speeds[i] - column.speed) * follow;
      });
    }
    for (const column of localWave) {
      column.speed = (column.speed - column.height * dt * 50) * Math.exp(-dt * 11);
      column.height += column.speed * dt;
    }
    updateWaterline(dt, frame.angle);
    findWallContacts();

    for (const side of [0, 1]) {
      wallWash[side] *= Math.exp(-dt * 3.4);
      const contact = wallContact[side];
      if (!contact) continue;
      const index = Math.round(wavePosition(contact.x, contact.y));
      const impact = Math.max(-wave[index].speed - localWave[index].speed, Math.abs(frame.spin) * 6);
      if (now - lastSplash[side] > 0.15 && impact > 38) {
        lastSplash[side] = now;
        const power = clamp(impact / 135, 0.5, 1);
        wallWash[side] = Math.max(wallWash[side], 0.7 + power * 0.3);
        const count = Math.min(144 - droplets.length, Math.round(21 + power * 17));
        for (let i = 0; i < count; i++) {
          const fan = i / Math.max(1, count - 1);
          const inward = 44 + fan * (128 + power * 70);
          const upward = 64 + power * 64 + (1 - fan) * 58 + (i % 4) * 9;
          droplets.push({
            x: contact.x + contact.nx * (3 + fan * 10),
            y: contact.y + contact.ny * (3 + fan * 10),
            vx: contact.nx * inward - gravity.x * upward,
            vy: contact.ny * inward - gravity.y * upward,
            size: i % 5 === 0 ? 3 : 1 + i % 2,
            life: 0.46 + fan * 0.25,
            age: 0,
          });
        }
      }
    }
    for (let i = droplets.length - 1; i >= 0; i--) {
      const drop = droplets[i];
      drop.vx += gravity.x * 430 * dt;
      drop.vy += gravity.y * 430 * dt;
      drop.x += drop.vx * dt;
      drop.y += drop.vy * dt;
      drop.life -= dt;
      drop.age += dt;
      if (drop.x < 1 || drop.x > canvas.width - 1) {
        drop.x = clamp(drop.x, 1, canvas.width - 1);
        drop.vx *= -0.3;
      }
      if (drop.y < 1 || drop.y > canvas.height - 1) {
        drop.y = clamp(drop.y, 1, canvas.height - 1);
        drop.vy *= -0.3;
      }
      if (drop.life <= 0 || (drop.age > 0.12 && waterDepth(drop.x, drop.y) > 3)) {
        droplets.splice(i, 1);
      }
    }

    waterPush += ((snapshot?.push ?? 0) - waterPush) * follow;
    waterPressure += ((snapshot?.pressure ?? 0) - waterPressure) * follow;
  }

  function resetTracers() {
    tracers.length = 0;
    const add = (x, y, line) => tracers.push({
      x, y, line, driftX: 0, driftY: 0, vx: 0, vy: 0, length: 8,
    });
    const columns = Math.round(canvas.width / 26);
    for (const row of [0.30, 0.50, 0.70]) {
      for (let i = 0; i < columns; i++) {
        add((i + 0.5) * canvas.width / columns, canvas.height * row + (i % 3 - 1) * 3, true);
      }
    }
    for (let i = 0; i < 17; i++) {
      add(4 + (i * 43 + 17) % (canvas.width - 8), 27 + (i * 17) % (canvas.height - 37), false);
    }
  }

  function updateTracers(dt, flow) {
    const follow = 1 - Math.exp(-dt * 6);
    for (const tracer of tracers) {
      const x = tracer.x + tracer.driftX;
      const y = tracer.y + tracer.driftY;
      const side = x / canvas.width * 2 - 1;
      const depth = y / canvas.height;
      const column = wave[Math.round(wavePosition(x, y))];
      const surge = clamp(column.speed * 0.13, -24, 24);
      // Slow down at the walls and turn the flow into a return current near the floor.
      const across = waterPush * 78 * (1 - 1.85 * depth ** 2) * (1 - side ** 2);
      const down = (waterPush * side * 58 + flow.y * 0.8) * 4 * depth * (1 - depth);
      tracer.vx += (across + surge * gravity.x - tracer.vx) * follow;
      tracer.vy += (down + surge * gravity.y - tracer.vy) * follow;
      tracer.driftX = clamp(x + tracer.vx * dt, 3, canvas.width - 3) - tracer.x;
      tracer.driftY = clamp(y + tracer.vy * dt, 3, canvas.height - 4) - tracer.y;
      tracer.length = clamp(8 + Math.hypot(tracer.vx, tracer.vy) * 0.22, 8, 22);
    }
  }

  function resize() {
    droplets.length = 0;
    resetTracers();
  }

  return {
    update, updateTracers, resize, waterDepth, tangentAt, stir,
    gravity, wallContact, wallWash, droplets, tracers,
    get push() { return waterPush; },
    get pressure() { return waterPressure; },
  };
}

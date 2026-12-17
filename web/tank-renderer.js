export function createRenderer(canvas, water) {
  const ctx = canvas.getContext("2d");
  const jellySprite = document.createElement("canvas");
  jellySprite.width = 104;
  jellySprite.height = 88;
  const jellyCtx = jellySprite.getContext("2d");

  const cap = [
    ".........OOOOOO.........",
    "......OOOPPPPPPOOO......",
    "....OOPHHPPPPPPPPPOO....",
    "...OPPHHPPPPPPPPPPPPO...",
    "..OPPHHPPPPPPPPPPPPPPO..",
    ".OPPHPPPPPPPPPPPPPPPPPO.",
    ".OPPPPPPPPPPPPPPPPPPPPO.",
    "OPPPPPDDPPPPPPDDPPPPPPPO",
    "OPPPPPDDPPPPPPDDPPPPPPPO",
    ".OPPPPPPPPPPPPPPPPPPPPO.",
    "..OOOOOOOOOOOOOOOOOOOO..",
  ];
  const jellyPalettes = [
    { O: "#594786", P: "#d99ae8", H: "#ffe4ff", D: "#442b61", T: "#a06abf" },
    { O: "#316c72", P: "#83dcc8", H: "#ddfff2", D: "#184c58", T: "#46a994" },
    { O: "#a55d53", P: "#f5ac87", H: "#fff0c8", D: "#733d54", T: "#d77c77" },
  ];
  function jellyColors(generation = 0, rgb) {
    if (!rgb) return jellyPalettes[generation % jellyPalettes.length];
    const shade = (factor, offset = 0) =>
      `rgb(${rgb.map(channel => Math.round(channel * factor + offset)).join(", ")})`;
    return { O: shade(0.48), P: shade(1), H: shade(0.45, 140), D: shade(0.29), T: shade(0.76) };
  }

  function drawSurface(height, now) {
    pixel(0, 0, canvas.width, height, "#cdf2fa");
    for (let y = 0; y < height; y += 2) {
      let start = 0;
      let color = "";
      for (let x = 0; x < canvas.width; x += 2) {
        const depth = water.waterDepth(x + 1, y + 1);
        let next = "";
        if (depth >= 0) {
          next = depth < 2 ? "#428eb7" : "#a6e1f5";
          if (depth >= 2 && depth < 16) {
            const u = water.tangentAt(x, y);
            const side = u < 0 ? 0 : 1;
            const contact = water.wallContact[side];
            const wash = contact ? water.wallWash[side] * Math.exp(-Math.abs(u - contact.u) / 30) : 0;
            const foam = 3 + wash * (10 + 4 * Math.sin(u * 0.5 - now * 17));
            if (depth < foam) next = "#e5faff";
            else if (depth < foam + wash * 3) next = "#74bcdc";
          }
        }
        if (next !== color) {
          if (color) pixel(start, y, x - start, 2, color);
          start = x;
          color = next;
        }
      }
      if (color) pixel(start, y, canvas.width - start, 2, color);
    }
  }

  function pixel(x, y, width, height, color) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), width, height);
  }

  function drawTracers() {
    for (const tracer of water.tracers) {
      const x = tracer.x + tracer.driftX;
      const y = tracer.y + tracer.driftY;
      if (water.waterDepth(x, y) < 6) continue;
      if (!tracer.line) {
        pixel(x, y, 2, 2, "#d6f3fc");
        continue;
      }
      const speed = Math.hypot(tracer.vx, tracer.vy);
      const lean = Math.min(1, speed / 15);
      const vx = 1 - lean + Math.abs(tracer.vx) / Math.max(1, speed) * lean;
      const vy = tracer.vy / Math.max(1, speed) * lean * (tracer.vx < 0 ? -1 : 1);
      const segment = tracer.length / 3;
      for (let i = -1; i <= 1; i++) {
        const sx = x + segment * i * vx;
        const sy = y + segment * i * vy;
        if (water.waterDepth(sx, sy) >= 5) {
          pixel(sx - Math.max(1, segment * vx) / 2, sy, Math.max(1, Math.round(segment * vx)), 1, "#bfeaf8");
        }
      }
    }
  }

  function drawJelly(jelly, paint, colors) {
    const contraction = jelly.contraction;
    const sink = Math.min(1, Math.max(0, jelly.vy / 11));
    const capWidth = 2 * Math.round((13 - contraction * 3 + sink * 0.6) * (1 - water.pressure * 0.30));
    const height = Math.round((11 + contraction * 6 - sink * 2) * (1 - water.pressure * 0.45));
    const base = Math.round(jelly.y + height / 3);
    const center = jelly.x + water.push * 4;
    const drift = -jelly.trailX * 0.42 + water.push * 15;
    const sway = Math.min(2.4, Math.hypot(jelly.trailX, jelly.vy) * 0.14) + water.pressure * 2;

    for (let strand = 0; strand < 4; strand++) {
      const root = center + (strand - 1.5) * capWidth / 6;
      const length = Math.round((11 + contraction * 6 - sink * 3 + (strand % 2) * 2) * (1 - water.pressure * 0.20));
      let previousX = Math.round(root);
      for (let step = 0; step <= length; step++) {
        const depth = step / length;
        const wave = Math.sin(jelly.distance / 6 - depth * 4 + strand * 0.9);
        const x = Math.round(root + depth * depth * (drift + wave * sway));
        paint(Math.min(previousX, x), base - 1 + step, Math.abs(x - previousX) + 2, 2, colors.T);
        previousX = x;
      }
    }

    for (let y = 0; y < height; y++) {
      const row = cap[Math.floor((y + 0.5) * cap.length / height)];
      const left = Math.round(center - capWidth / 2 + water.push * 6 * (1 - (y + 1) / height));
      for (let x = 0; x < capWidth; x++) {
        const color = colors[row[Math.floor((x + 0.5) * row.length / capWidth)]];
        if (color) paint(left + x, base - height + y, 1, 1, color);
      }
    }
  }

  function drawRotatingJelly(jelly, x, y, size, generation, rgb) {
    const centerX = jellySprite.width / 2;
    const centerY = 34;
    jellyCtx.clearRect(0, 0, jellySprite.width, jellySprite.height);
    drawJelly({ ...jelly, x: centerX, y: centerY }, (px, py, w, h, color) => {
      jellyCtx.fillStyle = color;
      jellyCtx.fillRect(Math.round(px), Math.round(py), w, h);
    }, jellyColors(generation, rgb));
    ctx.save();
    ctx.translate(Math.round(x), Math.round(y));
    ctx.rotate(jelly.angle);
    ctx.scale(size, size);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(jellySprite, -centerX, -centerY);
    ctx.restore();
  }

  function drawFragments(bursts, ageOffset, sceneX, sceneY) {
    for (const burst of bursts) {
      const colors = jellyColors(burst.generation, burst.jellyRgb);
      const age = burst.age + ageOffset - (burst.crushSeconds ?? 0.28);
      if (age < 0 || age >= 5) continue;
      ctx.globalAlpha = 1 - age / 5;
      for (let i = 0; i < 42; i++) {
        const angle = i * 2.399963;
        const spread = (13 + i % 7 * 4) * (1 - Math.exp(-age * 5));
        const drift = Math.sin(i + age * 2) * Math.min(age * 4, 5);
        let x = burst.x + Math.cos(angle) * spread + drift + water.push * 10 * age;
        let y = burst.y + Math.sin(angle) * spread + drift + water.gravity.y * age * 2;
        const depth = water.waterDepth(x + sceneX, y + sceneY);
        const dip = Math.max(0, 3 - depth);
        x += dip * water.gravity.x;
        y += dip * water.gravity.y;
        if (water.waterDepth(x + sceneX, y + sceneY) < 0) continue;
        const size = 1 + i % 3;
        pixel(x, y, size, 1 + i % 2, i % 4 === 0 ? colors.H : i % 3 === 0 ? colors.T : colors.P);
      }
    }
    ctx.globalAlpha = 1;
  }

  function drawPlants(bottom, jelly, flow, now, portrait) {
    const plants = [[58, 21], [74, 14], [120, 12], [163, 19], [184, 25]];
    const depthOffset = portrait ? 28 : 0;
    for (const [root, size] of plants) {
      const height = size + (portrait ? 12 : 0);
      const wake = jelly ? Math.exp(-Math.hypot(root - jelly.x, bottom - height - jelly.y - depthOffset) / 40) : 0;
      const sway = flow.x * 0.24 + water.push * 9 + (jelly?.trailX ?? 0) * wake * 0.45;
      const lift = (flow.y * 0.1 + (jelly?.vy ?? 0) * wake * 0.5);
      let lastX = root;
      for (let level = 0; level <= height; level += 2) {
        const ratio = level / height;
        const ripple = Math.sin(now * 3 + root / 12 - ratio * 3) * (1 + wake * 2);
        const x = Math.round(root + (sway + ripple) * ratio);
        const y = bottom - level + lift * ratio;
        pixel(Math.min(lastX, x), y, Math.abs(lastX - x) + 2, 3, "#247d74");
        if (level % 6 === 2) {
          const side = level % 12 === 2 ? -1 : 1;
          pixel(x + (side < 0 ? -4 : 1), y - 2, 5, 2, "#55ad89");
          pixel(x + side * 4, y - 3, 2, 2, "#75c69b");
        }
        lastX = x;
      }
    }
  }

  function drawFeeder(x, sceneY, dispensing) {
    const top = -sceneY;
    const bodyHeight = Math.max(6, 6 + sceneY);
    pixel(x - 9, top, 18, bodyHeight, "#402e31");
    pixel(x - 7, top, 14, bodyHeight - 2, "#f5c644");
    pixel(x - 7, top, 2, bodyHeight - 2, "#ffea83");
    pixel(x + 5, top, 2, bodyHeight - 2, "#bd792e");
    pixel(x - 2, 1, 4, 2, dispensing ? "#ffe07b" : "#428eb7");

    pixel(x - 6, 5, 12, 4, "#402e31");
    pixel(x - 4, 5, 8, 3, "#bd792e");
    pixel(x - 2, 7, 4, 2, dispensing ? "#ffe07b" : "#161f41");
  }

  const expressions = {
    notice: { color: "#ffe287", rows: ["..xx..", "..xx..", "..xx..", "..xx..", "......", "..xx.."] },
    eat: { color: "#ff94bc", rows: [".xx.xx.", "xxxxxxx", "xxxxxxx", ".xxxxx.", "..xxx..", "...x..."] },
    scared: { color: "#83edff", rows: ["....x..", "...xx..", "..xxx..", ".xxxx..", ".xxxx..", "..xx..."] },
    reborn: {
      color: "#ffde63",
      rows: ["....x....", "....x....", "...xxx...", "xxxxxxxxx", ".xxxxxxx.", "..xxxxx..", "..xx.xx..", "..x...x.."],
    },
  };

  function drawExpression(kind, x, y, age, screenX, screenY, size) {
    const { color, rows } = expressions[kind];
    const tankAngle = Number.parseFloat(canvas.parentElement?.style.getPropertyValue("--tank-angle")) || 0;
    const right = 8 + 8 * size;
    const up = 8 + 4 * size + age * 2;
    const cos = Math.cos(tankAngle), sin = Math.sin(tankAngle);
    const anchorX = Math.max(8, Math.min(canvas.width - 8, x + screenX + right * cos - up * sin));
    const anchorY = Math.max(8, Math.min(canvas.height - 8, y + screenY - right * sin - up * cos));
    ctx.save();
    ctx.translate(Math.round(anchorX - screenX), Math.round(anchorY - screenY));
    ctx.rotate(-tankAngle);
    ctx.globalAlpha = Math.min(1, (1.15 - age) / 0.25);
    for (const [offset, fill] of [[1, "#2c315a"], [0, color]]) {
      rows.forEach((row, py) => {
        for (let px = 0; px < row.length; px++) {
          if (row[px] !== "x") continue;
          const star = kind === "reborn";
          const outline = star && offset ? 1 : 0;
          const shift = star ? -outline : offset;
          const center = star ? 8 : 6;
          pixel(px * 2 - center + shift, py * 2 - center + shift, 2 + outline * 2, 2 + outline * 2, fill);
        }
      });
    }
    ctx.restore();
  }

  function draw(state, pose, now, portrait, reaction) {
    const height = canvas.height;
    const flow = state?.flow ?? { x: 0, y: 0 };
    drawSurface(height, now);
    drawTracers();
    for (const drop of water.droplets) {
      const x = drop.x - drop.size / 2;
      pixel(x, drop.y, drop.size, drop.size, "#3e91bd");
      if (drop.size > 1) pixel(x, drop.y, drop.size - 1, 1, "#f0fcff");
    }
    ctx.save();
    const sceneX = (canvas.width - 240) / 2;
    ctx.translate(sceneX, 0);
    pixel(0, height - 6, 240, 6, "#75bbdf");
    drawPlants(height - 5, pose, flow, now, portrait);
    const sceneY = portrait ? 28 : 0;
    ctx.translate(0, sceneY);
    if (state) {
      for (const pellet of state.food) {
        pixel(pellet.x - 2, pellet.y - 2, 5, 5, "#925234");
        pixel(pellet.x - 1, pellet.y - 1, 2, 2, "#ffe07b");
      }
      const dispensing = state.food.some(pellet => !pellet.returned_at && pellet.y < 16);
      drawFeeder(120, sceneY, dispensing);
      const bursts = state.bursts ?? [];
      const ageOffset = Math.max(0, now - state.receivedAt);
      drawFragments(bursts, ageOffset, sceneX, sceneY);
      const latestBurst = bursts.at(-1);
      const crushDuration = latestBurst?.crushSeconds ?? 0.28;
      const crushAge = state.jelly.broken ? (latestBurst?.age ?? Infinity) + ageOffset : 0;
      if (!state.jelly.starved && crushAge < crushDuration) {
        const dip = Math.max(0, 8 - water.waterDepth(pose.x + sceneX, pose.y + sceneY));
        const fedSize = 0.55 + 0.45 * Math.min(100, Math.max(0, state.satiety)) / 100;
        const size = fedSize * (1 - 0.75 * crushAge / crushDuration);
        const age = reaction ? now - reaction.started : Infinity;
        const active = !state.jelly.broken && age >= 0 && age < 1.15;
        const rise = active && reaction.kind === "eat" ? Math.sin(Math.PI * Math.min(1, age / 0.45)) * 4 : 0;
        const appear = active && reaction.kind === "reborn" ? Math.min(1, 0.55 + age * 1.3) : 1;
        const x = pose.x + dip * water.gravity.x;
        const y = pose.y + dip * water.gravity.y - rise;
        drawRotatingJelly(pose, x, y, size * appear, state.generation, state.jellyRgb);
        if (active) drawExpression(reaction.kind, x, y, age, sceneX, sceneY, size * appear);
      }
    } else {
      drawFeeder(120, sceneY, false);
    }
    ctx.restore();
  }

  return draw;
}

"use strict";

const $ = (id) => document.getElementById(id);
const canvas = $("maze");
const screen = $("screen");
const arcade = $("arcade");
const context = canvas.getContext("2d");
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const cols = 27;
const rows = 17;
const size = 20;
const maxSeed = 4294967295;
const innerLight = size * 25 / 8;
const outerLight = size * 35 / 8;
const darkness = "#091211";
const trace = $("trace").getContext("2d");
const scope = $("scope").getContext("2d");

const directions = [
  { x: 0, y: -1, arrow: "↑", pan: 0, pitch: 740 },
  { x: -1, y: 0, arrow: "←", pan: -.82, pitch: 510 },
  { x: 0, y: 1, arrow: "↓", pan: 0, pitch: 340 },
  { x: 1, y: 0, arrow: "→", pan: .82, pitch: 510 },
];
const movementKeys = new Map([
  ["ArrowUp", 0], ["w", 0], ["2", 0],
  ["ArrowLeft", 1], ["a", 1], ["4", 1],
  ["ArrowDown", 2], ["s", 2], ["5", 2],
  ["ArrowRight", 3], ["d", 3], ["6", 3],
]);

let seed;
let tiles, start, exit, exitMap, previewRoute, pickups;
let generation, generationStarted, traceIndex, traceRunning, lastTraceStep, lastTracePaint;
let scopeCue = null;
let particles = [];
let wave = null;
let player, ghost, elapsed, remaining, moves, nextGhostMove, nextPulse;
let state = "ready";
let drillArmed = false;
let drillAvailable = true;
let flashUntil = 0;
let soundOn = false;
let audio, audioOutput;
let lastFrame = null;
let lastPaint = -Infinity;
let nextMove = 0;
let activeTouch = null;
const heldKeys = new Map();

function seededRandom(value) {
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let bits = Math.imul(value ^ (value >>> 15), value | 1);
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296;
  };
}

function neighbor(cell, direction, steps = 1) {
  const { x, y } = direction;
  const col = cell % cols + x * steps;
  const row = Math.floor(cell / cols) + y * steps;
  return col > 0 && col < cols - 1 && row > 0 && row < rows - 1 ? row * cols + col : -1;
}

function distancesFrom(origin) {
  const distances = new Int16Array(tiles.length).fill(-1);
  const queue = [origin];
  distances[origin] = 0;
  for (let next = 0; next < queue.length; next++) {
    const cell = queue[next];
    for (const direction of directions) {
      const target = neighbor(cell, direction);
      if (tiles[target] !== 0 || distances[target] !== -1) continue;
      distances[target] = distances[cell] + 1;
      queue.push(target);
    }
  }
  return distances;
}

function directionToward(cell, map) {
  if (map[cell] <= 0) return undefined;
  return directions.find((direction) => map[neighbor(cell, direction)] === map[cell] - 1);
}

function loadMaze(value) {
  seed = value;
  $("seed").value = seed;
  const random = seededRandom(seed);
  const pick = (choices) => choices[Math.floor(random() * choices.length)];
  tiles = new Uint8Array(cols * rows).fill(1);
  start = pick([cols + 1, cols * 3 + 1, cols * (rows - 2) + 1, cols * (rows - 4) + 3]);

  const stack = [start];
  tiles[start] = 0;
  generation = [{ cell: start, opened: [start], depth: 1 }];
  while (stack.length) {
    const cell = stack[stack.length - 1];
    const choices = directions.filter((direction) => tiles[neighbor(cell, direction, 2)] === 1);
    if (!choices.length) {
      stack.pop();
      if (stack.length) generation.push({ cell: stack[stack.length - 1], opened: [], depth: stack.length });
      continue;
    }
    const direction = pick(choices);
    const target = neighbor(cell, direction, 2);
    const passage = neighbor(cell, direction);
    tiles[passage] = 0;
    tiles[target] = 0;
    stack.push(target);
    generation.push({ cell: target, opened: [passage, target], depth: stack.length });
  }

  const startMap = distancesFrom(start);
  const endpoints = [];
  for (let row = 1; row < rows; row += 2) {
    for (let col = 15; col < cols; col += 2) endpoints.push(row * cols + col);
  }
  const longest = Math.max(...endpoints.map((cell) => startMap[cell]));
  exit = pick(endpoints.filter((cell) => startMap[cell] >= Math.min(62, longest - 6)));
  exitMap = distancesFrom(exit);
  previewRoute = [start];
  while (previewRoute[previewRoute.length - 1] !== exit) {
    const cell = previewRoute[previewRoute.length - 1];
    previewRoute.push(neighbor(cell, directionToward(cell, exitMap)));
  }
  resetRound();
  generationStarted = performance.now();
  traceRunning = !reduceMotion.matches;
  traceIndex = traceRunning ? 0 : generation.length - 1;
  lastTraceStep = generationStarted;
  lastTracePaint = -1;
  $("trace-step").max = generation.length - 1;
  $("trace-seed").textContent = `Seed ${seed}`;
  $("trace-play").textContent = traceRunning ? "Pause" : "Replay";
  showOverlay("ready", "Labyrinth", "Start", "▮");
}

function resetRound() {
  player = start;
  ghost = start;
  moves = 0;
  elapsed = 0;
  remaining = 60000;
  nextGhostMove = 5100;
  nextPulse = 0;
  drillAvailable = true;
  drillArmed = false;
  pickups = new Set(previewRoute.filter((_, index) => index > 0 && index % 24 === 0 && index < previewRoute.length - 5));
  flashUntil = 0;
  particles = [];
  wave = null;
  $("game-flash").hidden = true;
  updateControls();
  updateClock();
}

function clearMovement() {
  heldKeys.clear();
  activeTouch = null;
  nextMove = 0;
}

function updateControls() {
  $("drill").disabled = state !== "playing" || !drillAvailable;
  $("drill").setAttribute("aria-pressed", String(drillArmed));
  $("drill-label").textContent = !drillAvailable ? "Drill ×0" : drillArmed ? "Drill armed" : "Drill ×1";
  $("pause").disabled = state !== "playing";
}

function updateClock() {
  const seconds = Math.max(0, Math.ceil(remaining / 1000));
  const clock = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  if ($("timer").textContent !== clock) $("timer").textContent = clock;
  $("timer").classList.toggle("urgent", seconds <= 10);
}

function updateRoute(playCue = false) {
  const direction = directionToward(player, exitMap);
  $("route-cue").textContent = direction ? `EXIT ${direction.arrow}` : "EXIT";
  if (playCue && direction) emitCue(direction);
}

function showOverlay(mode, title, action, symbol, announce = true) {
  state = mode;
  clearMovement();
  $("screen-overlay").hidden = false;
  $("route-cue").hidden = true;
  $("round-title").textContent = title;
  $("overlay-symbol").textContent = symbol;
  $("screen-start").firstChild.textContent = action + " ";
  $("screen-mode").textContent = {
    ready: "Attract mode", paused: "Paused", won: "Escaped", lost: "Game over",
  }[mode];
  if (announce) $("game-status").textContent = title;
  updateControls();
}

function startPlaying() {
  if (state === "playing") {
    screen.focus({ preventScroll: true });
    return;
  }
  if (state === "won" || state === "lost") loadMaze(seed);
  state = "playing";
  lastFrame = null;
  $("screen-overlay").hidden = true;
  $("route-cue").hidden = false;
  $("screen-mode").textContent = "Run active";
  $("game-status").textContent = "Run active. Move with the arrows or W A S D. Press Space to arm the drill.";
  updateControls();
  updateRoute(true);
  paint(performance.now());
  if (!reduceMotion.matches) {
    $("crt-switch").classList.remove("switching");
    void $("crt-switch").offsetWidth;
    $("crt-switch").classList.add("switching");
  }
  screen.focus({ preventScroll: true });
}

function pauseGame(focus = true) {
  if (state !== "playing") return;
  showOverlay("paused", "Run paused", "Resume", "Ⅱ");
  if (focus) $("screen-start").focus({ preventScroll: true });
}

function finishRound(won, reason) {
  showOverlay(won ? "won" : "lost", reason, "Try again", won ? "✦" : "×");
  $("screen-start").focus({ preventScroll: true });
  if (won) {
    burst(player, "#e7b582", 30);
    wave = { cell: player, time: performance.now(), color: "169, 248, 221" };
    for (const [index, pitch] of [440, 554, 659].entries()) note(pitch, .16, .09, 0, index * .1);
  } else {
    note(98, .32, .12, 0, 0, 68);
  }
}

function emitCue(direction) {
  scopeCue = { direction, time: performance.now() };
  $("scope-reading").textContent = `${direction.arrow} ${direction.pitch} HZ`;
  note(direction.pitch, .085, .085, direction.pan);
}

function note(pitch, duration, volume, pan = 0, delay = 0, tailPitch = pitch) {
  if (!soundOn || audio?.state !== "running") return;
  const time = audio.currentTime + delay;
  const osc = audio.createOscillator();
  const envelope = audio.createGain();
  const stereo = audio.createStereoPanner();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(pitch, time);
  osc.frequency.exponentialRampToValueAtTime(tailPitch, time + duration);
  envelope.gain.setValueAtTime(.0001, time);
  envelope.gain.exponentialRampToValueAtTime(volume, time + .012);
  envelope.gain.exponentialRampToValueAtTime(.0001, time + duration);
  stereo.pan.value = pan;
  osc.connect(envelope).connect(stereo).connect(audioOutput);
  osc.start(time);
  osc.stop(time + duration);
}

async function toggleSound() {
  if (soundOn) {
    soundOn = false;
    audioOutput.gain.value = 0;
  } else {
    try {
      if (!audio) {
        audio = new AudioContext();
        audioOutput = audio.createGain();
        audioOutput.connect(audio.destination);
      }
      await audio.resume();
      soundOn = true;
      audioOutput.gain.value = 1;
      if (state === "playing") updateRoute(true);
      else note(510, .1, .08);
    } catch {
      $("sound-label").textContent = "Unavailable";
      $("sound").disabled = true;
      return;
    }
  }
  $("sound").setAttribute("aria-pressed", String(soundOn));
  $("sound-label").textContent = soundOn ? "Sound on" : "Sound off";
}

function toggleDrill() {
  if (state !== "playing" || !drillAvailable) return;
  drillArmed = !drillArmed;
  updateControls();
  if (drillArmed) flash("DRILL ARMED");
}

function flash(message) {
  $("game-flash").textContent = message;
  $("game-flash").hidden = false;
  flashUntil = elapsed + 1050;
}

function move(direction) {
  if (state !== "playing") return;
  const target = neighbor(player, direction);
  if (target === -1) return;
  if (tiles[target] === 1) {
    const beyond = neighbor(player, direction, 2);
    if (!drillArmed || tiles[beyond] !== 0) return;
    tiles[target] = 0;
    drillAvailable = false;
    drillArmed = false;
    exitMap = distancesFrom(exit);
    updateControls();
    flash("WALL BREACHED");
    burst(target, "#e89b6c", 20);
    note(131, .18, .095, 0, 0, 75);
  }

  player = target;
  moves++;
  if (pickups.delete(player)) {
    remaining += 10000;
    flash("+10 SECONDS");
    wave = { cell: player, time: performance.now(), color: "240, 201, 134" };
    updateClock();
    note(864, .13, .1, 0, 0, 1100);
  }
  if (player === exit) finishRound(true, "You escaped!");
  else if (elapsed >= 5100 && moves >= 4 && player === ghost) finishRound(false, "The ghost got you");
  else updateRoute(moves % 2 === 0);
}

function advanceGhost() {
  if (elapsed < nextGhostMove || moves < 4) return;
  nextGhostMove = elapsed + 510;
  const map = distancesFrom(player);
  const direction = directionToward(ghost, map);
  if (direction) ghost = neighbor(ghost, direction);
  if (player === ghost) {
    finishRound(false, "The ghost got you");
  } else if (elapsed >= nextPulse && map[ghost] < 17) {
    nextPulse = elapsed + 850;
    const proximity = (17 - map[ghost]) / 17;
    note(74, .18, .18 * proximity ** 2, 0, 0, 50);
  }
}

function center(cell) {
  return [(cell % cols + .5) * size, (Math.floor(cell / cols) + .5) * size];
}

function burst(cell, color, count) {
  if (reduceMotion.matches) return;
  const [x, y] = center(cell);
  const time = performance.now();
  for (let index = 0; index < count; index++) {
    const turn = index * 2.399963;
    const velocity = 30 + Math.random() * 65;
    particles.push({ x, y, time, color, dx: Math.cos(turn) * velocity, dy: Math.sin(turn) * velocity });
  }
}

function paintAttract(now) {
  const age = Math.max(0, now - generationStarted);
  const building = age < 2050 && !reduceMotion.matches;
  const step = building ? Math.floor(age / 2050 * (generation.length - 1)) : generation.length - 1;
  const carved = new Set();
  for (let index = 0; index <= step; index++) {
    for (const cell of generation[index].opened) carved.add(cell);
  }
  for (let tile = 0; tile < tiles.length; tile++) {
    if (carved.has(tile)) continue;
    const [x, y] = center(tile);
    context.fillStyle = building ? "#1b342e" : "#244b3c";
    context.fillRect(x - 10, y - 10, size, size);
    if (carved.has(tile - cols)) {
      context.fillStyle = "#487e63";
      context.fillRect(x - 10, y - 10, size, 2);
    }
    if (carved.has(tile - 1)) {
      context.fillStyle = "#345d50";
      context.fillRect(x - 10, y - 10, 2, size);
    }
  }

  if (building) {
    const [x, y] = center(generation[step].cell);
    context.fillStyle = "#c7ffdd";
    context.shadowColor = "#8efbbd";
    context.shadowBlur = 15;
    context.fillRect(x - 3, y - 3, 6, 6);
    context.shadowBlur = 0;
    return;
  }

  context.beginPath();
  previewRoute.forEach((cell, index) => {
    const [x, y] = center(cell);
    if (index === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  });
  context.strokeStyle = "#7cd8b158";
  context.lineWidth = 2;
  context.stroke();
  const head = reduceMotion.matches ? 6 : Math.floor(Math.max(0, age - 2050) / 48) % previewRoute.length;
  for (let tail = 0; tail < 11 && head >= tail; tail++) {
    const [x, y] = center(previewRoute[head - tail]);
    context.fillStyle = `rgba(171, 255, 208, ${1 - tail * .085})`;
    context.fillRect(x - 2, y - 2, 4, 4);
  }
  drawExit();
}

function drawExit() {
  const [x, y] = center(exit);
  context.strokeStyle = "#d7f4a2";
  context.shadowColor = "#cfec8d";
  context.shadowBlur = 8;
  context.lineWidth = 2;
  context.strokeRect(x - 5, y - 7, 10, 14);
  context.fillStyle = "#d7f4a2";
  context.fillRect(x - 2, y - 3, 4, 6);
  context.shadowBlur = 0;
}

function paint(now) {
  const [px, py] = center(player);
  context.fillStyle = darkness;
  context.fillRect(0, 0, canvas.width, canvas.height);
  if (state === "ready") {
    paintAttract(now);
    return;
  }

  // Clip the entire world layer, including sprites and their glow, to the lamp.
  context.save();
  context.beginPath();
  context.arc(px, py, outerLight, 0, Math.PI * 2);
  context.clip();
  const lamp = context.createRadialGradient(px, py, innerLight, px, py, outerLight);
  lamp.addColorStop(0, "#192d2a");
  lamp.addColorStop(1, "#0c1917");
  context.fillStyle = lamp;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const wall = context.createRadialGradient(px, py, innerLight - size, px, py, outerLight);
  wall.addColorStop(0, "#498e9c");
  wall.addColorStop(.48, "#3b7584");
  wall.addColorStop(.65, "#2a505f");
  wall.addColorStop(1, "#233c49");
  for (let tile = 0; tile < tiles.length; tile++) {
    if (tiles[tile] !== 1) continue;
    const [x, y] = center(tile);
    if (Math.hypot(x - px, y - py) > outerLight + size) continue;
    context.fillStyle = wall;
    context.fillRect(x - 10, y - 10, size, size);
    if (tiles[tile - cols] === 0 || tiles[tile - 1] === 0) {
      context.fillStyle = "#b4f3e92b";
      if (tiles[tile - cols] === 0) context.fillRect(x - 10, y - 10, size, 2);
      if (tiles[tile - 1] === 0) context.fillRect(x - 10, y - 10, 2, size);
    }
  }
  const [ex, ey] = center(exit);
  if (Math.hypot(ex - px, ey - py) <= outerLight) drawExit();
  for (const pickup of pickups) {
    const [x, y] = center(pickup);
    context.fillStyle = "#f0c986";
    context.fillRect(x - 5, y - 1, 10, 2);
    context.fillRect(x - 1, y - 5, 2, 10);
  }

  if (elapsed >= 5100 && moves >= 4) {
    const [x, y] = center(ghost);
    context.fillStyle = "#ff8e7b";
    context.beginPath();
    context.arc(x, y, 5, 0, Math.PI * 2);
    context.fill();
  }
  if (wave && now - wave.time < 610 && !reduceMotion.matches) {
    const [x, y] = center(wave.cell);
    const progress = Math.max(0, (now - wave.time) / 610);
    context.strokeStyle = `rgba(${wave.color}, ${(1 - progress) * .76})`;
    context.lineWidth = 2;
    context.beginPath();
    context.arc(x, y, 7 + progress * 64, 0, Math.PI * 2);
    context.stroke();
  }

  particles = particles.filter(({ time }) => now - time < 600);
  for (const particle of particles) {
    const age = Math.max(0, now - particle.time) / 1000;
    context.globalAlpha = Math.max(0, 1 - age / .6);
    context.fillStyle = particle.color;
    context.fillRect(particle.x + particle.dx * age, particle.y + particle.dy * age, 3, 3);
  }
  context.globalAlpha = 1;
  context.fillStyle = "#e7fff2";
  context.shadowColor = "#a9f8dd";
  context.shadowBlur = 12;
  context.beginPath();
  context.arc(px, py, 5, 0, Math.PI * 2);
  context.fill();
  context.shadowBlur = 0;
  if (drillArmed) {
    context.strokeStyle = "#ffc199";
    context.lineWidth = 1;
    context.strokeRect(px - 8.5, py - 8.5, 17, 17);
  }
  context.restore();
}

function paintTrace() {
  const carved = new Set();
  const stack = [];
  for (let index = 0; index <= traceIndex; index++) {
    const step = generation[index];
    for (const cell of step.opened) carved.add(cell);
    if (step.opened.length) stack.push(...step.opened);
    else stack.length = step.depth * 2 - 1;
  }
  trace.fillStyle = "#16211b";
  trace.fillRect(0, 0, trace.canvas.width, trace.canvas.height);
  trace.fillStyle = "#344736";
  for (let cell = 0; cell < tiles.length; cell++) {
    const [x, y] = center(cell);
    trace.fillRect(x, y, 1, 1);
  }
  for (const [cells, color, width] of [[carved, "#bfcdba", 15], [stack, "#78ab91", 13]]) {
    trace.fillStyle = color;
    for (const cell of cells) {
      const [x, y] = center(cell);
      trace.fillRect(x - width / 2, y - width / 2, width, width);
    }
  }
  const step = generation[traceIndex];
  const [x, y] = center(step.cell);
  trace.fillStyle = "#e99a67";
  trace.fillRect(x - 7, y - 7, 14, 14);
  $("trace-stage").textContent = traceIndex === generation.length - 1 ? "COMPLETE" : step.opened.length ? "CARVE" : "BACKTRACK";
  $("trace-step").value = traceIndex;
  $("trace-count").value = `${String(traceIndex + 1).padStart(3,"0")} / ${generation.length}`;
}

function paintScope(now) {
  const { width, height } = scope.canvas;
  scope.fillStyle = "#14231f";
  scope.fillRect(0, 0, width, height);
  scope.strokeStyle = "#2c4e43";
  scope.lineWidth = 1;
  scope.beginPath();
  for (let x = 30; x < width; x += 25) { scope.moveTo(x, 0); scope.lineTo(x, height); }
  for (let y = 12; y < height; y += 13) { scope.moveTo(0, y); scope.lineTo(width, y); }
  scope.stroke();

  for (const channel of [-1, 1]) {
    const centerY = channel === -1 ? 33 : 95;
    const age = scopeCue ? now - scopeCue.time : Infinity;
    const strength = age < 950 ? Math.max(0, 1 - age / 950) : 0;
    const pan = scopeCue?.direction.pan || 0;
    const frequency = (scopeCue?.direction.pitch || 510) / 4900;
    const fade = reduceMotion.matches ? 1 : Math.min(1, age / 140);
    const limit = strength > 0 ? 45 + 328 * fade : width;
    scope.beginPath();
    for (let x = 28; x <= width; x += 2) {
      const distance = x - 45;
      const envelope = x < limit && distance > 0 ? Math.min(1, distance / 24) * Math.exp(-distance / 104) : 0;
      const amplitude = envelope * strength * Math.sqrt((1 + channel * pan) / 2) * 28;
      const y = centerY + Math.sin(distance * frequency) * amplitude;
      if (x === 28) scope.moveTo(x, y);
      else scope.lineTo(x, y);
    }
    scope.lineWidth = 2;
    scope.strokeStyle = strength > 0 ? "#adfad0" : "#6ba78e";
    scope.stroke();
  }
}

let traceVisible = false;
const traceObserver = new IntersectionObserver(([entry]) => {
  traceVisible = entry.isIntersecting;
});
traceObserver.observe($("trace"));
$("trace-step").addEventListener("input", (event) => {
  traceRunning = false;
  traceIndex = Number(event.target.value);
  $("trace-play").textContent = "Play";
  paintTrace();
});
$("trace-play").addEventListener("click", () => {
  traceRunning = !traceRunning;
  if (traceRunning && traceIndex === generation.length - 1) traceIndex = 0;
  lastTraceStep = performance.now();
  $("trace-play").textContent = traceRunning ? "Pause" : "Play";
});
for (const button of document.querySelectorAll("[data-cue]")) {
  button.addEventListener("click", async () => {
    if (!soundOn) await toggleSound();
    emitCue(directions[Number(button.dataset.cue)]);
  });
}

function frame(now) {
  if (state === "playing") {
    const delta = lastFrame === null ? 0 : Math.min(now - lastFrame, 150);
    elapsed += delta;
    remaining -= delta;
    updateClock();
    if (elapsed >= flashUntil) $("game-flash").hidden = true;
    if (remaining <= 0) {
      finishRound(false, "Time ran out");
    } else {
      const keys = Array.from(heldKeys.values());
      const held = activeTouch?.direction ?? keys[keys.length - 1];
      if (held !== undefined && now >= nextMove) {
        move(directions[held]);
        nextMove = now + 122;
      }
      if (state === "playing") advanceGhost();
    }
  }
  if (now - lastPaint >= 30) {
    paint(now);
    paintScope(now);
    if (traceRunning && traceVisible && now - lastTraceStep > 35) {
      traceIndex = Math.min(traceIndex + 1, generation.length - 1);
      lastTraceStep = now;
      if (traceIndex === generation.length - 1) {
        traceRunning = false;
        $("trace-play").textContent = "Replay";
      }
    }
    if (lastTracePaint !== traceIndex) {
      paintTrace();
      lastTracePaint = traceIndex;
    }
    lastPaint = now;
  }
  lastFrame = now;
  requestAnimationFrame(frame);
}

$("hero-play").addEventListener("click", () => {
  startPlaying();
  arcade.scrollIntoView({ block: "nearest", behavior: reduceMotion.matches ? "instant" : "smooth" });
});
$("screen-start").addEventListener("click", startPlaying);
$("pause").addEventListener("click", () => pauseGame());
$("drill").addEventListener("click", () => {
  toggleDrill();
  screen.focus({ preventScroll: true });
});
$("sound").addEventListener("click", toggleSound);

$("seed-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const value = $("seed").valueAsNumber;
  if (Number.isInteger(value) && value >= 0 && value <= maxSeed) {
    loadMaze(value);
    $("game-status").textContent = `Maze seed ${value} loaded.`;
    $("screen-start").focus({ preventScroll: true });
  }
});
$("shuffle").addEventListener("click", () => {
  let value = crypto.getRandomValues(new Uint32Array(1))[0];
  if (value === seed) value = (value + 1) >>> 0;
  loadMaze(value);
  $("game-status").textContent = `New maze loaded. Seed ${value}.`;
  $("screen-start").focus({ preventScroll: true });
});

document.addEventListener("keydown", (event) => {
  if (!arcade.contains(event.target) || event.target.closest("input") || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === "Escape" && state === "playing") {
    event.preventDefault();
    pauseGame();
    return;
  }
  if (state !== "playing") return;
  if ((event.key === " " && !event.target.closest("button")) || event.key === "1") {
    event.preventDefault();
    if (!event.repeat) toggleDrill();
    return;
  }

  const key = event.key.toLowerCase().startsWith("arrow") ? event.key : event.key.toLowerCase();
  const index = movementKeys.get(key);
  if (index === undefined) return;
  event.preventDefault();
  if (heldKeys.has(key)) return;
  heldKeys.set(key, index);
  move(directions[index]);
  nextMove = performance.now() + 168;
});
document.addEventListener("keyup", (event) => {
  heldKeys.delete(event.key);
  heldKeys.delete(event.key.toLowerCase());
});

for (const button of document.querySelectorAll("[data-direction]")) {
  const direction = Number(button.dataset.direction);
  button.addEventListener("pointerdown", (event) => {
    if (state !== "playing" || event.button !== 0 || activeTouch) return;
    event.preventDefault();
    button.setPointerCapture(event.pointerId);
    activeTouch = { id: event.pointerId, direction };
    move(directions[direction]);
    nextMove = performance.now() + 168;
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    button.addEventListener(type, (event) => {
      if (activeTouch?.id === event.pointerId) activeTouch = null;
    });
  }
  button.addEventListener("click", (event) => {
    if (event.detail === 0) move(directions[direction]);
  });
}

window.addEventListener("blur", clearMovement);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) pauseGame(false);
});

loadMaze(4760);
requestAnimationFrame(frame);

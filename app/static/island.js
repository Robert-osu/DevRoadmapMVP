/*
 * Sidebar voxel island for DevRoadmap.
 * Visual inspiration and selected voxel-scene techniques adapted from
 * Honeyblock Haven · Bee Simulator by Grant Jenkins.
 * Original project: https://codepen.io/grantjenkins/pen/01a24890-7867-7d4c-966b-a73acf6a17fb
 * Copyright (c) 2026 Grant Jenkins — see THIRD_PARTY_NOTICES.md.
 */
(() => {
  "use strict";

  const canvas = document.getElementById("sidebar-island-canvas");
  if (!canvas) return;
  const holder = canvas.closest(".sidebar-island");
  const originalNextSibling = canvas.nextSibling;
  let activeViewport = holder;
  let zoomOverlay = null;
  let zoomed = false;
  let decorationAccumulator = 0;
  const ZOOM_DECORATION_INTERVAL = 1 / 30;
  let zoomStepButton = null;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let renderer;
  let scene;
  let camera;
  let island;
  let bees = [];
  let pets = [];
  let robot = null;
  let robotWalkableCells = [];
  let robotWaterCells = new Set();
  let robotHiveCells = new Set();
  let robotFenceCells = new Set();
  let robotTreeCells = new Set();
  let robotEdgeTargets = [];
  let clouds = [];
  let pollen = [];
  let rafId = 0;
  let visible = true;
  let modalPaused = false;
  let lastFrame = 0;
  let yaw = -0.35;
  let cameraTheta = Math.atan2(13, 15);
  let cameraPhi = Math.acos(11 / Math.hypot(13, 11, 15));
  const cameraRadius = Math.hypot(13, 11, 15);
  const CAMERA_STORAGE_KEY = "devroadmap:island-camera:v1";
  const CAMERA_SAVE_INTERVAL = 1000;
  let lastCameraSave = 0;

  function restoreCameraPosition() {
    try {
      const raw = localStorage.getItem(CAMERA_STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (!saved || !Number.isFinite(saved.theta) || !Number.isFinite(saved.phi)) return;
      cameraTheta = saved.theta;
      cameraPhi = clamp(saved.phi, .58, 1.38);
    } catch (error) {
      console.warn("Could not read saved island camera position:", error);
    }
  }

  function saveCameraPosition(force = false) {
    const now = performance.now();
    if (!force && now - lastCameraSave < CAMERA_SAVE_INTERVAL) return;
    try {
      localStorage.setItem(CAMERA_STORAGE_KEY, JSON.stringify({
        theta: cameraTheta,
        phi: cameraPhi
      }));
      lastCameraSave = now;
    } catch (error) {
      console.warn("Could not save island camera position:", error);
    }
  }
  let drag = null;
  let disposed = false;

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  function notifyProgramLoopState(running, reason = "") {
    window.dispatchEvent(new CustomEvent("devroadmap:program-loop-state", {
      detail: { running, reason }
    }));
  }

  function haltProgramLoop(reason = "stopped") {
    if (!robot) return false;
    const wasRunning = robot.programLoop;
    robot.programLoop = false;
    robot.programLoopCommands = [];
    robot.commandQueue.length = 0;
    // Доводим текущий шаг/поворот до безопасного завершения, но не начинаем следующий.
    if (robot.walking) robot.stepsRemaining = 1;
    else if (!robot.turning) robot.stepsRemaining = 0;
    if (wasRunning) notifyProgramLoopState(false, reason);
    return wasRunning;
  }

  function startRobotStep() {
    if (!robot) return false;
    const dx = Math.round(Math.sin(robot.root.rotation.y));
    const dz = Math.round(Math.cos(robot.root.rotation.y));
    const nextX = robot.gridX + dx;
    const nextZ = robot.gridZ + dz;
    const nextKey = String(nextX) + "," + String(nextZ);

    // An obstacle ends only the current movement command.
    // Keep the remaining program queue intact so following nodes can run.
    if (robotWaterCells.has(nextKey) || robotHiveCells.has(nextKey) || robotFenceCells.has(nextKey) || robotTreeCells.has(nextKey)) {
      robot.stepsRemaining = 0;
      robot.walking = false;
      robot.moveSpeed = 0;
      robot.target = { x: robot.gridX, z: robot.gridZ };
      robot.lean.rotation.x = 0;
      robot.switchAnimation("idle");
      return false;
    }

    const canWalk = robotWalkableCells.some((cell) => cell.x === nextX && cell.z === nextZ);
    robot.target = { x: nextX, z: nextZ, fall: !canWalk };
    robot.walking = true;
    robot.moveSpeed = 0;
    robot.switchAnimation("walk");
    return true;
  }

  function findRobotPath(startX, startZ, goalX, goalZ) {
    const key = (x, z) => String(x) + "," + String(z);
    const walkable = new Set(robotWalkableCells.map(({ x, z }) => key(x, z)));
    const start = key(startX, startZ);
    const goal = key(goalX, goalZ);
    if (!walkable.has(goal)) return [];
    const queue = [[startX, startZ]];
    const previous = new Map([[start, null]]);
    const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (let head = 0; head < queue.length && !previous.has(goal); head++) {
      const [x, z] = queue[head];
      for (const [dx, dz] of directions) {
        const nx = x + dx;
        const nz = z + dz;
        const next = key(nx, nz);
        if (!walkable.has(next) || previous.has(next)) continue;
        previous.set(next, key(x, z));
        queue.push([nx, nz]);
      }
    }
    if (!previous.has(goal)) return [];
    const path = [];
    let current = goal;
    while (current !== start) {
      const [x, z] = current.split(",").map(Number);
      path.push({ x, z });
      current = previous.get(current);
    }
    return path.reverse();
  }

  const ROBOT_POSITION_STORAGE_KEY = "devroadmap:island-robot-position:v2";
  const ROBOT_POSITION_SAVE_INTERVAL = 1000;
  let lastRobotPositionSave = 0;

  function readSavedRobotPosition() {
    try {
      const raw = localStorage.getItem(ROBOT_POSITION_STORAGE_KEY);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      return saved && Number.isFinite(saved.x) && Number.isFinite(saved.z) ? saved : null;
    } catch (error) {
      console.warn("Could not read saved island robot position:", error);
      return null;
    }
  }

  function restoreRobotPosition() {
    if (!robot) return;
    const saved = readSavedRobotPosition();
    if (!saved) return;
    const nearest = robotWalkableCells.reduce((best, cell) => {
      const distance = Math.hypot(cell.x - saved.x, cell.z - saved.z);
      return !best || distance < best.distance ? { cell, distance } : best;
    }, null);
    // Restore only positions that still belong to the current walkable island.
    if (!nearest || nearest.distance > .8) return;
    robot.root.position.x = saved.x;
    robot.root.position.z = saved.z;
    if (Number.isFinite(saved.rotationY)) robot.root.rotation.y = saved.rotationY;
    robot.gridX = nearest.cell.x;
    robot.gridZ = nearest.cell.z;
    robot.target = { x: saved.x, z: saved.z };
  }

  function saveRobotPosition(force = false) {
    if (!robot || robot.falling) return;
    const now = performance.now();
    if (!force && now - lastRobotPositionSave < ROBOT_POSITION_SAVE_INTERVAL) return;
    try {
      localStorage.setItem(ROBOT_POSITION_STORAGE_KEY, JSON.stringify({
        x: robot.root.position.x,
        z: robot.root.position.z,
        rotationY: robot.root.rotation.y
      }));
      lastRobotPositionSave = now;
    } catch (error) {
      console.warn("Could not save island robot position:", error);
    }
  }

  const PET_POSITION_STORAGE_KEY = "devroadmap:island-pet-positions:v1";
  const PET_POSITION_SAVE_INTERVAL = 5000;
  let lastPetPositionSave = 0;

  function readSavedPetPositions() {
    try {
      const raw = localStorage.getItem(PET_POSITION_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch (error) {
      console.warn("Could not read saved island pet positions:", error);
      return {};
    }
  }

  function restorePetPosition(pet, saved) {
    if (!saved || !Number.isFinite(saved.x) || !Number.isFinite(saved.z)) return;
    const dx = saved.x - pet.home.x;
    const dz = saved.z - pet.home.z;
    // Ignore invalid/outdated coordinates and keep each pet within its roaming area.
    if (Math.hypot(dx, dz) > 2.1 || saved.x < -5 || saved.x > 5 || saved.z < -4 || saved.z > 3.8) return;
    pet.root.position.x = saved.x;
    pet.root.position.z = saved.z;
    if (Number.isFinite(saved.rotationY)) pet.root.rotation.y = saved.rotationY;
    pet.target = { x: saved.x, z: saved.z };
  }

  function savePetPositions(force = false) {
    if (!pets.length) return;
    const now = performance.now();
    if (!force && now - lastPetPositionSave < PET_POSITION_SAVE_INTERVAL) return;
    // Keep entries for pets whose models have not finished loading yet.
    const positions = readSavedPetPositions();
    pets.forEach((pet) => {
      positions[pet.name] = {
        x: pet.root.position.x,
        z: pet.root.position.z,
        rotationY: pet.root.rotation.y
      };
    });
    try {
      localStorage.setItem(PET_POSITION_STORAGE_KEY, JSON.stringify(positions));
      lastPetPositionSave = now;
    } catch (error) {
      console.warn("Could not save island pet positions:", error);
    }
  }

  function startLoop() {
    if (disposed || rafId || document.hidden || !visible || modalPaused) return;
    lastFrame = 0;
    if (reducedMotion.matches) {
      render(performance.now() * 0.001);
      return;
    }
    rafId = requestAnimationFrame(frame);
  }

  function stopLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  function syncModalPause(open, detail = {}) {
    const modals = Array.isArray(detail.modals)
      ? detail.modals
      : (open && window.AppModalManager ? window.AppModalManager.getOpenModals() : []);
    const shouldPause = Boolean(open && modals.some((modal) => modal !== zoomOverlay));
    if (shouldPause === modalPaused) return;
    modalPaused = shouldPause;
    if (modalPaused) stopLoop();
    else startLoop();
  }

  if (window.AppModalManager) {
    window.AppModalManager.subscribe(syncModalPause);
    syncModalPause(window.AppModalManager.isOpen(), {
      modals: window.AppModalManager.getOpenModals()
    });
  }

  function frame(timestamp) {
    rafId = 0;
    if (disposed || document.hidden || !visible) return;
    // Render at the display refresh rate up to 60 FPS. A 32 ms gate
    // forced 30 FPS on common 60 Hz screens and made motion visibly stutter.
    if (lastFrame && timestamp - lastFrame < 16.5) {
      rafId = requestAnimationFrame(frame);
      return;
    }
    const dt = Math.min(0.06, (timestamp - (lastFrame || timestamp)) / 1000);
    lastFrame = timestamp;
    render(timestamp * 0.001, dt);
    rafId = requestAnimationFrame(frame);
  }

  let dayNight = null;
  let dayCycleStart = 0;
  const DAY_CYCLE_DURATION_MS = 240000;
  const DAY_PHASE_STORAGE_KEY = "devroadmap:island-day-phase:v1";
  const DAY_PHASE_SAVE_INTERVAL = 5000;
  let lastDayPhaseSave = 0;

  function readSavedDayPhase() {
    try {
      const raw = localStorage.getItem(DAY_PHASE_STORAGE_KEY);
      if (!raw) return 0;
      const saved = JSON.parse(raw);
      if (!saved || !Number.isFinite(saved.phase) || !Number.isFinite(saved.savedAt)) return 0;
      const elapsed = Math.max(0, Date.now() - saved.savedAt);
      return ((saved.phase + elapsed / DAY_CYCLE_DURATION_MS) % 1 + 1) % 1;
    } catch (error) {
      console.warn("Could not read saved island day phase:", error);
      return 0;
    }
  }

  function saveDayPhase(force = false) {
    const now = performance.now();
    if (!force && now - lastDayPhaseSave < DAY_PHASE_SAVE_INTERVAL) return;
    const phase = (((now - dayCycleStart) / DAY_CYCLE_DURATION_MS) % 1 + 1) % 1;
    try {
      localStorage.setItem(DAY_PHASE_STORAGE_KEY, JSON.stringify({
        phase,
        savedAt: Date.now()
      }));
      lastDayPhaseSave = now;
    } catch (error) {
      console.warn("Could not save island day phase:", error);
    }
  }

  function render(time = 0, dt = 0) {
    if (!renderer || !scene || !camera) return;
    if (island && !drag && !reducedMotion.matches) {
      island.rotation.y += (yaw - island.rotation.y) * (1 - Math.exp(-dt * 3.2));
    } else if (island) {
      island.rotation.y = yaw;
    }

    // Keep the robot and rendering responsive, while updating background
    // animation and lighting at 30 Hz in the enlarged view.
    let decorationDt = dt;
    let updateDecorations = true;
    if (zoomed && !reducedMotion.matches) {
      decorationAccumulator += dt;
      updateDecorations = decorationAccumulator >= ZOOM_DECORATION_INTERVAL;
      if (updateDecorations) {
        decorationDt = decorationAccumulator;
        decorationAccumulator = 0;
      }
    }

    if (dayNight && updateDecorations) {
      // One complete day lasts four minutes. Lighting and sky are interpolated,
      // so there are no abrupt transitions between dawn, noon, dusk and night.
      const phase = (((performance.now() - dayCycleStart) / DAY_CYCLE_DURATION_MS) % 1 + 1) % 1;
      saveDayPhase();
      const daylight = (Math.cos(phase * Math.PI * 2) + 1) * .5;
      const warm = Math.max(0, 1 - Math.abs(daylight - .48) / .28);
      const night = 1 - daylight;
      const sky = dayNight.skyScratch.copy(dayNight.colors.daySky)
        .lerp(dayNight.colors.nightSky, Math.pow(night, .92))
        .lerp(dayNight.colors.dawnSky, warm * .34);
      const horizon = dayNight.horizonScratch.copy(dayNight.colors.dayHorizon)
        .lerp(dayNight.colors.nightHorizon, night)
        .lerp(dayNight.colors.dawnHorizon, warm * .72);
      // The CSS backdrop does not need a style recalculation on every render.
      if (time * 1000 - dayNight.lastSkyCssUpdate >= 100) {
        const skyHex = "#" + sky.getHexString();
        const horizonHex = "#" + horizon.getHexString();
        const background = `radial-gradient(ellipse at 50% 68%, ${horizonHex} 0%, transparent 64%), linear-gradient(180deg, ${skyHex} 0%, ${horizonHex} 100%)`;
        if (background !== dayNight.lastSkyCss) {
          canvas.style.background = background;
          dayNight.lastSkyCss = background;
        }
        dayNight.lastSkyCssUpdate = time * 1000;
      }

      dayNight.hemi.color.copy(dayNight.colors.hemiDay).lerp(dayNight.colors.hemiNight, night);
      dayNight.hemi.groundColor.copy(dayNight.colors.groundDay).lerp(dayNight.colors.groundNight, night);
      dayNight.hemi.intensity = .62 + daylight * 1.28;
      dayNight.sunLight.color.copy(dayNight.colors.sunDay).lerp(dayNight.colors.sunNight, night);
      dayNight.sunLight.color.lerp(dayNight.colors.sunset, warm * .72);
      dayNight.sunLight.intensity = .18 + daylight * 2.0;
      dayNight.sunLight.position.set(-7 + Math.sin(phase * Math.PI * 2) * 5, 2 + daylight * 12, 7 + Math.cos(phase * Math.PI * 2) * 3);
      dayNight.sunOrb.visible = daylight > .12;
      dayNight.sunOrb.position.set(-8.7 + Math.sin(phase * Math.PI * 2) * 4, 1.0 + daylight * 5.2, -11);
      dayNight.sunOrb.material.color.copy(dayNight.colors.sunOrbDay).lerp(dayNight.colors.sunOrbSet, warm);
      dayNight.moon.visible = night > .38;
      dayNight.moon.material.opacity = clamp((night - .25) * 1.5, 0, .82);
      dayNight.moon.position.set(8.0 - Math.sin(phase * Math.PI * 2) * 2, 2.5 + night * 4.0, -20);
      dayNight.cloudLight.copy(dayNight.colors.cloudDay).lerp(dayNight.colors.cloudNight, night * .72);
    }

    if (updateDecorations) {
    clouds.forEach(({ root, origin, speed, phase }) => {
      root.position.x = origin.x + Math.sin(time * speed + phase) * .42;
      root.position.y = origin.y + Math.sin(time * speed * .8 + phase) * .10;
    });
    pollen.forEach((particle) => {
      const phase = time * particle.speed + particle.phase;
      particle.mesh.position.set(
        particle.origin.x + Math.sin(phase) * .12,
        particle.origin.y + Math.sin(phase * 1.4) * .22,
        particle.origin.z + Math.cos(phase) * .12
      );
    });
    pets.forEach((pet) => {
      if (pet.mixer && !reducedMotion.matches) pet.mixer.update(decorationDt);
      if (reducedMotion.matches) return;
      pet.stateTime -= decorationDt;
      if (pet.walking) {
        const dx = pet.target.x - pet.root.position.x;
        const dz = pet.target.z - pet.root.position.z;
        const distance = Math.hypot(dx, dz);
        if (distance < .10) {
          pet.walking = false;
          pet.moveSpeed = 0;
          pet.stateTime = 2.5 + pet.random() * 4.5;
          pet.switchAnimation("idle");
        } else {
          // Accelerate gently at the start and ease down as the pet reaches its target.
          const desiredSpeed = Math.min(pet.speed, distance * 2.4);
          pet.moveSpeed += (desiredSpeed - pet.moveSpeed) * (1 - Math.exp(-decorationDt * 5));
          const step = Math.min(distance, pet.moveSpeed * decorationDt);
          pet.root.position.x += dx / distance * step;
          pet.root.position.z += dz / distance * step;

          // Turn along the shortest angular path instead of snapping instantly.
          const targetRotation = Math.atan2(-dx, -dz);
          const angleDelta = Math.atan2(
            Math.sin(targetRotation - pet.root.rotation.y),
            Math.cos(targetRotation - pet.root.rotation.y)
          );
          pet.root.rotation.y += angleDelta * (1 - Math.exp(-decorationDt * 10));
        }
      } else if (pet.stateTime <= 0) {
        const angle = pet.random() * Math.PI * 2;
        const radius = .55 + pet.random() * 1.25;
        pet.target = {
          x: clamp(pet.home.x + Math.cos(angle) * radius, -5.0, 5.0),
          z: clamp(pet.home.z + Math.sin(angle) * radius, -4.0, 3.8)
        };
        pet.walking = true;
        pet.stateTime = 1.5 + pet.random() * 2.5;
        pet.switchAnimation("walk");
      }
    });
    }
    if (robot) {
      if (zoomStepButton) {
        zoomStepButton.disabled = robot.walking || robot.falling;
        zoomStepButton.textContent = robot.falling ? "Робот падает…" : robot.walking ? "Шаг выполняется…" : "Сделать шаг";
      }
      if (robot.mixer && !reducedMotion.matches) robot.mixer.update(dt);
      if (robot.programLoop && !robot.walking && !robot.falling && !robot.turning && !robot.commandQueue.length) {
        robot.commandQueue = robot.programLoopCommands.map(command => ({ ...command }));
      }
      if (!robot.walking && !robot.falling && !robot.turning && robot.commandQueue.length) {
        const command = robot.commandQueue.shift();
        if (command.type === "move") {
          robot.stepsRemaining = Math.max(1, Math.min(9999, Math.floor(Number(command.count) || 1)));
          startRobotStep();
        } else if (command.type === "turn") {
          robot.turnStartRotation = robot.root.rotation.y;
          robot.turnDelta = command.direction === "left" ? Math.PI / 2 : -Math.PI / 2;
          robot.turnElapsed = 0;
          robot.turning = true;
        }
      }
      if (robot.turning) {
        robot.turnElapsed += dt;
        const progress = Math.min(1, robot.turnElapsed / .28);
        const eased = progress * progress * (3 - 2 * progress);
        robot.root.rotation.y = robot.turnStartRotation + robot.turnDelta * eased;
        if (progress >= 1) {
          robot.turning = false;
          saveRobotPosition(true);
        }
      }
      if (robot.walking && !robot.falling) {
        const dx = robot.target.x - robot.root.position.x;
        const dz = robot.target.z - robot.root.position.z;
        const distance = Math.hypot(dx, dz);
        if (distance <= .035) {
          robot.root.position.x = robot.target.x;
          robot.root.position.z = robot.target.z;
          robot.walking = false;
          robot.moveSpeed = 0;
          if (robot.target.fall) {
            robot.stepsRemaining = 0;
            robot.commandQueue.length = 0;
            haltProgramLoop("fall");
            robot.falling = true;
            robot.fallVelocity = 0;
            robot.fallTime = 0;
            const fallX = robot.target.x - robot.gridX;
            const fallZ = robot.target.z - robot.gridZ;
            const fallLength = Math.hypot(fallX, fallZ) || 1;
            robot.fallDirection = { x: fallX / fallLength, z: fallZ / fallLength };
            robot.switchAnimation("fall");
          } else {
            robot.gridX = robot.target.x;
            robot.gridZ = robot.target.z;
            robot.stepsRemaining = Math.max(0, robot.stepsRemaining - 1);
            saveRobotPosition(true);
            if (robot.stepsRemaining > 0) {
              startRobotStep();
            } else {
              // At the end of a cyclic program, keep walk active when the
              // first command is also movement. The next frame refills the
              // queue and starts that move without an idle/reset frame.
              const continuesWalkAcrossLoop =
                robot.programLoop &&
                robot.commandQueue.length === 0 &&
                robot.programLoopCommands[0]?.type === "move";
              if (!continuesWalkAcrossLoop) robot.switchAnimation("idle");
            }
          }
        } else {
          const step = Math.min(distance, robot.speed * dt);
          robot.root.position.x += dx / distance * step;
          robot.root.position.z += dz / distance * step;
          if (robot.target.fall) {
            // Lean along the actual step vector, not a fixed world axis.
            const fallX = robot.target.x - robot.gridX;
            const fallZ = robot.target.z - robot.gridZ;
            const fallLength = Math.hypot(fallX, fallZ) || 1;
            const progress = clamp(1 - (distance - step) / fallLength, 0, 1);
            const tilt = progress * .48;
            robot.lean.rotation.x = tilt;
          } else {
            robot.lean.rotation.x += (0 - robot.lean.rotation.x) * (1 - Math.exp(-dt * 10));
          }
        }
      }
      if (robot.falling) {
        robot.fallTime += dt;
        robot.fallVelocity += 9.8 * dt;
        robot.root.position.y -= robot.fallVelocity * dt;
        // Carry the robot slightly beyond the edge in the direction of its last step.
        const fallDirection = robot.fallDirection || { x: 0, z: 1 };
        robot.root.position.x += fallDirection.x * 1.1 * dt;
        robot.root.position.z += fallDirection.z * 1.1 * dt;
        if (!reducedMotion.matches) {
          // Continue leaning along the same world-space direction as the last step.
          const tilt = Math.min(1.2, .48 + robot.fallTime * 1.8);
          robot.lean.rotation.x = tilt;
        }
        if (robot.root.position.y < -8) {
          robot.root.position.set(0, .02, 0);
          robot.lean.rotation.x = 0;
          robot.gridX = 0;
          robot.gridZ = 0;
          robot.target = { x: 0, z: 0 };
          robot.falling = false;
          robot.fallVelocity = 0;
          robot.fallTime = 0;
          robot.fallDirection = { x: 0, z: 0 };
          robot.switchAnimation("idle");
          saveRobotPosition(true);
        }
      }
    }
    savePetPositions();
    saveRobotPosition();
    if (updateDecorations) bees.forEach((bee, index) => {
      const phase = time * (index ? 0.82 : 1.05) + index * 2.4;
      bee.root.position.set(
        bee.origin.x + Math.cos(phase) * (index ? 1.35 : .8),
        bee.origin.y + Math.sin(phase * 2.1) * .16,
        bee.origin.z + Math.sin(phase) * (index ? .72 : .48)
      );
      bee.root.rotation.y = -phase + .7;
      const flap = reducedMotion.matches ? .2 : Math.sin(time * 24 + index) * .42;
      bee.wings[0].rotation.z = -flap;
      bee.wings[1].rotation.z = flap;
    });
    renderer.render(scene, camera);
  }

  async function init() {
    try {
      const THREE = await import("https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js");
      if (disposed || !canvas.isConnected) return;

      renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: false,
        powerPreference: "low-power"
      });
      updatePixelRatio(false);
      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      const restoredDayPhase = readSavedDayPhase();
      dayCycleStart = performance.now() - restoredDayPhase * DAY_CYCLE_DURATION_MS;

      scene = new THREE.Scene();
      camera = new THREE.OrthographicCamera(-7.8, 7.8, 5.5, -5.5, .1, 60);
      camera.position.set(13, 11, 15);
      camera.lookAt(0, .15, 0);
      restoreCameraPosition();
      updateCamera();
      const hemi = new THREE.HemisphereLight(0xfff8e8, 0x8493a8, 1.9);
      scene.add(hemi);
      const sun = new THREE.DirectionalLight(0xfff0d4, 2.0);
      sun.position.set(-7, 13, 9);
      scene.add(sun);
      const cloudLight = new THREE.Color("#fffdf7");
      dayNight = {
        hemi,
        sunLight: sun,
        cloudLight,
        skyScratch: new THREE.Color(),
        horizonScratch: new THREE.Color(),
        lastSkyCssUpdate: -Infinity,
        lastSkyCss: "",
        colors: {
          daySky: new THREE.Color("#83c7ed"),
          nightSky: new THREE.Color("#101b3d"),
          dayHorizon: new THREE.Color("#f5d9ad"),
          nightHorizon: new THREE.Color("#27345a"),
          dawnSky: new THREE.Color("#d78e9d"),
          dawnHorizon: new THREE.Color("#f4a879"),
          hemiDay: new THREE.Color("#fff8e8"),
          hemiNight: new THREE.Color("#9aaedc"),
          groundDay: new THREE.Color("#84936f"),
          groundNight: new THREE.Color("#293653"),
          sunDay: new THREE.Color("#fff0d4"),
          sunNight: new THREE.Color("#9eafd9"),
          sunset: new THREE.Color("#ff9b72"),
          sunOrbDay: new THREE.Color("#ffe6a8"),
          sunOrbSet: new THREE.Color("#ff9a72"),
          cloudDay: new THREE.Color("#fffdf7"),
          cloudNight: new THREE.Color("#9ba9c9")
        }
      };

      const random = (seed) => {
        let value = seed >>> 0;
        return () => {
          value = (Math.imul(1664525, value) + 1013904223) >>> 0;
          return value / 4294967296;
        };
      };
      const rand = random(1758);
      const pick = (items) => items[Math.floor(rand() * items.length)];

      // Original Honeyblock Haven composition: clouds stay behind the island.
      const skyCloudMaterial = new THREE.MeshLambertMaterial({ color: "#fffdf7" });
      const cloudShadeMaterial = new THREE.MeshLambertMaterial({ color: "#e6f1e9" });
      dayNight.cloudLight = skyCloudMaterial.color;
      const cloudGeometry = new THREE.BoxGeometry(1, 1, 1);
      const cloudSpecs = [
        [-7.35, 2.0, -2.9, 1.03],
        [-1.4, 3.6, -8.3, .68],
        [5.6, 2.9, -4.6, 1.03],
        [-9.6, 1.4, 2.9, .65],
        [9.3, 1.2, 1.3, .67]
      ];
      cloudSpecs.forEach(([x, y, z, scale], index) => {
        const root = new THREE.Group();
        root.position.set(x, y, z);
        root.scale.setScalar(scale);
        const puff = (px, py, pz, sx, sy, sz, shade = false) => {
          const mesh = new THREE.Mesh(cloudGeometry, shade ? cloudShadeMaterial : skyCloudMaterial);
          mesh.position.set(px, py, pz);
          mesh.scale.set(sx, sy, sz);
          root.add(mesh);
        };
        puff(0, 0, 0, 2.0, .28, .78, true);
        puff(-.48, .14, 0, 1.22, .48, .72);
        puff(.35, .19, -.02, 1.25, .54, .76);
        puff(.92, .08, .02, .92, .38, .68);
        puff(-.08, .43, -.04, .82, .46, .68);
        scene.add(root);
        clouds.push({ root, origin: { x, y }, speed: .045 + index * .009, phase: index * 1.17 });
      });

      const sunOrb = new THREE.Mesh(
        new THREE.SphereGeometry(.62, 12, 10),
        new THREE.MeshBasicMaterial({ color: "#ffe6a8" })
      );
      sunOrb.position.set(-8.7, 5.6, -11);
      scene.add(sunOrb);
      const moonMaterial = new THREE.MeshBasicMaterial({
        color: "#dce7ff", transparent: true, opacity: 0, depthWrite: false
      });
      const moon = new THREE.Mesh(new THREE.SphereGeometry(.48, 12, 10), moonMaterial);
      moon.position.set(8, 5, -20);
      scene.add(moon);
      dayNight.sunOrb = sunOrb;
      dayNight.moon = moon;

      // Thirty-three quiet pollen motes, matching the source scene's atmosphere.
      const pollenGeometry = new THREE.SphereGeometry(.027, 5, 4);
      const pollenMaterial = new THREE.MeshBasicMaterial({ color: "#ffe6a0", transparent: true, opacity: .76 });
      for (let i = 0; i < 33; i++) {
        const origin = {
          x: (rand() - .5) * 11.5,
          y: .25 + rand() * 3.2,
          z: (rand() - .5) * 8.5
        };
        const mesh = new THREE.Mesh(pollenGeometry, pollenMaterial);
        mesh.position.set(origin.x, origin.y, origin.z);
        scene.add(mesh);
        pollen.push({ mesh, origin, speed: .12 + rand() * .18, phase: rand() * Math.PI * 2 });
      }

      island = new THREE.Group();
      scene.add(island);
      const cube = new THREE.BoxGeometry(1, 1, 1);
      const batches = new Map();
      const addVoxel = (color, x, y, z, sx = .96, sy = .46, sz = .96) => {
        if (!batches.has(color)) batches.set(color, []);
        batches.get(color).push({ x, y, z, sx, sy, sz });
      };
      const grass = ["#78a94f", "#83b65a", "#91bd64", "#6d9d49", "#86b45a"];
      const dirt = ["#a8754e", "#b68155", "#986944", "#c08a5b"];
      const rock = ["#827d7b", "#928985", "#77757a", "#a29a91"];
      const inside = (x, z, scale = 1) => x * x + (z * 1.15) ** 2 < 52 * scale;
      robotWalkableCells = [];
      robotFenceCells = new Set();
      robotTreeCells = new Set();

      // Broad oval island with a visible, irregular layered underside.
      for (let x = -6; x <= 6; x++) {
        for (let z = -5; z <= 5; z++) {
          if (!inside(x, z)) continue;
          const edge = !inside(x + 1, z) || !inside(x - 1, z) ||
            !inside(x, z + 1) || !inside(x, z - 1);
          const top = -.20 + (rand() - .5) * .045;
          robotWalkableCells.push({ x, z, y: top + .12 });
          addVoxel(pick(grass), x, top, z, .98, .24, .98);
          addVoxel(pick(dirt), x, -.69, z, .98, .72, .98);
          addVoxel(pick(rock), x, -1.32, z, .98, .56, .98);
          if (!edge && rand() > .18) addVoxel(pick(rock), x, -1.83, z, .96, .48, .96);
          if (!edge && rand() > .58) addVoxel(pick(rock), x, -2.27, z, .94, .40, .94);
          if (edge && rand() > .42) {
            addVoxel(pick(dirt), x, -.49, z, .98, .12, .98);
          }
        }
      }

      // Winding ochre path, embedded in the grass rather than floating on top.
      const pathCells = [
        [-5, 1], [-4, 1], [-3, 1], [-2, 1], [-1, 0], [0, 0],
        [1, -1], [2, -1], [3, -2], [3, -3], [2, -4], [1, -4],
        [-1, -3], [-2, -3], [-3, -2], [-4, -2]
      ];
      pathCells.forEach(([x, z], i) => {
        addVoxel(i % 3 ? "#b99168" : "#c5a078", x, -.065, z, .96, .12, .96);
        if (i % 4 === 0) addVoxel("#d4b38a", x - .18, .012, z + .13, .22, .035, .18);
      });

      // Original pond footprint with a stepped bank and a small waterfall.
      const pondCells = [[3, 2], [3, 3], [4, 1], [4, 2], [4, 3], [4, 4], [5, 1], [5, 2], [5, 3], [6, 2]];
      robotWaterCells = new Set(pondCells.map(([x, z]) => String(x) + "," + String(z)));
      const blockedRobotCells = new Set([
        ...pondCells.map(([x, z]) => String(x) + "," + String(z)),
        "1,-4", "1,-3", "2,-4", "2,-3", "4,-3", "5,-3", "4,-2", "5,-2",
        "-3,-2", "-5,-2", "-5,-3", "-1,-3",
        "-3,-4", "-2,-4", "3,-4"
      ]);
      robotWalkableCells = robotWalkableCells.filter(({ x, z }) =>
        !blockedRobotCells.has(String(x) + "," + String(z))
      );
      const isIslandCell = (x, z) =>
        x >= -6 && x <= 6 && z >= -5 && z <= 5 && inside(x, z);
      const edgeDirections = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      robotEdgeTargets = robotWalkableCells.flatMap(({ x, z }) =>
        edgeDirections
          .filter(([dx, dz]) => !isIslandCell(x + dx, z + dz))
          .map(([dx, dz]) => ({ fromX: x, fromZ: z, x: x + dx, z: z + dz }))
      );
      pondCells.forEach(([x, z], i) => {
        addVoxel("#b6a982", x, -.055, z, .98, .17, .98);
        addVoxel(i % 3 ? "#62c4bd" : "#76d0c5", x, .035, z, .91, .10, .91);
      });
      addVoxel("#69c9c1", 6.05, -.35, 2.0, .13, .62, .78);
      addVoxel("#8bd9cd", 6.10, -.68, 2.0, .14, .18, .82);
      [[3, 1], [5, 3]].forEach(([x, z]) => {
        addVoxel("#4d9561", x, .10, z, .38, .07, .32);
        addVoxel("#f2a6b5", x, .18, z, .12, .08, .12);
      });

      function tree(x, z, scale, leaves) {
        // Each tree occupies a 2x2 grid footprint.
        const treeMinX = Math.floor(x);
        const treeMaxX = Math.ceil(x);
        const treeMinZ = Math.floor(z);
        const treeMaxZ = Math.ceil(z);
        for (let cellX = treeMinX; cellX <= treeMaxX; cellX++) {
          for (let cellZ = treeMinZ; cellZ <= treeMaxZ; cellZ++) {
            robotTreeCells.add(String(cellX) + "," + String(cellZ));
          }
        }
        const v = (color, dx, y, dz, sx, sy, sz) =>
          addVoxel(color, x + dx * scale, -.02 + y * scale, z + dz * scale,
            sx * scale, sy * scale, sz * scale);
        v("#79553a", 0, .92, 0, .48, 1.82, .48);
        v("#956b43", .12, .90, .25, .12, 1.52, .06);
        v("#765039", -.28, .82, -.18, .30, .12, .30);
        v(leaves[1], 0, 1.77, 0, 1.85, .62, 1.72);
        v(leaves[0], -.42, 2.12, .02, 1.62, .72, 1.58);
        v(leaves[0], .40, 2.24, -.25, 1.72, .72, 1.58);
        v(leaves[2], -.06, 2.57, -.12, 1.35, .54, 1.30);
        v(leaves[1], .17, 2.88, -.22, .92, .34, .90);
        v(leaves[0], -.62, 1.82, -.18, .62, .48, .66);
        v(leaves[2], .64, 1.88, .08, .66, .48, .68);
        for (let i = 0; i < 7; i++) {
          const dx = (rand() - .5) * 1.65;
          const dz = (rand() - .5) * 1.45;
          v(pick(leaves), dx, 1.65 + rand() * .9, dz, .18, .16, .18);
        }
      }
      tree(1.45, -3.55, 1.27, ["#57975a", "#75ac5d", "#3f8250"]);
      tree(4.68, -2.57, .86, ["#6aa45c", "#8cba67", "#4b8d50"]);
      // Tree cells remain part of the island floor; collision is handled by robotTreeCells.

      function flower(x, z, petal, scale = 1) {
        addVoxel("#4c8750", x, -.005 + .28 * scale, z, .065 * scale, .50 * scale, .065 * scale);
        addVoxel("#78a956", x - .09 * scale, .02 + .29 * scale, z, .16 * scale, .055 * scale, .08 * scale);
        for (const [dx, dz] of [[.13, 0], [-.13, 0], [0, .13], [0, -.13]]) {
          addVoxel(petal, x + dx * scale, .10 + .57 * scale, z + dz * scale,
            .15 * scale, .095 * scale, .15 * scale);
        }
        addVoxel("#ffe18b", x, .14 + .62 * scale, z, .105 * scale, .07 * scale, .105 * scale);
      }

      // Low shrubs and scattered meadow tufts.
      for (const [x, z, scale] of [[-3.8, .2, .7], [-4.2, 2.2, .55], [.0, 3.7, .62], [2.5, -1.2, .55], [-.8, -4.0, .58]]) {
        addVoxel("#548e4c", x, .015, z, .72 * scale, .40 * scale, .68 * scale);
        addVoxel("#77ad58", x - .23 * scale, .22 * scale, z + .06, .48 * scale, .38 * scale, .48 * scale);
        addVoxel("#8fbd65", x + .22 * scale, .20 * scale, z - .12, .46 * scale, .34 * scale, .44 * scale);
      }
      for (let i = 0; i < 22; i++) {
        const x = (rand() - .5) * 10.5;
        const z = (rand() - .5) * 8.2;
        if (!inside(x, z, .90)) continue;
        addVoxel(i % 3 ? "#78ad55" : "#8cbd62", x, .02 + rand() * .03, z,
          .065, .18 + rand() * .17, .065);
      }

      // Small stepping stones and mushrooms from the original meadow.
      for (const [x, z] of [[-2.8, -3.4], [-2.2, -3.15], [-1.6, -2.9], [-1.0, -2.65], [-.4, -2.4]]) {
        addVoxel("#aa9b89", x, -.005, z, .40, .12, .30);
        addVoxel("#d0b99a", x - .03, .065, z - .02, .27, .055, .20);
      }
      function mushroom(x, z, cap) {
        addVoxel("#eee0c7", x, .16, z, .13, .32, .13);
        addVoxel(cap, x, .36, z, .42, .16, .40);
        addVoxel("#fff0d8", x - .10, .34, z - .08, .07, .055, .07);
      }
      mushroom(-4.43, 1.33, "#d77d68");
      mushroom(-4.68, 1.65, "#e4a16e");
      mushroom(2.58, -2.8, "#c97d69");
      mushroom(2.94, -2.76, "#e3a16c");

      // Four distinct little wooden hives, with roofs and dark entrances.
      function hive(x, z, scale, bodyColor, roofColor) {
        robotHiveCells.add(String(Math.round(x)) + "," + String(Math.round(z)));
        const y = .02;
        addVoxel("#79543a", x, y + .13 * scale, z, .78 * scale, .22 * scale, .72 * scale);
        addVoxel(bodyColor, x, y + .48 * scale, z, .70 * scale, .52 * scale, .66 * scale);
        addVoxel(roofColor, x, y + .79 * scale, z, .88 * scale, .16 * scale, .82 * scale);
        addVoxel("#f0c879", x, y + .91 * scale, z, .64 * scale, .12 * scale, .60 * scale);
        addVoxel("#5a3b2d", x, y + .40 * scale, z + .337 * scale, .19 * scale, .10 * scale, .035);
        addVoxel("#e9bd72", x - .27 * scale, y + .47 * scale, z + .344 * scale, .07 * scale, .05 * scale, .025);
      }
      hive(-2.9, -2.15, 1.16, "#d99a43", "#a96b36");
      hive(-4.82, -1.75, .80, "#d78b58", "#9b6541");
      hive(-4.55, -3.1, .89, "#b69acb", "#806b9e");
      hive(-1.13, -3.4, .84, "#9bbb71", "#6f9455");

      // Two short split-rail fences, kept behind the trees and hives.
      function fence(x, z, count) {
        for (let i = 0; i < count; i++) {
          const px = x + i * .48;
          robotFenceCells.add(String(Math.round(px)) + "," + String(Math.round(z)));
          addVoxel("#79563c", px, .25, z, .12, .52, .12);
          addVoxel("#b58a5e", px, .49, z, .14, .08, .14);
        }
        addVoxel("#a8794e", x + (count - 1) * .24, .31, z, count * .48, .09, .10);
        addVoxel("#8f6848", x + (count - 1) * .24, .12, z, count * .48, .08, .10);
      }
      fence(-3.4, -4.23, 3);
      fence(2.95, -3.65, 2);
      // Fence cells must be excluded from both direct movement and pathfinding.
      robotWalkableCells = robotWalkableCells.filter(({ x, z }) =>
        !robotFenceCells.has(String(x) + "," + String(z))
      );
      robotEdgeTargets = robotWalkableCells.flatMap(({ x, z }) =>
        edgeDirections
          .filter(([dx, dz]) => !isIslandCell(x + dx, z + dz))
          .map(([dx, dz]) => ({ fromX: x, fromZ: z, x: x + dx, z: z + dz }))
      );

      // Flowers in small, irregular groups instead of a uniform grid.
      [
        [-4.6, -0.2, "#f2a2b5"], [-4.2, .8, "#fff0d2"], [-3.8, 2.6, "#e5b5e7"],
        [-2.6, 2.9, "#f5c875"], [-1.8, 1.8, "#f3a2b8"], [-.6, 3.6, "#fff0d2"],
        [.2, 2.4, "#e5b5e7"], [1.0, 1.3, "#f5c875"], [1.8, .4, "#f3a2b8"],
        [2.0, -1.8, "#fff0d2"], [3.2, -1.1, "#e5b5e7"], [4.2, -.2, "#f5c875"],
        [-3.6, -1.0, "#fff0d2"], [-2.2, -.4, "#f3a2b8"], [-.8, -1.7, "#e5b5e7"],
        [.0, -2.7, "#f5c875"], [1.1, -3.8, "#f3a2b8"], [4.8, 2.8, "#fff0d2"]
      ].forEach(([x, z, color], i) => flower(x, z, color, i % 4 === 0 ? .82 : .68));

      // Batch all static blocks by material: hundreds of blocks, only a few draw calls.
      const transform = new THREE.Object3D();
      for (const [color, cells] of batches) {
        const material = new THREE.MeshLambertMaterial({ color });
        const mesh = new THREE.InstancedMesh(cube, material, cells.length);
        cells.forEach((cell, index) => {
          transform.position.set(cell.x, cell.y, cell.z);
          transform.scale.set(cell.sx, cell.sy, cell.sz);
          transform.updateMatrix();
          mesh.setMatrixAt(index, transform.matrix);
        });
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
        island.add(mesh);
      }

      // Soft contact shadow beneath the floating terrain.
      const shadow = new THREE.Mesh(
        new THREE.CircleGeometry(6.2, 40),
        new THREE.MeshBasicMaterial({ color: 0x35415c, transparent: true, opacity: .10, depthWrite: false })
      );
      shadow.rotation.x = -Math.PI / 2;
      shadow.position.set(0, -1.48, 0);
      shadow.scale.set(1, .76, 1);
      island.add(shadow);

      function box(parent, color, x, y, z, sx, sy, sz) {
        const mesh = new THREE.Mesh(cube, new THREE.MeshLambertMaterial({ color }));
        mesh.position.set(x, y, z);
        mesh.scale.set(sx, sy, sz);
        parent.add(mesh);
        return mesh;
      }

      function makeBee(x, y, z, scale) {
        const root = new THREE.Group();
        root.scale.setScalar(scale);
        const body = new THREE.Group();
        root.add(body);
        box(body, "#f6bd48", 0, 0, 0, .54, .42, .78);
        box(body, "#493d42", 0, -.01, -.17, .56, .43, .13);
        box(body, "#493d42", 0, -.01, .13, .56, .43, .13);
        box(body, "#fff0cb", 0, -.07, .39, .38, .25, .05);
        box(body, "#493d42", -.15, .11, .42, .08, .12, .035);
        box(body, "#493d42", .15, .11, .42, .08, .12, .035);
        const wings = [];
        for (const side of [-1, 1]) {
          const wing = new THREE.Group();
          wing.position.set(side * .18, .28, -.1);
          body.add(wing);
          box(wing, "#d9eff1", side * .19, .04, 0, .36, .055, .24);
          box(wing, "#fffafa", side * .22, .075, 0, .27, .025, .18);
          wings.push(wing);
        }
        root.position.set(x, y, z);
        island.add(root);
        return { root, wings, origin: { x, y, z } };
      }
      bees = [
        makeBee(.1, 2.05, .3, .44),
        makeBee(-3.6, 1.65, .1, .32)
      ];

      island.rotation.y = yaw;
      resize();
      startLoop();
      if (reducedMotion.matches) render(performance.now() * 0.001);

      // Pets are optional: a loader/CDN failure must never prevent the island
      // itself from being initialized and rendered.
      import("https://cdn.jsdelivr.net/npm/three@0.187.0/examples/jsm/loaders/GLTFLoader.js")
        .then(({ GLTFLoader }) => {
          if (disposed || !island) return;
          loadPets(THREE, GLTFLoader);
          loadRobot(THREE, GLTFLoader);
        })
        .catch((error) => {
          console.warn("Island GLB models could not be initialized:", error);
        });
    } catch (error) {
      console.warn("Sidebar island could not be initialized:", error);
      holder.classList.add("is-fallback");
      canvas.hidden = true;
    }
  }


  function loadPets(THREE, GLTFLoader) {
    const loader = new GLTFLoader();
    const specs = [
      { name: "pug", file: "pug.glb", x: -2.65, z: 1.55, scale: .72, seed: 17 },
      { name: "ginger cat", file: "ginger_cat.glb", x: .15, z: 2.75, scale: .72, seed: 29 },
      { name: "frog", file: "frog.glb", x: 4.05, z: -.25, scale: .78, seed: 43 },
      { name: "chick", file: "chick.glb", x: -2.45, z: 3.05, scale: .68, seed: 61 }
    ];
    const savedPositions = readSavedPetPositions();
    const makeRandom = (seed) => {
      let value = seed >>> 0;
      return () => {
        value = (Math.imul(1664525, value) + 1013904223) >>> 0;
        return value / 4294967296;
      };
    };

    specs.forEach(async (spec) => {
      try {
        const gltf = await loader.loadAsync(`/static/assets/pets/${spec.file}`);
        if (disposed || !island) return;
        const root = new THREE.Group();
        root.position.set(spec.x, .015, spec.z);
        root.scale.setScalar(spec.scale);
        root.rotation.y = (spec.seed % 8) * Math.PI / 4;
        root.add(gltf.scene);
        island.add(root);

        gltf.scene.traverse((node) => {
          if (!node.isMesh || !node.material) return;
          const materials = Array.isArray(node.material) ? node.material : [node.material];
          materials.forEach((material) => {
            if (!material.map) return;
            material.map.magFilter = THREE.NearestFilter;
            material.map.minFilter = THREE.NearestMipmapNearestFilter;
            material.map.generateMipmaps = true;
            material.map.needsUpdate = true;
          });
        });

        const mixer = new THREE.AnimationMixer(gltf.scene);
        const clips = Object.fromEntries(gltf.animations.map((clip) => [clip.name.toLowerCase(), clip]));
        const actions = {};
        ["idle", "walk"].forEach((name) => {
          if (clips[name]) actions[name] = mixer.clipAction(clips[name]);
        });
        const pet = {
          name: spec.name,
          root,
          mixer,
          actions,
          activeAction: null,
          home: { x: spec.x, z: spec.z },
          target: { x: spec.x, z: spec.z },
          walking: false,
          stateTime: 2 + (spec.seed % 5),
          speed: .42 + (spec.seed % 4) * .07,
          moveSpeed: 0,
          random: makeRandom(spec.seed),
          switchAnimation(name) {
            const next = this.actions[name];
            if (!next || this.activeAction === next) return;
            next.reset().fadeIn(.28).play();
            if (this.activeAction) this.activeAction.fadeOut(.28);
            this.activeAction = next;
          }
        };
        restorePetPosition(pet, savedPositions[spec.name]);
        pets.push(pet);
        pet.switchAnimation("idle");
      } catch (error) {
        console.warn(`Could not load island pet "${spec.name}":`, error);
      }
    });
  }


  async function loadRobot(THREE, GLTFLoader) {
    try {
      const loader = new GLTFLoader();
      const gltf = await loader.loadAsync("/static/assets/pets/robot.glb");
      if (disposed || !island) return;

      const root = new THREE.Group();
      root.name = "Mech_00";
      root.position.set(0, .02, 0);
      root.scale.setScalar(.48);
      const lean = new THREE.Group();
      lean.name = "RobotLeanPivot";
      root.add(lean);
      lean.add(gltf.scene);
      island.add(root);

      const mixer = new THREE.AnimationMixer(gltf.scene);
      const idle = gltf.animations.find((clip) => /idle/i.test(clip.name));
      const walk = gltf.animations.find((clip) => /walk|walking|run|move/i.test(clip.name));
      const fall = gltf.animations.find((clip) => /fall|falling|death|drop/i.test(clip.name));
      const actions = {
        idle: idle ? mixer.clipAction(idle) : null,
        walk: walk ? mixer.clipAction(walk) : null,
        fall: fall ? mixer.clipAction(fall) : null
      };
      const makeRandom = (seed) => {
        let value = seed >>> 0;
        return () => {
          value = (Math.imul(1664525, value) + 1013904223) >>> 0;
          return value / 4294967296;
        };
      };

      robot = {
        root, lean, mixer, actions, activeAction: null,
        walking: false, moveSpeed: 0, speed: 1.44, stateTime: 1.8,
        random: makeRandom(9041),
        gridX: 0, gridZ: 0, path: [], falling: false, fallVelocity: 0,
        fallTime: 0, fallDirection: { x: 0, z: 0 }, stepsRemaining: 0,
        commandQueue: [], programLoop: false, programLoopCommands: [],
        turning: false, turnElapsed: 0, turnStartRotation: 0, turnDelta: 0,
        target: { x: 0, z: 0 },
        switchAnimation(name) {
          const next = this.actions[name] || this.actions.idle;
          if (!next) return;
          // A movement clip must keep looping across cell boundaries.
          if (name === "walk") {
            next.setLoop(THREE.LoopRepeat, Infinity);
            next.clampWhenFinished = false;
          }
          // Keep an already-running action alive; only restart it if it really stopped.
          if (this.activeAction === next && next.isRunning()) return;
          next.reset().fadeIn(.3).play();
          if (this.activeAction && this.activeAction !== next) this.activeAction.fadeOut(.3);
          this.activeAction = next;
        }
      };
      restoreRobotPosition();
      robot.switchAnimation("idle");
      window.DevRoadmapRobot = {
        runProgram(commands = []) {
          if (!robot || robot.walking || robot.falling || robot.turning || robot.commandQueue.length) return false;
          if (!Array.isArray(commands) || !commands.length) return false;
          robot.commandQueue = commands.filter(command =>
            command && ((command.type === "move" && Number.isFinite(Number(command.count))) ||
            (command.type === "turn" && (command.direction === "left" || command.direction === "right")))
          ).map(command => ({ ...command }));
          return robot.commandQueue.length > 0;
        },
        startProgramLoop(commands = []) {
          // A leftover queued command must not prevent a fresh Play press once the robot is idle.
          if (!robot || robot.programLoop || robot.walking || robot.falling || robot.turning) return false;
          if (!Array.isArray(commands) || !commands.length) return false;
          const validCommands = commands.filter(command =>
            command && ((command.type === "move" && Number.isFinite(Number(command.count))) ||
            (command.type === "turn" && (command.direction === "left" || command.direction === "right")))
          ).map(command => ({ ...command }));
          if (!validCommands.length) return false;
          robot.programLoopCommands = validCommands;
          robot.programLoop = true;
          robot.commandQueue = validCommands.map(command => ({ ...command }));
          notifyProgramLoopState(true);
          return true;
        },
        stopProgramLoop() {
          return haltProgramLoop("stopped");
        },
        runSteps(count = 1) {
          if (!robot || robot.walking || robot.falling || robot.turning || robot.commandQueue.length) return false;
          const total = Math.max(1, Math.min(99, Math.floor(Number(count) || 1)));
          robot.stepsRemaining = total;
          startRobotStep();
          return true;
        },
        stepForward() {
          return this.runSteps(1);
        }
      };

      console.info("Island robot loaded:", {
        name: "Mech_00",
        animations: gltf.animations.map((clip) => clip.name),
        idleAvailable: Boolean(idle),
        walkAvailable: Boolean(walk),
        roamingArea: "island ground"
      });
      if (!walk) {
        console.warn("Island robot has no walk animation; movement will use its idle pose.");
      }
    } catch (error) {
      console.warn("Could not load animated island robot:", error);
    }
  }

  function updateCamera() {
    if (!camera) return;
    const sinPhi = Math.sin(cameraPhi);
    camera.position.set(
      cameraRadius * sinPhi * Math.sin(cameraTheta),
      cameraRadius * Math.cos(cameraPhi) + .15,
      cameraRadius * sinPhi * Math.cos(cameraTheta)
    );
    camera.lookAt(0, .15, 0);
  }

  function updatePixelRatio(isZoomed) {
    if (!renderer) return;
    // The enlarged view can cover most of the screen. On integrated GPUs,
    // rendering fewer pixels is substantially cheaper; keep the sidebar quality unchanged.
    const maxPixelRatio = isZoomed ? 0.7 : 1.2;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
  }

  function resize() {
    if (!renderer || !activeViewport) return;
    const bounds = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(bounds.width));
    const height = Math.max(1, Math.floor(bounds.height));
    renderer.setSize(width, height, false);
    const halfHeight = 5.5;
    const halfWidth = halfHeight * width / height;
    camera.left = -halfWidth;
    camera.right = halfWidth;
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.updateProjectionMatrix();
    render(performance.now() * 0.001);
  }

  function createZoomOverlay() {
    zoomOverlay = document.createElement("div");
    zoomOverlay.className = "island-zoom-overlay";
    zoomOverlay.setAttribute("data-app-modal", "");
    zoomOverlay.hidden = true;
    zoomOverlay.setAttribute("role", "dialog");
    zoomOverlay.setAttribute("aria-modal", "true");
    zoomOverlay.setAttribute("aria-label", "Увеличенный остров");
    const closeButton = document.createElement("button");
    closeButton.className = "island-zoom-close";
    closeButton.type = "button";
    closeButton.setAttribute("aria-label", "Закрыть увеличенный остров");
    // The close icon is drawn once by the CSS pseudo-elements.
    zoomStepButton = document.createElement("button");
    zoomStepButton.className = "island-zoom-step";
    zoomStepButton.type = "button";
    zoomStepButton.textContent = "Выполнить шаг";
    zoomStepButton.disabled = false;
    zoomStepButton.addEventListener("click", () => {
      document.getElementById("programmer-run-once")?.click();
    });
    zoomOverlay.append(closeButton, zoomStepButton);
    document.body.append(zoomOverlay);
    if ("ResizeObserver" in window) new ResizeObserver(resize).observe(zoomOverlay);
    closeButton.addEventListener("click", closeZoom);
    zoomOverlay.addEventListener("pointerdown", (event) => {
      if (event.target === zoomOverlay) closeZoom();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !zoomOverlay.hidden) closeZoom();
    });
  }

  function openZoom() {
    if (!zoomOverlay || zoomOverlay.hidden) {
      if (!zoomOverlay) createZoomOverlay();
      zoomed = true;
      decorationAccumulator = 0;
      if (window.AppModalManager) window.AppModalManager.open(zoomOverlay);
      else zoomOverlay.hidden = false;
      document.body.classList.add("island-zoom-open");
      activeViewport = zoomOverlay;
      updatePixelRatio(true);
      zoomOverlay.append(canvas);
      resize();
      zoomOverlay.querySelector(".island-zoom-close").focus();
    }
  }

  function closeZoom() {
    if (!zoomOverlay || zoomOverlay.hidden) return;
    zoomed = false;
    decorationAccumulator = 0;
    holder.insertBefore(canvas, originalNextSibling);
    if (window.AppModalManager) window.AppModalManager.close(zoomOverlay);
    else zoomOverlay.hidden = true;
    document.body.classList.remove("island-zoom-open");
    activeViewport = holder;
    updatePixelRatio(false);
    resize();
    const expandButton = holder.querySelector(".sidebar-island-expand");
    if (expandButton) expandButton.focus();
  }

  window.DevRoadmapIsland = window.DevRoadmapIsland || {};
  window.DevRoadmapIsland.setProgrammerHost = (host) => {
    if (zoomed) closeZoom();
    const nextViewport = host instanceof HTMLElement ? host : holder;
    if (canvasResizeObserver && activeViewport) canvasResizeObserver.unobserve(activeViewport);
    if (islandVisibilityObserver && activeViewport) islandVisibilityObserver.unobserve(activeViewport);

    if (nextViewport === holder) {
      holder.insertBefore(canvas, originalNextSibling);
      updatePixelRatio(false);
    } else {
      nextViewport.append(canvas);
      updatePixelRatio(true);
    }
    activeViewport = nextViewport;

    if (canvasResizeObserver) canvasResizeObserver.observe(activeViewport);
    if (islandVisibilityObserver) islandVisibilityObserver.observe(activeViewport);
    visible = !document.hidden;
    resize();
    if (visible) startLoop();
  };

  const expandButton = holder.querySelector(".sidebar-island-expand");
  if (expandButton) expandButton.addEventListener("click", openZoom);

  // Both mouse buttons orbit the island camera; suppress the browser context menu.
  canvas.addEventListener("contextmenu", (event) => {
    event.preventDefault();
  });
  canvas.addEventListener("pointerdown", (event) => {
    if ((event.button !== 0 && event.button !== 2) || drag) return;
    drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    // Orbit the camera around the island, not the island around its own axis.
    cameraTheta -= dx * .008;
    // Match familiar orbit controls: dragging down raises the viewing angle.
    cameraPhi = clamp(cameraPhi - dy * .005, .58, 1.38);
    updateCamera();
    saveCameraPosition();
    render(performance.now() * 0.001);
  });
  const endDrag = (event) => {
    if (drag && (!event || event.pointerId === drag.pointerId)) {
      drag = null;
      saveCameraPosition(true);
    }
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("lostpointercapture", endDrag);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      savePetPositions(true);
      saveRobotPosition(true);
      saveDayPhase(true);
      saveCameraPosition(true);
      stopLoop();
    } else {
      startLoop();
    }
  });
  reducedMotion.addEventListener("change", () => {
    stopLoop();
    render(performance.now() * 0.001);
    startLoop();
  });
  let canvasResizeObserver = null;
  if ("ResizeObserver" in window) {
    canvasResizeObserver = new ResizeObserver(resize);
    canvasResizeObserver.observe(holder);
  } else {
    window.addEventListener("resize", resize, { passive: true });
  }
  let islandVisibilityObserver = null;
  if ("IntersectionObserver" in window) {
    islandVisibilityObserver = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
      if (visible && !document.hidden) startLoop();
      else stopLoop();
    }, { threshold: 0.01 });
    islandVisibilityObserver.observe(activeViewport);
  }
  window.addEventListener("pagehide", () => {
    savePetPositions(true);
    saveRobotPosition(true);
    saveDayPhase(true);
    saveCameraPosition(true);
    disposed = true;
    stopLoop();
    if (renderer) renderer.dispose();
  }, { once: true });

  init();
})();

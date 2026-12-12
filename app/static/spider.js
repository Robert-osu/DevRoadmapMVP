/*
 * DevRoadmap decorative DOM spider.
 * Original implementation based on general techniques observed in:
 * - https://github.com/cyohei9907/web-crawlers
 * - https://github.com/fredfokan/web-crawler
 * No source code copied; both reference repositories currently expose no
 * declared license. This prototype only reads visible text geometry.
 */
(() => {
  function startSpider() {
    if (window.__devRoadmapSpider) return;

  const canvas = document.createElement("canvas");
  canvas.className = "dom-spider-overlay";
  canvas.setAttribute("aria-hidden", "true");
  document.body.appendChild(canvas);

  const ctx = canvas.getContext("2d", { alpha: true });
  const random = (min, max) => min + Math.random() * (max - min);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const mix = (a, b, t) => a + (b - a) * t;
  const smooth = t => t * t * (3 - 2 * t);
  const spiderSpeedMultiplier = () => spiderHeat >= 75 ? 2 : spiderHeat >= 50 ? 5 / 3 : spiderHeat >= 25 ? 4 / 3 : 1;
  const spiderSizeScale = () => spiderHeat >= 75 ? 2 : spiderHeat >= 50 ? 1.7 : spiderHeat >= 25 ? 1.4 : 1;
  // Web visuals follow irritation continuously, without abrupt jumps at tier boundaries.
  const spiderWebScale = () => 0.65 + spiderHeat / 100 * 0.35;
  // Give the flying web a clearly visible, continuous size range across the full heat meter.
  const spiderWebProjectileScale = () => 0.55 + spiderHeat / 100 * 0.9;
  // Larger bodies need a wider planted stance so the feet do not tuck under
  // the torso as the visual scale increases.
  const legSpreadMultiplier = () => spiderHeat >= 75 ? 2 : spiderHeat >= 50 ? 5 / 3 : spiderHeat >= 25 ? 4 / 3 : 1;
  // Keep cursor interaction distances proportional to the spider's enlarged stance.
  const cursorDistanceMultiplier = () => legSpreadMultiplier();

  const config = {
    bodySpeed: 82,
    maxTurnSpeed: 1.45,
    bodyRadius: 10,
    upperLeg: 31,
    lowerLeg: 39,
    stepDuration: 0.19,
    stepLeadSeconds: 0.3,
    stepLeadFraction: 0.3,
    stepPlacementFraction: 0.85,
    cursorNoticeRadius: 145,
    cursorReleaseRadius: 205,
    cursorFleeRadius: 62,
    cursorCrouchRadius: 19,
    cursorFreezeMin: 480,
    cursorFreezeMax: 720,
    // Keep DOM geometry work bounded and avoid rescanning too often.
    scanInterval: 1800,
    maxTextNodes: 1200,
    maxWords: 450,
    webOvershootDistance: 150,
    webShotCooldowns: [10000, 5000, 3000, 1000]
  };

  let width = 0;
  let height = 0;
  let dpr = 1;
  let words = [];
  let lastScan = 0;
  let lastFrame = performance.now();
  let frameId = 0;
  let uiReady = false;
  let restoredState = false;
  let editorActive = false;
  const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
  let paused = document.hidden || motionPreference.matches;
  const cursor = { x: 0, y: 0, active: false, lastMoveAt: 0 };
  let cursorMode = "wander";
  let cursorFreezeUntil = 0;
  let fleeGoal = null;
  let fleeCursorOrigin = null;
  let crouchBlend = 0;
  let crouchPoseActive = false;
  let dragging = false;
  const dragOffset = { x: 0, y: 0 };
  let trapped = false;
  let trapPoint = null;
  let returningCursor = null;
  let trapClicksRemaining = 0;
  let trapInteractionUntil = 0;
  let trapExpiresAt = 0;
  let trapCursorStyle = null;
  let followStartedAt = 0;
  let lastWebShotAt = -Infinity;
  let webShot = null;
  let spiderTaunt = null;
  let spiderHeat = 0;
  let spiderCoolElapsed = 0;
  let dragHeatElapsed = 0;
  let chaseHeatElapsed = 0;
  let crouchHeatElapsed = 0;
  let cursorWasChasing = false;
  // Dialogue content and selection are isolated from spider behaviour.
  const { taunt: spiderTauntsByTier, miss: spiderMissTauntsByTier } = window.SpiderTaunts;


  const body = {
    x: innerWidth * 0.52,
    y: innerHeight * 0.36,
    vx: 0,
    vy: 0,
    angle: Math.PI / 2,
    goal: { x: innerWidth * 0.62, y: innerHeight * 0.44 },
    nextGoalAt: 0
  };

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = width + "px";
    canvas.style.height = height + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function isUsableTextNode(node, styleCache) {
    const parent = node.parentElement;
    if (!parent || !parent.isConnected) return false;
    if (parent.closest("script,style,noscript,textarea,input,select,option,svg,canvas,[aria-hidden='true'],.dom-spider-overlay")) return false;

    let style = styleCache.get(parent);
    if (!style) {
      style = getComputedStyle(parent);
      styleCache.set(parent, style);
    }
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0.05;
  }

  function scanWords() {
    const next = [];
    const styleCache = new WeakMap();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    let visitedNodes = 0;
    while (
      (node = walker.nextNode()) &&
      next.length < config.maxWords &&
      visitedNodes < config.maxTextNodes
    ) {
      visitedNodes++;
      if (!isUsableTextNode(node, styleCache)) continue;
      const text = node.nodeValue || "";
      const matcher = /\S+/g;
      let match;
      while ((match = matcher.exec(text)) && next.length < config.maxWords) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const rect = range.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 4 || rect.bottom < 0 || rect.top > height || rect.right < 0 || rect.left > width) continue;
        next.push({
          range,
          x: rect.left + rect.width * 0.5,
          y: rect.top + rect.height * 0.55
        });
      }
    }
    words = next;
  }

  function refreshAnchor(anchor) {
    if (!anchor || !anchor.range) return anchor;
    try {
      const rect = anchor.range.getBoundingClientRect();
      if (!rect.width || !rect.height || rect.bottom < -80 || rect.top > height + 80) return null;
      return { ...anchor, x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.55 };
    } catch {
      return null;
    }
  }

  function sameWord(a, b) {
    if (!a || !b || !a.range || !b.range) return false;
    const x = a.range;
    const y = b.range;
    return x.startContainer === y.startContainer &&
      x.startOffset === y.startOffset &&
      x.endContainer === y.endContainer &&
      x.endOffset === y.endOffset;
  }

  function nearestWord(point, maxDistance, exclude) {
    let best = null;
    let bestDistance = maxDistance;
    for (const word of words) {
      if (exclude && sameWord(word, exclude)) continue;
      const d = distance(point, word);
      if (d < bestDistance) {
        best = word;
        bestDistance = d;
      }
    }
    return best;
  }

  function chooseGoal(now) {
    const visible = words.filter(word =>
      word.x > 32 && word.x < width - 32 && word.y > 48 && word.y < height - 48
    );
    if (visible.length) {
      const nearby = visible.filter(word => distance(word, body) < Math.min(width, height) * 0.42);
      const pool = nearby.length ? nearby : visible;
      const target = pool[(Math.random() * pool.length) | 0];
      body.goal = { x: target.x + random(-12, 12), y: target.y + random(-12, 12) };
    } else {
      body.goal = { x: random(60, Math.max(61, width - 60)), y: random(90, Math.max(91, height - 90)) };
    }
    body.nextGoalAt = now + random(900, 1900);
  }

  // Six legs: front, middle and rear on each side.
  const legAngles = [0.58, 1.57, 2.56];
  const legs = [];
  for (const side of [1, -1]) {
    legAngles.forEach((angle, index) => {
      const rest = side * angle;
      const leg = {
        side,
        index,
        rest,
        length: (index === 0 || index === 2 ? 0.92 : 0.82) * (config.upperLeg + config.lowerLeg),
        foot: null,
        from: null,
        to: null,
        anchor: null,
        lastAnchor: null,
        duration: config.stepDuration,
        step: 1,
        lift: 0
      };
      legs.push(leg);
    });
  }

  // Three coordinated pairs: two diagonal pairs and the middle pair.
  const legFor = (side, index) => legs.find(leg => leg.side === side && leg.index === index);
  const diagonalPairs = [
    [legFor(1, 0), legFor(-1, 2)],
    [legFor(-1, 0), legFor(1, 2)],
    [legFor(1, 1), legFor(-1, 1)]
  ];
  let nextPairIndex = 0;

  function hipFor(leg) {
    // Attach legs to the left/right sides of the cephalothorax,
    // not radially around the face/front of the body.
    const forwardX = Math.cos(body.angle);
    const forwardY = Math.sin(body.angle);
    const sideX = -forwardY * leg.side;
    const sideY = forwardX * leg.side;
    const longitudinal = [4, 0, -4][leg.index] || 0;

    return {
      x: body.x + forwardX * longitudinal * legSpreadMultiplier() +
        sideX * config.bodyRadius * 0.58 * legSpreadMultiplier(),
      y: body.y + forwardY * longitudinal * legSpreadMultiplier() +
        sideY * config.bodyRadius * 0.58 * legSpreadMultiplier()
    };
  }

  function idealFoot(leg) {
    const angle = body.angle + leg.rest;
    const reach = leg.length * legSpreadMultiplier();
    return {
      x: body.x + Math.cos(angle) * reach,
      y: body.y + Math.sin(angle) * reach
    };
  }

  function stepTarget(leg) {
    const hip = hipFor(leg);
    const ideal = idealFoot(leg);
    const leadSeconds = cursorMode === "flee" ? 0.42 : config.stepLeadSeconds;
    const leadFraction = cursorMode === "flee" ? 0.52 : config.stepLeadFraction;
    const lead = {
      x: body.vx * leadSeconds,
      y: body.vy * leadSeconds
    };
    const leadLength = Math.hypot(lead.x, lead.y);
    const maxLead = leg.length * legSpreadMultiplier() * leadFraction;
    if (leadLength > maxLead && leadLength > 0) {
      const scale = maxLead / leadLength;
      lead.x *= scale;
      lead.y *= scale;
    }

    const target = { x: ideal.x + lead.x, y: ideal.y + lead.y };
    const dx = target.x - hip.x;
    const dy = target.y - hip.y;
    const reach = Math.hypot(dx, dy);
    const maxReach = (config.upperLeg + config.lowerLeg) * legSpreadMultiplier() * config.stepPlacementFraction;
    if (reach > maxReach && reach > 0) {
      const scale = maxReach / reach;
      target.x = hip.x + dx * scale;
      target.y = hip.y + dy * scale;
    }
    return target;
  }

  legs.forEach(leg => {
    const foot = idealFoot(leg);
    leg.foot = { ...foot };
  });

  const savedStateKey = "devroadmap-spider-state";
  const savedStateVersion = 1;
  const saveIntervalMs = 2000;
  let saveTimer = 0;

  function isFinitePoint(point) {
    return point && Number.isFinite(point.x) && Number.isFinite(point.y);
  }

  function restoreState() {
    try {
      const saved = JSON.parse(localStorage.getItem(savedStateKey) || "null");
      if (!saved || saved.version !== savedStateVersion ||
          !Number.isFinite(saved.width) || !Number.isFinite(saved.height) ||          saved.width <= 0 || saved.height <= 0 ||
          !saved.body || !Array.isArray(saved.legs) || saved.legs.length !== legs.length) {
        return false;
      }

      const savedBody = saved.body;
      if (saved.spiderHeat !== undefined && !Number.isFinite(saved.spiderHeat)) return false;
      spiderHeat = clamp(saved.spiderHeat ?? 0, 0, 100);
      if (![savedBody.x, savedBody.y, savedBody.vx, savedBody.vy, savedBody.angle].every(Number.isFinite) ||
          !isFinitePoint(savedBody.goal) ||
          !saved.legs.every(source => source && isFinitePoint(source.foot) &&
            isFinitePoint(source.from) && isFinitePoint(source.to) &&
            [source.step, source.duration, source.lift].every(Number.isFinite))) return false;

      const scaleX = width / saved.width;
      const scaleY = height / saved.height;
      const scalePoint = point => ({ x: point.x * scaleX, y: point.y * scaleY });

      body.x = savedBody.x * scaleX;
      body.y = savedBody.y * scaleY;
      body.vx = savedBody.vx * scaleX;
      body.vy = savedBody.vy * scaleY;
      body.angle = savedBody.angle;
      body.goal = scalePoint(savedBody.goal);
      body.nextGoalAt = performance.now() + clamp(Number(savedBody.goalRemaining) || 0, 0, 5000);

      for (let i = 0; i < legs.length; i++) {
        const source = saved.legs[i];
        const leg = legs[i];
        leg.foot = scalePoint(source.foot);
        leg.from = scalePoint(source.from);
        leg.to = scalePoint(source.to);
        leg.step = clamp(source.step, 0, 1);
        leg.duration = clamp(source.duration, 0.05, 1);
        leg.lift = clamp(source.lift, 0, 1);
        // DOM Range references cannot survive a page reload.
        leg.anchor = null;
        leg.lastAnchor = null;
      }

      nextPairIndex = Number.isInteger(saved.nextPairIndex)
        ? ((saved.nextPairIndex % diagonalPairs.length) + diagonalPairs.length) % diagonalPairs.length
        : 0;
      return true;
    } catch {
      return false;
    }
  }

  function saveState() {
    try {
      const saved = {
        version: savedStateVersion,
        width,
        height,
        body: {
          x: body.x,
          y: body.y,
          vx: body.vx,
          vy: body.vy,
          angle: body.angle,
          goal: body.goal,
          goalRemaining: clamp(body.nextGoalAt - performance.now(), 0, 5000)
        },
        legs: legs.map(leg => ({
          foot: leg.foot,
          from: leg.from || leg.foot,
          to: leg.to || leg.foot,
          step: leg.step,
          duration: leg.duration,
          lift: leg.lift
        })),
        nextPairIndex,
        spiderHeat
      };
      localStorage.setItem(savedStateKey, JSON.stringify(saved));
    } catch {
      // Storage may be disabled or full; the animation should keep working.
    }
  }

  function startStep(leg, target, urgent = false, sharedDuration = null) {
    leg.from = { ...leg.foot };
    if (leg.anchor) leg.lastAnchor = leg.anchor;
    leg.anchor = target && target.range ? target : null;
    leg.to = target ? { x: target.x, y: target.y } : { ...idealFoot(leg) };
    leg.duration = sharedDuration ?? (urgent ? random(0.07, 0.11) : random(0.1, 0.17));
    leg.step = 0;
  }

  function updateCursorBehavior(now) {
    if (trapped) return;
    if (!cursor.active) {
      if (cursorMode !== "wander") {
        cursorMode = "wander";
        fleeGoal = null;
        fleeCursorOrigin = null;
        webShot = null;
        followStartedAt = 0;
      }
      return;
    }

    const d = distance(body, cursor);
    // At tiers 3 and 4, do not curl up or stop when the cursor enters
    // the close-range interaction area; keep the aggressive behavior active.
    if (spiderHeat < 50 && d <= config.cursorCrouchRadius * cursorDistanceMultiplier()) {
      cursorMode = "crouch";
      fleeGoal = null;
      return;
    }

    // If the pointer stays still for more than three seconds, the spider
    // stops pursuing or fleeing and waits until the next pointer movement.
    if (now - cursor.lastMoveAt >= 10000) {
      cursorMode = "freeze";
      fleeGoal = null;
      followStartedAt = 0;
      if (webShot && webShot.phase === "turn") webShot = null;
      return;
    }

    const beingChased = now - cursor.lastMoveAt < 280 && d <= config.cursorFleeRadius * cursorDistanceMultiplier();
    const aggressiveChase = spiderHeat >= 50 && !beingChased && !webShot;
    if (aggressiveChase) {
      // Stay put and fire whenever the cursor is already within web range.
      // Only close the distance when the target is too far away to shoot.
      const webRange = 420 * cursorDistanceMultiplier();
      const approachRadius = 360 * cursorDistanceMultiplier();
      if (d > webRange) {
        cursorMode = "flee";
        const cursorMoved = !fleeCursorOrigin || distance(cursor, fleeCursorOrigin) > 24;
        if (!fleeGoal || cursorMoved || distance(body, fleeGoal) < 18) {
          const dx = body.x - cursor.x;
          const dy = body.y - cursor.y;
          const length = Math.hypot(dx, dy) || 1;
          fleeGoal = {
            x: clamp(cursor.x + dx / length * approachRadius, 40, Math.max(41, width - 40)),
            y: clamp(cursor.y + dy / length * approachRadius, 48, Math.max(49, height - 48))
          };
          fleeCursorOrigin = { x: cursor.x, y: cursor.y };
        }
        followStartedAt = 0;
      } else {
        if (spiderHeat >= 50) {
          // At high rage, keep advancing around the cursor instead of freezing
          // in place when it enters web range. Maintain a short striking distance.
          cursorMode = "flee";
          const cursorMoved = !fleeCursorOrigin || distance(cursor, fleeCursorOrigin) > 24;
          if (!fleeGoal || cursorMoved || distance(body, fleeGoal) < 24) {
            const dx = body.x - cursor.x;
            const dy = body.y - cursor.y;
            const length = Math.hypot(dx, dy) || 1;
            const strikingDistance = 210 * cursorDistanceMultiplier();
            fleeGoal = {
              x: clamp(cursor.x + dx / length * strikingDistance, 40, Math.max(41, width - 40)),
              y: clamp(cursor.y + dy / length * strikingDistance, 48, Math.max(49, height - 48))
            };
            fleeCursorOrigin = { x: cursor.x, y: cursor.y };
          }
        } else {
          cursorMode = "freeze";
          fleeGoal = null;
          fleeCursorOrigin = null;
        }
        if (!followStartedAt) followStartedAt = now;
        const heatTier = Math.min(3, Math.floor(spiderHeat / 25));
        const webShotCooldown = config.webShotCooldowns[heatTier];
        if (now - followStartedAt >= 1800 && now - lastWebShotAt >= webShotCooldown) {
          beginWebShot(now);
        }
      }
      return;
    }

    if (d <= config.cursorFleeRadius ||
        (cursorMode === "crouch" && d <= config.cursorReleaseRadius * cursorDistanceMultiplier())) {
      cursorMode = "flee";
    } else if (d > config.cursorReleaseRadius * cursorDistanceMultiplier() && !webShot) {
      // Once the spider has committed to aiming/firing, don't cancel the shot
      // just because the cursor is outside the ordinary flee radius.
      cursorMode = "wander";
      fleeGoal = null;
      fleeCursorOrigin = null;
      webShot = null;
      followStartedAt = 0;
      return;
    } else if (cursorMode === "wander") {
      cursorMode = "freeze";
      cursorFreezeUntil = now + random(config.cursorFreezeMin, config.cursorFreezeMax);
    }

    if (cursorMode === "freeze" && now >= cursorFreezeUntil) {
      cursorMode = "flee";
    }

    if (cursorMode === "flee") {
      const cursorMoved = !fleeCursorOrigin || distance(cursor, fleeCursorOrigin) > 34;
      if (!fleeGoal || cursorMoved || distance(body, fleeGoal) < 42) {
        let dx = body.x - cursor.x;
        let dy = body.y - cursor.y;
        let length = Math.hypot(dx, dy);
        if (length < 1) {
          const angle = random(0, Math.PI * 2);
          dx = Math.cos(angle);
          dy = Math.sin(angle);
          length = 1;
        }
        dx /= length;
        dy /= length;
        const escapeDistance = Math.max(220, Math.min(width, height) * 0.32);
        fleeGoal = {
          x: clamp(body.x + dx * escapeDistance, 40, Math.max(41, width - 40)),
          y: clamp(body.y + dy * escapeDistance, 48, Math.max(49, height - 48))
        };
        fleeCursorOrigin = { x: cursor.x, y: cursor.y };
      }

      // After being followed, turn the abdomen toward the cursor before firing.
      if (d < 420) {
        if (!followStartedAt) followStartedAt = now;
        const heatTier = Math.min(3, Math.floor(spiderHeat / 25));
        const webShotCooldown = config.webShotCooldowns[heatTier];
        if (now - followStartedAt >= 1800 && now - lastWebShotAt >= webShotCooldown) beginWebShot(now);
      } else if (!webShot) {
        followStartedAt = 0;
      }
    } else {
      followStartedAt = 0;
      if (cursorMode !== "flee") webShotUsedForFlee = false;
    }
  }

  function beginWebShot(now) {
    if (trapped || !cursor.active || webShot) return;
    lastWebShotAt = now;
    followStartedAt = 0;
    webShot = { phase: "turn", startedAt: now, projectile: null, fadeStartedAt: 0 };
  }

  function activateWebTrap(now, impactPoint) {
    if (trapped) return;
    // A caught pointer must not keep the spider attached to its hidden position.
    // End an active drag, but leave the cursor trap itself intact.
    if (dragging) stopDragging();
    // Detach every foot from DOM text anchors when the pointer is caught.
    // In-flight steps are redirected smoothly to the spider's own stance.
    for (const leg of legs) {
      leg.anchor = null;
      leg.lastAnchor = null;
      if (leg.step < 1) {
        leg.from = { ...leg.foot };
        leg.to = idealFoot(leg);
        leg.step = 0;
        leg.duration = 0.14;
      }
    }
    trapped = true;
    trapPoint = { ...impactPoint };
    const tauntTier = Math.min(3, Math.floor(spiderHeat / 25));
    const timeOfDay = window.CharacterTauntEngine.getMoscowTimePeriod();
    spiderTaunt = {
      text: window.SpiderTaunts.chooseWithContext("taunt", tauntTier, { timeOfDay }),
      startedAt: now,
      duration: 2600
    };
    spiderHeat = Math.max(0, spiderHeat - 10);
    trapClicksRemaining = 6;
    trapExpiresAt = now + 10000;
    lastWebShotAt = now;
    webShot = null;

    // Hide the real pointer only after the projectile catches it.
    trapCursorStyle = document.createElement("style");
    trapCursorStyle.dataset.spiderTrapCursor = "true";
    document.body.classList.add("spider-trap-active");
    // Freeze page interaction while the pointer is trapped. The trap's
    // pointerdown handler still counts the user's release clicks.
    window.getSelection?.()?.removeAllRanges();
    trapCursorStyle.textContent = `
      *, *::before, *::after {
        cursor: none !important;
        user-select: none !important;
        -webkit-user-select: none !important;
        -webkit-user-drag: none !important;
      }
      html, body { overscroll-behavior: none !important; }
    `;
    document.head.appendChild(trapCursorStyle);
  }

  function updateWebShot(now, dt) {
    if (!webShot) return;
    if (webShot.phase === "turn") {
      const rearAngle = Math.atan2(cursor.y - body.y, cursor.x - body.x);
      const error = Math.atan2(Math.sin(rearAngle - (body.angle + Math.PI)), Math.cos(rearAngle - (body.angle + Math.PI)));
      if (Math.abs(error) < 0.2) {
        if (!webShot.alignedAt) {
          webShot.alignedAt = now;
          return;
        }
        // A short, visible pause after aiming gives the player time to react.
        if (now - webShot.alignedAt < 420) return;
        const origin = { x: body.x - Math.cos(body.angle) * 13, y: body.y - Math.sin(body.angle) * 13 };
        const dx = cursor.x - origin.x, dy = cursor.y - origin.y;
        const length = Math.hypot(dx, dy) || 1;
        // Continue the web past the cursor so the projectile does not stop at its position.
        const target = {
          x: cursor.x + dx / length * config.webOvershootDistance,
          y: cursor.y + dy / length * config.webOvershootDistance
        };
        webShot.phase = "flight";
        const flightDistance = length + config.webOvershootDistance;
        const projectileSpeed = 420 * spiderSpeedMultiplier();
        webShot.projectile = {
          x: origin.x, y: origin.y, previousX: origin.x, previousY: origin.y,
          vx: dx / length * projectileSpeed, vy: dy / length * projectileSpeed, target,
          startedAt: now, expiresAt: now + flightDistance / projectileSpeed * 1000 + 350
        };
      }
      return;
    }
    if (webShot.phase === "flight") {
      const shot = webShot.projectile;
      shot.previousX = shot.x; shot.previousY = shot.y;
      shot.x += shot.vx * dt; shot.y += shot.vy * dt;
      const sx = shot.x - shot.previousX, sy = shot.y - shot.previousY;
      const len2 = sx * sx + sy * sy;
      const t = len2 > 0 ? clamp(((cursor.x-shot.previousX)*sx + (cursor.y-shot.previousY)*sy)/len2, 0, 1) : 0;
      const nearest = { x: shot.previousX + sx*t, y: shot.previousY + sy*t };
      if (cursor.active && distance(nearest, cursor) < 88) {
        activateWebTrap(now, { x: cursor.x, y: cursor.y });
        return;
      }
      if (now >= shot.expiresAt || distance(shot, shot.target) < 12 ||
          shot.x < -30 || shot.x > width+30 || shot.y < -30 || shot.y > height+30) {
        const missTier = Math.min(3, Math.floor(spiderHeat / 25));
        spiderTaunt = {
          text: window.SpiderTaunts.choose("miss", missTier),
          startedAt: now,
          duration: 2400
        };
        spiderHeat = Math.min(100, spiderHeat + 5);
        webShot.phase = "fade";
        webShot.fadeStartedAt = now;
      }
      return;
    }
    if (webShot.phase === "fade" && now - webShot.fadeStartedAt > 280) webShot = null;
  }

  function drawWebShot(now) {
    if (!webShot) return;
    ctx.save();
    ctx.lineCap = "round";
    if (webShot.phase === "turn") {
      const p = clamp((now-webShot.startedAt)/700, 0, 1);
      const rx = body.x - Math.cos(body.angle)*13, ry = body.y - Math.sin(body.angle)*13;
      ctx.strokeStyle = "rgba(190, 207, 255, " + (0.25+p*0.5) + ")";
      const webScale = spiderWebScale();
      ctx.lineWidth = 2.8 * webScale; ctx.setLineDash([5 * webScale, 6 * webScale]);
      const aimDx = cursor.x - rx, aimDy = cursor.y - ry;
      const aimLength = Math.hypot(aimDx, aimDy) || 1;
      const aimEnd = {
        x: cursor.x + aimDx / aimLength * config.webOvershootDistance,
        y: cursor.y + aimDy / aimLength * config.webOvershootDistance
      };
      ctx.beginPath(); ctx.moveTo(rx,ry); ctx.lineTo(aimEnd.x,aimEnd.y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = "rgba(190,207,255,.7)";
      ctx.beginPath(); ctx.arc(aimEnd.x, aimEnd.y, 7 * webScale, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = "rgba(190,207,255,.9)";
      ctx.beginPath(); ctx.arc(rx,ry,(5+p*3)*webScale,0,Math.PI*2); ctx.fill();
    } else if (webShot.projectile) {
      const shot = webShot.projectile;
      const alpha = webShot.phase === "fade" ? 1-clamp((now-webShot.fadeStartedAt)/280,0,1) : 1;
      const angle = Math.atan2(shot.y-shot.previousY, shot.x-shot.previousX);
      ctx.globalAlpha = alpha;
      const projectileScale = 1.5 * spiderWebProjectileScale();
      ctx.translate(shot.x, shot.y); ctx.rotate(angle); ctx.scale(projectileScale, projectileScale);
      ctx.strokeStyle = "rgba(205,218,255,.98)"; ctx.lineWidth = 4.2;
      ctx.beginPath();
      ctx.moveTo(-27, 0);
      ctx.lineTo(0, 0); ctx.stroke();
      ctx.strokeStyle = "rgba(224,233,255,.98)"; ctx.lineWidth = 1.9;
      ctx.beginPath();
      ctx.moveTo(-11,-9);ctx.lineTo(11,9);ctx.moveTo(-11,9);ctx.lineTo(11,-9);
      ctx.moveTo(-14,0);ctx.lineTo(14,0);ctx.moveTo(0,-13);ctx.lineTo(0,13);
      ctx.stroke();ctx.beginPath();ctx.arc(0,0,13,0,Math.PI*2);ctx.stroke();
    }
    ctx.restore();
  }

  function blockTrapInteraction(event) {
    if (!trapped && performance.now() >= trapInteractionUntil) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  function blockTrapPointerMove(event) {
    if (!trapped && performance.now() >= trapInteractionUntil) return;
    // Keep pointermove flowing to trackCursor: the return animation needs the
    // real pointer position as its destination before normal interaction resumes.
    event.preventDefault();
  }

  function releaseWebTrap(releasedAt = performance.now()) {
    if (!trapped) return;
    trapped = false;
    trapExpiresAt = 0;
    trapInteractionUntil = releasedAt + 1000;
    returningCursor = {
      from: { ...(trapPoint || cursor) },
      to: { x: cursor.x, y: cursor.y },
      startedAt: releasedAt,
      duration: 560
    };
    trapPoint = null;
    cursor.active = false;
    cursorMode = "wander";
    fleeGoal = null;
    fleeCursorOrigin = null;
    chooseGoal(releasedAt);
    body.vx *= 0.35;
    body.vy *= 0.35;
    if (trapCursorStyle) {
      trapCursorStyle.remove();
      trapCursorStyle = null;
    }
    document.body.classList.remove("spider-trap-active");
  }

  function handleTrapClick(event) {
    if (!trapped) return;
    blockTrapInteraction(event);
    if (event.button !== 0) return;

    trapClicksRemaining = Math.max(0, trapClicksRemaining - 1);
    if (trapClicksRemaining === 0) releaseWebTrap();
  }

  function drawWebTrap() {
    if (!trapped || !trapPoint) return;
    const now = performance.now();
    const pulse = 0.5 + Math.sin(now / 115) * 0.12;
    const webScale = spiderWebScale();
    const radius = 34 * webScale;

    // Keep the caught cursor inside a compact web instead of stretching
    // a strand across the entire distance between the spider and the pointer.
    ctx.save();
    ctx.translate(trapPoint.x, trapPoint.y);
    ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(191, 207, 255, .82)";
    ctx.lineWidth = 2.1 * webScale;
    ctx.beginPath();
    ctx.arc(8, 12, radius, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = "rgba(210, 220, 255, .48)";
    ctx.lineWidth = 1.25 * webScale;
    for (let i = 0; i < 8; i++) {
      const angle = i * Math.PI / 4;
      ctx.beginPath();
      ctx.moveTo(8 + Math.cos(angle) * 7 * webScale, 12 + Math.sin(angle) * 7 * webScale);
      ctx.lineTo(8 + Math.cos(angle) * radius, 12 + Math.sin(angle) * radius);
      ctx.stroke();
    }
    for (const ring of [0.38, 0.68]) {
      ctx.beginPath();
      ctx.ellipse(8, 12, radius * ring, radius * ring * 0.82, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Keep the caught pointer at its original size.
    ctx.fillStyle = "rgba(35, 45, 77, .96)";
    ctx.strokeStyle = "#f4f6ff";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 23);
    ctx.lineTo(6, 17);
    ctx.lineTo(11, 27);
    ctx.lineTo(16, 24);
    ctx.lineTo(11, 14);
    ctx.lineTo(20, 13);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 16px system-ui, sans-serif";
    ctx.textAlign = "left";
    const hint = "Кликай!";
    const hintWidth = ctx.measureText(hint).width;
    const hintX = trapPoint.x + 32 + hintWidth + 24 > width
      ? -hintWidth - 42
      : 29;
    const hintY = trapPoint.y < 46 ? 42 : -19;
    ctx.fillStyle = "rgba(24, 31, 54, .96)";
    ctx.strokeStyle = "rgba(230, 236, 255, .9)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(hintX - 10, hintY - 19, hintWidth + 20, 34, 9);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.fillText(hint, hintX, hintY + 4);
    ctx.restore();
  }

  function drawReturningCursor(now) {
    if (!returningCursor) return;
    const progress = Math.min(1, (now - returningCursor.startedAt) / returningCursor.duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    const x = returningCursor.from.x + (returningCursor.to.x - returningCursor.from.x) * eased;
    const y = returningCursor.from.y + (returningCursor.to.y - returningCursor.from.y) * eased;

    ctx.save();
    ctx.translate(x, y);
    // Fade the fake cursor out continuously as it travels toward the real pointer.
    ctx.globalAlpha = 1 - smooth(progress);
    ctx.fillStyle = "rgba(35, 45, 77, .96)";
    ctx.strokeStyle = "#f4f6ff";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 23);
    ctx.lineTo(6, 17);
    ctx.lineTo(11, 27);
    ctx.lineTo(16, 24);
    ctx.lineTo(11, 14);
    ctx.lineTo(20, 13);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    if (progress >= 1) {
      returningCursor = null;
      document.body.classList.remove("spider-trap-active");
      if (trapCursorStyle) trapCursorStyle.remove();
      trapCursorStyle = null;
    }
  }

  function updateBody(dt, now) {
    if (dragging) {
      body.x = cursor.x + dragOffset.x;
      body.y = cursor.y + dragOffset.y;
      body.vx = 0;
      body.vy = 0;
      return;
    }

    if (webShot && webShot.phase === "turn") {
      // Brake first, then hold position while aiming the abdomen at the cursor.
      const damping = 1 - Math.exp(-dt * 10);
      body.vx = mix(body.vx, 0, damping);
      body.vy = mix(body.vy, 0, damping);
      body.x += body.vx * dt;
      body.y += body.vy * dt;
    } else if (cursorMode === "crouch" || cursorMode === "freeze") {
      const damping = 1 - Math.exp(-dt * (cursorMode === "crouch" ? 11 : 7));
      body.vx = mix(body.vx, 0, damping);
      body.vy = mix(body.vy, 0, damping);
      body.x += body.vx * dt;
      body.y += body.vy * dt;
    } else {
      if (cursorMode === "wander" && (now > body.nextGoalAt || distance(body, body.goal) < 20)) {
        chooseGoal(now);
      }
      const target = cursorMode === "flee" && fleeGoal ? fleeGoal : body.goal;
      const dx = target.x - body.x;
      const dy = target.y - body.y;
      const d = Math.hypot(dx, dy) || 1;
      const fleeBoost = cursorMode === "flee" ? 1.65 : 1;
      const speed = config.bodySpeed * spiderSpeedMultiplier() * fleeBoost * clamp(d / 90, 0.35, 1);
      const blend = 1 - Math.exp(-dt * (cursorMode === "flee" ? 4.8 : 2.8) * spiderSpeedMultiplier());
      body.vx = mix(body.vx, dx / d * speed, blend);
      body.vy = mix(body.vy, dy / d * speed, blend);
      body.x += body.vx * dt;
      body.y += body.vy * dt;
    }

    const margin = 36;
    if (body.x < margin || body.x > width - margin) body.goal.x = clamp(body.goal.x, margin, width - margin);
    if (body.y < margin || body.y > height - margin) body.goal.y = clamp(body.goal.y, margin, height - margin);

    if (Math.hypot(body.vx, body.vy) > 4 || (webShot && webShot.phase === "turn")) {
      let targetAngle = Math.atan2(body.vy, body.vx);
      let turnSpeed = config.maxTurnSpeed * spiderSpeedMultiplier();
      if (webShot && webShot.phase === "turn" && cursor.active) {
        targetAngle = Math.atan2(cursor.y-body.y,cursor.x-body.x)-Math.PI;
        turnSpeed = 4.2;
      }
      let delta = Math.atan2(Math.sin(targetAngle-body.angle),Math.cos(targetAngle-body.angle));
      const turnAmount = clamp(delta*(1-Math.exp(-dt*(webShot && webShot.phase==="turn" ? 7 : 3) * spiderSpeedMultiplier())),-turnSpeed*dt,turnSpeed*dt);
      body.angle += turnAmount;
    }
  }

  function updateLegs(dt) {
    const crouching = cursorMode === "crouch" || dragging;
    const aiming = webShot && webShot.phase === "turn";
    const fleeing = cursorMode === "flee" && !aiming;

    if (fleeing) {
      // During escape, feet must not remain attached to DOM word ranges.
      // If a word-anchored step is already in flight, smoothly redirect it
      // toward the leg's current body-relative placement instead of snapping.
      for (const leg of legs) {
        if (leg.anchor && leg.step < 1) {
          leg.from = { ...leg.foot };
          leg.to = idealFoot(leg);
          leg.step = 0;
          leg.duration = 0.12;
        }
        leg.anchor = null;
        leg.lastAnchor = null;
      }
    }

    if (crouching && !crouchPoseActive) {
      // Drop word anchors before folding the legs; they must not pull feet
      // back toward text positions after the cursor-triggered crouch.
      for (const leg of legs) {
        leg.anchor = null;
        leg.lastAnchor = null;
        leg.from = null;
        leg.to = null;
        leg.step = 1;
        leg.crouchFrom = { ...leg.foot };
      }
      crouchPoseActive = true;
    } else if (!crouching && crouchPoseActive) {
      // Resume from the tucked pose without restoring any stale word anchors.
      for (const leg of legs) {
        leg.anchor = null;
        leg.lastAnchor = null;
        leg.from = null;
        leg.to = null;
        leg.step = 1;
        leg.crouchFrom = null;
      }
      crouchPoseActive = false;
    }

    crouchBlend = mix(crouchBlend, crouching ? 1 : 0, 1 - Math.exp(-dt * 9));

    if (crouching) {
      for (const leg of legs) {
        const forwardX = Math.cos(body.angle);
        const forwardY = Math.sin(body.angle);
        const sideX = -forwardY * leg.side;
        const sideY = forwardX * leg.side;
        const spread = legSpreadMultiplier();
        const longitudinal = [4, 0, -4][leg.index] * spread;
        const tucked = {
          x: body.x + forwardX * longitudinal + sideX * (config.bodyRadius + 8) * spread,
          y: body.y + forwardY * longitudinal + sideY * (config.bodyRadius + 8) * spread
        };
        const from = leg.crouchFrom || leg.foot;
        leg.foot.x = mix(from.x, tucked.x, crouchBlend);
        leg.foot.y = mix(from.y, tucked.y, crouchBlend);
        leg.step = 1;
        leg.lift = 0;
      }
      return;
    }

    // Finish the current pair together and keep all planted feet anchored.
    for (const leg of legs) {
      if (leg.step < 1) {
        leg.step = Math.min(1, leg.step + dt / leg.duration);
        const t = smooth(leg.step);
        leg.foot.x = mix(leg.from.x, leg.to.x, t);
        leg.foot.y = mix(leg.from.y, leg.to.y, t) - Math.sin(leg.step * Math.PI) * 10;
        leg.lift = Math.sin(leg.step * Math.PI);
        if (leg.step === 1) leg.lift = 0;
        continue;
      }

      if (leg.anchor) {
        const updated = refreshAnchor(leg.anchor);
        if (updated && distance(updated, leg.foot) < 42) {
          leg.anchor = updated;
          leg.foot.x = updated.x;
          leg.foot.y = updated.y;
        } else {
          leg.anchor = null;
        }
      }
    }

    // Never start another pair while the current pair is in flight.
    if (diagonalPairs.some(pair => pair.some(leg => leg.step < 1))) return;
    if (cursorMode === "freeze") return;

    const segmentScale = legSpreadMultiplier();
    const segmentLength = (config.upperLeg + config.lowerLeg) * segmentScale;
    const maxReach = segmentLength * config.stepPlacementFraction;
    const metrics = diagonalPairs.map(pair => pair.map(leg => {
      const drift = distance(leg.foot, idealFoot(leg));
      const stretch = distance(leg.foot, hipFor(leg));
      return {
        leg,
        drift,
        overextended: stretch > segmentLength * 0.92,
        urgent: drift > leg.length * 0.5
      };
    }));

    let pairIndex;
    let urgent = false;
    if (fleeing) {
      // Prioritize whichever pair is physically most stretched. This avoids      // repeatedly servicing the front/rear pairs while the middle pair drags.
      let worstStretch = 0;
      metrics.forEach((pair, index) => {
        const stretchRatio = Math.max(...pair.map(item =>
          distance(item.leg.foot, hipFor(item.leg)) / segmentLength
        ));
        if (stretchRatio > worstStretch) {
          worstStretch = stretchRatio;
          pairIndex = index;
        }
      });
      urgent = pairIndex !== undefined && worstStretch > 0.38;
      if (!urgent) pairIndex = undefined;
    } else {
      pairIndex = metrics.findIndex(pair => pair.some(item => item.overextended || item.urgent));
      urgent = pairIndex !== -1;
    }

    if (!urgent) {
      for (let offset = 0; offset < diagonalPairs.length; offset++) {
        const candidateIndex = (nextPairIndex + offset) % diagonalPairs.length;
        const pairNeedsStep = metrics[candidateIndex].some(
          item => item.drift > item.leg.length * 0.3
        );
        if (pairNeedsStep) {
          pairIndex = candidateIndex;
          break;
        }
      }
      if (pairIndex === -1) return;
    }

    // A fleeing leg pair can occasionally fall below the urgency threshold;
    // never index an absent pair when no leg actually needs repositioning.
    if (!Number.isInteger(pairIndex) || !diagonalPairs[pairIndex]) return;
    const pair = diagonalPairs[pairIndex];
    const duration = fleeing
      ? random(0.065, 0.09)
      : urgent ? random(0.09, 0.13) : random(0.12, 0.18);
    const targets = [];
    for (const leg of pair) {
      const hip = hipFor(leg);
      const desired = stepTarget(leg);
      const exclude = leg.anchor || leg.lastAnchor;
      const candidate = (fleeing || trapped) ? null : nearestWord(desired, leg.length * 0.55, exclude);
      const candidateReachable = candidate && distance(candidate, hip) <= maxReach;
      targets.push(candidateReachable && distance(candidate, leg.foot) > 14 ? candidate : desired);
    }

    pair.forEach((leg, index) => startStep(leg, targets[index], urgent, duration));
    nextPairIndex = (pairIndex + 1) % diagonalPairs.length;
  }

  function kneePoint(hip, foot, side) {
    const dx = foot.x - hip.x;
    const dy = foot.y - hip.y;
    const d = Math.max(1, Math.hypot(dx, dy));
    const spread = legSpreadMultiplier();
    const upperLeg = config.upperLeg * spread;
    const lowerLeg = config.lowerLeg * spread;
    const maxReach = upperLeg + lowerLeg - 1;
    const reach = Math.min(d, maxReach);
    const base = Math.atan2(dy, dx);
    const cosine = clamp(
      (upperLeg ** 2 + reach ** 2 - lowerLeg ** 2) / (2 * upperLeg * reach),
      -1, 1
    );
    const bend = Math.acos(cosine);
    const lateralX = -Math.sin(body.angle) * side;
    const lateralY = Math.cos(body.angle) * side;
    const candidates = [base + bend, base - bend].map(angle => ({
      x: hip.x + Math.cos(angle) * upperLeg,
      y: hip.y + Math.sin(angle) * upperLeg
    }));
    const midpoint = { x: (hip.x + foot.x) * 0.5, y: (hip.y + foot.y) * 0.5 };
    // Choose the knee on this leg's outer side, independent of whether
    // the leg points forward or backward.
    const knee = candidates.reduce((best, candidate) => {
      const score = (candidate.x - midpoint.x) * lateralX +
        (candidate.y - midpoint.y) * lateralY;
      return !best || score > best.score ? { point: candidate, score } : best;
    }, null).point;

    // Give the joints a raised, toward-the-viewer silhouette instead of
    // letting the knees fan sideways in the flat canvas projection.
    const raisedAmount = 10;
    knee.y -= raisedAmount;
    return knee;
  }

  function drawLeg(leg) {
    const hip = hipFor(leg);
    const foot = { ...leg.foot };
    if (leg.lift) foot.y -= leg.lift * 5;
    const knee = kneePoint(hip, foot, leg.side);

    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(49, 63, 103, .78)";
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(hip.x, hip.y);
    ctx.lineTo(knee.x, knee.y);
    ctx.lineTo(foot.x, foot.y);
    ctx.stroke();

    ctx.strokeStyle = "rgba(112, 135, 205, .9)";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(hip.x, hip.y);
    ctx.lineTo(knee.x, knee.y);
    ctx.lineTo(foot.x, foot.y);
    ctx.stroke();

    ctx.fillStyle = "#e46b83";
    ctx.beginPath();
    ctx.arc(knee.x, knee.y, 2.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#5669c9";
    ctx.beginPath();
    ctx.arc(foot.x, foot.y, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawSpiderTaunt(now) {
    if (!spiderTaunt) return;
    const elapsed = now - spiderTaunt.startedAt;
    if (elapsed >= spiderTaunt.duration) {
      spiderTaunt = null;
      return;
    }

    const fade = Math.min(1, (spiderTaunt.duration - elapsed) / 420);
    const text = spiderTaunt.text;
    ctx.save();
    ctx.globalAlpha = fade;
    ctx.font = "700 15px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const textWidth = ctx.measureText(text).width;
    const bubbleWidth = textWidth + 24;
    const bubbleHeight = 32;
    const x = clamp(body.x, bubbleWidth / 2 + 8, width - bubbleWidth / 2 - 8);
    const y = Math.max(22, body.y - 43);

    ctx.fillStyle = "rgba(24, 31, 54, .96)";
    ctx.strokeStyle = "rgba(230, 236, 255, .92)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(x - bubbleWidth / 2, y - bubbleHeight / 2, bubbleWidth, bubbleHeight, 10);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 5, y + bubbleHeight / 2 - 1);
    ctx.lineTo(x, y + bubbleHeight / 2 + 7);
    ctx.lineTo(x + 5, y + bubbleHeight / 2 - 1);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }

  function drawSpider() {
    ctx.clearRect(0, 0, width, height);
    const now = performance.now();
    drawWebShot(now);
    drawWebTrap();
    drawReturningCursor(now);

    // Increase the spider's silhouette progressively with each irritation tier.
    const sizeScale = spiderSizeScale();
    // Leg reach and joint lengths are already scaled in the geometry
    // calculations. Scaling the canvas here would enlarge them a second time.
    legs.forEach(drawLeg);

    ctx.save();
    ctx.translate(body.x, body.y + crouchBlend * 3 - (dragging ? 7 : 0));
    ctx.rotate(body.angle + Math.PI / 2);
    ctx.scale(sizeScale, sizeScale);
    ctx.scale(1 - crouchBlend * 0.08, 1 - crouchBlend * 0.2);

    ctx.fillStyle = "rgba(35, 45, 77, .96)";
    ctx.strokeStyle = "#8b9bd4";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.ellipse(0, 1, 7.5, 10.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#5368cf";
    ctx.strokeStyle = "#aab6ed";
    ctx.beginPath();
    ctx.ellipse(0, 14, 6.5, 9.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#f08a9a";
    ctx.beginPath();
    ctx.arc(-2.6, -2, 1.2, 0, Math.PI * 2);
    ctx.arc(2.6, -2, 1.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "#8b9bd4";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-3, -8);
    ctx.quadraticCurveTo(-8, -14, -10, -13);
    ctx.moveTo(3, -8);
    ctx.quadraticCurveTo(8, -14, 10, -13);
    ctx.stroke();
    ctx.restore();
    drawSpiderHeat();
    drawSpiderTaunt(now);
  }

  function drawSpiderHeat() {
    const barWidth = 54;
    const barHeight = 5;
    const x = clamp(body.x - barWidth / 2, 6, width - barWidth - 6);
    const y = Math.max(10, body.y - 34);
    const tier = Math.min(3, Math.floor(spiderHeat / 25));
    const colors = ["#8bcf9b", "#e5cf72", "#ed985c", "#ef5d67"];
    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = "rgba(20, 24, 38, .78)";
    ctx.beginPath();
    ctx.roundRect(x, y, barWidth, barHeight, 3);
    ctx.fill();
    ctx.fillStyle = colors[tier];
    ctx.beginPath();
    ctx.roundRect(x, y, barWidth * spiderHeat / 100, barHeight, 3);
    ctx.fill();
    ctx.restore();
  }

  function updateSpiderHeat(dt, now) {
    if (dragging) {
      dragHeatElapsed += dt;
      while (dragHeatElapsed >= 10) {
        spiderHeat += 5;
        dragHeatElapsed -= 10;
      }
    } else {
      dragHeatElapsed = 0;
    }

    const cursorOverCrouchedSpider = cursor.active && !dragging &&
      cursorMode === "crouch" && distance(body, cursor) <= config.cursorCrouchRadius * cursorDistanceMultiplier();
    if (cursorOverCrouchedSpider) {
      // Hovering directly over the curled-up spider irritates it gradually,
      // without the immediate +1 used for an active chase.
      crouchHeatElapsed += dt;
      while (crouchHeatElapsed >= 10) {
        spiderHeat += 5;
        crouchHeatElapsed -= 10;
      }
    } else {
      crouchHeatElapsed = 0;
    }

    const beingChased = !cursorOverCrouchedSpider && cursor.active &&
      now - cursor.lastMoveAt < 280 &&
      distance(body, cursor) <= config.cursorFleeRadius * cursorDistanceMultiplier();
    if (beingChased && !dragging) {
      if (!cursorWasChasing) spiderHeat += 1;
      chaseHeatElapsed += dt;
      while (chaseHeatElapsed >= 10) {
        spiderHeat += 5;
        chaseHeatElapsed -= 10;
      }
    } else {
      chaseHeatElapsed = 0;
    }
    cursorWasChasing = beingChased && !dragging;

    if (!dragging && !beingChased && !cursorOverCrouchedSpider) {
      spiderCoolElapsed += dt;
      while (spiderCoolElapsed >= 30) {
        spiderHeat = Math.max(0, spiderHeat - 1);
        spiderCoolElapsed -= 30;
      }
    } else {
      spiderCoolElapsed = 0;
    }
    spiderHeat = clamp(spiderHeat, 0, 100);
  }

  function frame(now) {
    if (paused) return;
    const dt = Math.min(0.04, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;

    if (now - lastScan > config.scanInterval) {
      scanWords();
      lastScan = now;
    }
    if (trapped && now >= trapExpiresAt) releaseWebTrap(now);
    updateCursorBehavior(now);
    updateSpiderHeat(dt, now);
    updateBody(dt, now);
    updateWebShot(now, dt);
    updateLegs(dt);
    drawSpider();
    frameId = requestAnimationFrame(frame);
  }

  function syncAnimationState() {
    const modalOpen = window.AppModalManager ? window.AppModalManager.isOpen() : Boolean(document.querySelector("dialog[open]"));
    if (document.hidden || modalOpen) {
      saveState();
      if (saveTimer) {
        window.clearInterval(saveTimer);
        saveTimer = 0;
      }
    } else if (!saveTimer) {
      saveTimer = window.setInterval(saveState, saveIntervalMs);
    }
    const programmerExpanded = document.fullscreenElement === document.querySelector(".programmer-workspace-shell");
    const shouldPause = document.hidden || motionPreference.matches || editorActive || modalOpen || programmerExpanded;
    if (motionPreference.matches) ctx.clearRect(0, 0, width, height);
    if (shouldPause === paused) return;

    paused = shouldPause;
    lastFrame = performance.now();
    if (paused && frameId) {
      cancelAnimationFrame(frameId);
      frameId = 0;
    } else if (!paused && uiReady && !frameId) {
      scanWords();
      if (!restoredState) chooseGoal(lastFrame);
      lastScan = lastFrame;
      frameId = requestAnimationFrame(frame);
    }

  }

  function trackCursor(event) {
    cursor.x = event.clientX;
    cursor.y = event.clientY;
    cursor.active = true;
    cursor.lastMoveAt = performance.now();
  }

  function startDragging(event) {
    if (event.button !== 0 || dragging || trapped || distance(body, { x: event.clientX, y: event.clientY }) > 19) return;
    dragging = true;
    spiderHeat = Math.min(100, spiderHeat + 10);
    dragHeatElapsed = 0;
    cursor.x = event.clientX;
    cursor.y = event.clientY;
    cursor.active = true;
    dragOffset.x = body.x - cursor.x;
    dragOffset.y = body.y - cursor.y;
    cursorMode = "drag";
    fleeGoal = null;
    fleeCursorOrigin = null;
    event.preventDefault();
  }

  function stopDragging() {
    if (!dragging) return;
    dragging = false;
    cursorMode = "wander";
    cursor.active = false;
    body.vx = 0;
    body.vy = 0;
    // Keep the existing wander goal; normal movement resumes from the dropped position.
  }

  function clearCursor() {
    stopDragging();
    cursor.active = false;
  }

  function cleanup() {
    saveState();
    window.clearInterval(saveTimer);
    cancelAnimationFrame(frameId);
    window.removeEventListener("resize", resize);
    window.removeEventListener("pointermove", trackCursor);
    window.removeEventListener("pointermove", blockTrapPointerMove, true);
    window.removeEventListener("pointerdown", startDragging);
    window.removeEventListener("pointerdown", handleTrapClick, true);
    window.removeEventListener("pointerdown", blockTrapInteraction, true);
    window.removeEventListener("pointerup", blockTrapInteraction, true);
    window.removeEventListener("click", blockTrapInteraction, true);
    window.removeEventListener("mousedown", blockTrapInteraction, true);
    window.removeEventListener("mouseup", blockTrapInteraction, true);
    window.removeEventListener("auxclick", blockTrapInteraction, true);
    window.removeEventListener("contextmenu", blockTrapInteraction, true);
    window.removeEventListener("dblclick", blockTrapInteraction, true);
    window.removeEventListener("selectstart", blockTrapInteraction, true);
    window.removeEventListener("dragstart", blockTrapInteraction, true);
    window.removeEventListener("keydown", blockTrapInteraction, true);
    window.removeEventListener("keyup", blockTrapInteraction, true);
    window.removeEventListener("keypress", blockTrapInteraction, true);
    window.removeEventListener("wheel", blockTrapInteraction, true);
    window.removeEventListener("touchstart", blockTrapInteraction, true);
    window.removeEventListener("touchmove", blockTrapInteraction, true);
    window.removeEventListener("touchend", blockTrapInteraction, true);
    if (trapCursorStyle) trapCursorStyle.remove();
    returningCursor = null;
    document.body.classList.remove("spider-trap-active");
    window.removeEventListener("pointerup", stopDragging);
    window.removeEventListener("pointercancel", stopDragging);
    window.removeEventListener("pointerleave", clearCursor);
    window.removeEventListener("blur", clearCursor);
    document.removeEventListener("visibilitychange", syncAnimationState);
    document.removeEventListener("focusin", handleEditorFocus);
    unsubscribeModalState();
    const editorDialog = document.getElementById("flashcard-editor");
    if (editorDialog) editorDialog.removeEventListener("close", handleEditorClose);
    window.removeEventListener("pagehide", saveState);
    motionPreference.removeEventListener("change", syncAnimationState);
    canvas.remove();
    delete window.__devRoadmapSpider;
  }

  function handleEditorFocus(event) {
    const editorDialog = document.getElementById("flashcard-editor");
    if (!editorDialog || !editorDialog.open || !editorDialog.contains(event.target) || editorActive) return;
    editorActive = true;
    syncAnimationState();
  }

  function handleEditorClose() {
    if (!editorActive) return;
    editorActive = false;
    syncAnimationState();
  }

  function activateSpider() {
    if (uiReady) return;
    uiReady = true;
    scanWords();
    if (!restoredState) chooseGoal(lastFrame);
    lastScan = performance.now();
    lastFrame = lastScan;
    if (!paused && !frameId) frameId = requestAnimationFrame(frame);
  }
  resize();
  restoredState = restoreState();
  if (!restoredState) chooseGoal(performance.now());
  // Draw one stationary frame immediately. DOM scanning and animation wait
  // until the app has finished its initial data and scroll restoration.
  drawSpider();
  window.addEventListener("resize", resize, { passive: true });
  window.addEventListener("pointermove", trackCursor, { passive: true });
  window.addEventListener("pointermove", blockTrapPointerMove, true);
  window.addEventListener("pointerdown", handleTrapClick, true);
  window.addEventListener("pointerdown", blockTrapInteraction, true);
  window.addEventListener("pointerup", blockTrapInteraction, true);
  window.addEventListener("click", blockTrapInteraction, true);
  window.addEventListener("mousedown", blockTrapInteraction, true);
  window.addEventListener("mouseup", blockTrapInteraction, true);
  window.addEventListener("auxclick", blockTrapInteraction, true);
  window.addEventListener("contextmenu", blockTrapInteraction, true);
  window.addEventListener("dblclick", blockTrapInteraction, true);
  window.addEventListener("selectstart", blockTrapInteraction, true);
  window.addEventListener("dragstart", blockTrapInteraction, true);
  window.addEventListener("keydown", blockTrapInteraction, true);
  window.addEventListener("keyup", blockTrapInteraction, true);
  window.addEventListener("keypress", blockTrapInteraction, true);
  window.addEventListener("wheel", blockTrapInteraction, { capture: true, passive: false });
  window.addEventListener("touchstart", blockTrapInteraction, { capture: true, passive: false });
  window.addEventListener("touchmove", blockTrapInteraction, { capture: true, passive: false });
  window.addEventListener("touchend", blockTrapInteraction, true);
  window.addEventListener("pointerdown", startDragging);
  window.addEventListener("pointerup", stopDragging);
  window.addEventListener("pointercancel", stopDragging);
  window.addEventListener("pointerleave", clearCursor, { passive: true });
  window.addEventListener("blur", clearCursor);
  document.addEventListener("visibilitychange", syncAnimationState);
  document.addEventListener("fullscreenchange", syncAnimationState);
  document.addEventListener("focusin", handleEditorFocus);
  // Subscribe to the shared modal lifecycle; all modal windows use one policy.
  const unsubscribeModalState = window.AppModalManager
    ? window.AppModalManager.subscribe(syncAnimationState)
    : () => {};
  const editorDialog = document.getElementById("flashcard-editor");
  if (editorDialog) editorDialog.addEventListener("close", handleEditorClose);
  window.addEventListener("pagehide", saveState);
  motionPreference.addEventListener("change", syncAnimationState);
  window.addEventListener("devroadmap:ui-ready", activateSpider, { once: true });
  saveTimer = window.setInterval(saveState, saveIntervalMs);

  window.__devRoadmapSpider = { stop: cleanup };
  }

  // Initialize the lightweight static spider immediately; defer text geometry
  // scanning and continuous animation until the main UI is ready.
  startSpider();
})();
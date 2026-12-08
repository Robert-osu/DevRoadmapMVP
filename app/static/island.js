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
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let renderer;
  let scene;
  let camera;
  let island;
  let bees = [];
  let clouds = [];
  let pollen = [];
  let rafId = 0;
  let visible = true;
  let lastFrame = 0;
  let yaw = -0.35;
  let cameraTheta = Math.atan2(13, 15);
  let cameraPhi = Math.acos(11 / Math.hypot(13, 11, 15));
  const cameraRadius = Math.hypot(13, 11, 15);
  let drag = null;
  let disposed = false;

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  function startLoop() {
    if (disposed || rafId || document.hidden || !visible) return;
    if (reducedMotion.matches) {
      render(0);
      return;
    }
    rafId = requestAnimationFrame(frame);
  }

  function stopLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  function frame(timestamp) {
    rafId = 0;
    if (disposed || document.hidden || !visible) return;
    if (timestamp - lastFrame < 32) {
      rafId = requestAnimationFrame(frame);
      return;
    }
    const dt = Math.min(0.06, (timestamp - (lastFrame || timestamp)) / 1000);
    lastFrame = timestamp;
    render(timestamp * 0.001, dt);
    rafId = requestAnimationFrame(frame);
  }

  function render(time = 0, dt = 0) {
    if (!renderer || !scene || !camera) return;
    if (island && !drag && !reducedMotion.matches) {
      island.rotation.y += (yaw - island.rotation.y) * (1 - Math.exp(-dt * 3.2));
    } else if (island) {
      island.rotation.y = yaw;
    }
    clouds.forEach(({ root, origin, speed, phase }) => {
      root.position.x = origin.x + Math.sin(time * speed + phase) * .42;
      root.position.y = origin.y + Math.sin(time * speed * .8 + phase) * .10;
    });
    pollen.forEach((particle, index) => {
      const phase = time * particle.speed + particle.phase;
      particle.mesh.position.set(
        particle.origin.x + Math.sin(phase) * .12,
        particle.origin.y + Math.sin(phase * 1.4) * .22,
        particle.origin.z + Math.cos(phase) * .12
      );
    });
    bees.forEach((bee, index) => {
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
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.2));
      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;

      scene = new THREE.Scene();
      camera = new THREE.OrthographicCamera(-7.8, 7.8, 5.5, -5.5, .1, 60);
      camera.position.set(13, 11, 15);
      camera.lookAt(0, .15, 0);
      updateCamera();
      scene.add(new THREE.HemisphereLight(0xfff8e8, 0x8493a8, 2.0));
      const sun = new THREE.DirectionalLight(0xfff0d4, 2.2);
      sun.position.set(-7, 13, 9);
      scene.add(sun);

      const random = (seed) => {
        let value = seed >>> 0;
        return () => {
          value = (Math.imul(1664525, value) + 1013904223) >>> 0;
          return value / 4294967296;
        };
      };
      const rand = random(1758);
      const pick = (items) => items[Math.floor(rand() * items.length)];

      // Soft, layered sky: drifting voxel clouds and a warm distant sun.
      const skyCloudMaterial = new THREE.MeshLambertMaterial({ color: "#fffdf5" });
      const cloudShadeMaterial = new THREE.MeshLambertMaterial({ color: "#e3eee9" });
      const cloudGeometry = new THREE.BoxGeometry(1, 1, 1);
      const cloudSpecs = [
        { x: -8.0, y: 3.5, z: -5.5, scale: 1.05, speed: .10, phase: .2 },
        { x: -4.7, y: 5.1, z: -8.0, scale: .72, speed: .07, phase: 2.1 },
        { x: 5.9, y: 4.2, z: -7.0, scale: 1.0, speed: .09, phase: 4.2 },
        { x: 9.0, y: 2.7, z: -3.8, scale: .68, speed: .08, phase: 1.4 },
        { x: 1.8, y: 5.9, z: -11.0, scale: .55, speed: .06, phase: 3.4 }
      ];
      for (const spec of cloudSpecs) {
        const root = new THREE.Group();
        root.position.set(spec.x, spec.y, spec.z);
        root.scale.setScalar(spec.scale);
        const puff = (x, y, z, sx, sy, sz, shade = false) => {
          const mesh = new THREE.Mesh(cloudGeometry, shade ? cloudShadeMaterial : skyCloudMaterial);
          mesh.position.set(x, y, z);
          mesh.scale.set(sx, sy, sz);
          root.add(mesh);
        };
        puff(0, 0, 0, 2.15, .34, .82, true);
        puff(-.35, .16, 0, 1.55, .48, .78);
        puff(-.82, .04, .02, .92, .43, .75);
        puff(.62, .10, .04, 1.08, .39, .72);
        puff(-.10, .43, -.04, .88, .48, .72);
        puff(.62, .34, -.02, .70, .38, .66);
        scene.add(root);
        clouds.push({ root, origin: { x: spec.x, y: spec.y }, speed: spec.speed, phase: spec.phase });
      }

      const sunOrb = new THREE.Mesh(
        new THREE.SphereGeometry(.72, 16, 12),
        new THREE.MeshBasicMaterial({ color: "#ffe7a8" })
      );
      sunOrb.position.set(-8.5, 7.0, -13);
      scene.add(sunOrb);
      const sunGlow = new THREE.Mesh(
        new THREE.SphereGeometry(1.12, 16, 12),
        new THREE.MeshBasicMaterial({ color: "#ffe8b5", transparent: true, opacity: .16, depthWrite: false })
      );
      sunGlow.position.copy(sunOrb.position);
      scene.add(sunGlow);

      // A few drifting pollen motes add depth without expensive particle effects.
      const pollenGeometry = new THREE.SphereGeometry(.035, 6, 5);
      const pollenMaterial = new THREE.MeshBasicMaterial({ color: "#ffe6a0", transparent: true, opacity: .8 });
      for (let i = 0; i < 14; i++) {
        const origin = {
          x: (rand() - .5) * 10,
          y: .65 + rand() * 2.8,
          z: (rand() - .5) * 7
        };
        const mesh = new THREE.Mesh(pollenGeometry, pollenMaterial);
        mesh.position.set(origin.x, origin.y, origin.z);
        scene.add(mesh);
        pollen.push({ mesh, origin, speed: .22 + rand() * .24, phase: rand() * Math.PI * 2 });
      }

      island = new THREE.Group();
      scene.add(island);
      const cube = new THREE.BoxGeometry(1, 1, 1);
      const batches = new Map();
      const addVoxel = (color, x, y, z, sx = .96, sy = .46, sz = .96) => {
        if (!batches.has(color)) batches.set(color, []);
        batches.get(color).push({ x, y, z, sx, sy, sz });
      };
      const grass = ["#70a94e", "#80b65a", "#92bd63", "#6d9f49"];
      const dirt = ["#a66f49", "#b77d51", "#986744", "#c18a5b"];
      const rock = ["#827c80", "#938b8a", "#716f78", "#a29a94"];
      const inside = (x, z, scale = 1) => (x / 5.25) ** 2 + (z / 4.15) ** 2 < scale;

      for (let x = -5; x <= 5; x++) {
        for (let z = -4; z <= 4; z++) {
          if (!inside(x, z, 1.08)) continue;
          const edge = !inside(x + 1, z) || !inside(x - 1, z) || !inside(x, z + 1) || !inside(x, z - 1);
          const top = .12 + (rand() - .5) * .07;
          addVoxel(pick(grass), x, top, z, .98, .42, .98);
          addVoxel(pick(dirt), x, -.34, z, .98, .48, .98);
          addVoxel(pick(rock), x, -.79, z, .98, .46, .98);
          if (!edge && rand() > .23) addVoxel(pick(rock), x, -1.19, z, .96, .38, .96);
          if (edge && rand() > .45) {
            addVoxel(pick(grass), x, -.57, z, .98, .10, .98);
          }
        }
      }

      // A small stepped pond on the right side of the meadow.
      for (const [x, z] of [[2, 1], [2, 2], [3, 0], [3, 1], [3, 2], [4, 1]]) {
        addVoxel("#b6a978", x, -.005, z, .98, .16, .98);
        addVoxel(pick(["#55b9b7", "#69c9c1", "#72d3c4"]), x, .095, z, .94, .10, .94);
      }
      for (const [x, z] of [[2.2, 1.9], [3.6, .7]]) {
        addVoxel("#4f966b", x, .17, z, .38, .06, .28);
        addVoxel("#f3a4b7", x, .22, z, .13, .07, .13);
      }

      function tree(x, z, scale, canopy) {
        const v = (color, dx, y, dz, sx, sy, sz) =>
          addVoxel(color, x + dx * scale, y * scale, z + dz * scale, sx * scale, sy * scale, sz * scale);
        v("#79553a", 0, .85, 0, .52, 1.7, .52);
        v("#9b7048", .13, .9, .27, .13, 1.4, .05);
        v(canopy[1], 0, 1.75, 0, 1.8, .58, 1.65);
        v(canopy[0], -.38, 2.13, .04, 1.65, .72, 1.62);
        v(canopy[0], .42, 2.3, -.28, 1.7, .72, 1.55);
        v(canopy[2], -.04, 2.58, -.1, 1.28, .5, 1.22);
        v(canopy[1], .15, 2.86, -.25, .82, .25, .78);
        for (let i = 0; i < 5; i++) {
          const dx = (rand() - .5) * 1.5;
          v(pick(canopy), dx, 1.8 + rand() * .65, .65, .15, .13, .04);
        }
      }
      tree(1.2, -2.65, .9, ["#57975a", "#75ac5d", "#3f8250"]);
      tree(4.1, -1.9, .67, ["#6aa45c", "#8cba67", "#4b8d50"]);

      function flower(x, z, petal) {
        addVoxel("#4c8750", x, .35, z, .07, .56, .07);
        addVoxel("#78a956", x - .09, .37, z, .16, .06, .08);
        for (const [dx, dz] of [[.13, 0], [-.13, 0], [0, .13], [0, -.13]]) {
          addVoxel(petal, x + dx, .67, z + dz, .16, .10, .16);
        }
        addVoxel("#ffe18b", x, .74, z, .11, .07, .11);
      }
      [[-4, 1, "#f2a2b5"], [-3, 2, "#fff0d2"], [-1, 3, "#e5b5e7"],
       [0, -1, "#f5c875"], [1, 2, "#f3a2b8"], [4, -2, "#fff0d2"],
       [-4, -1, "#f5c875"]].forEach(([x, z, color]) => flower(x, z, color));

      // Fuller meadow: little flowering patches, shrubs and a stepping-stone path.
      [[-3.5, .1, "#f3a2b8"], [-2.6, -.8, "#fff0d2"], [-1.7, 2.4, "#e5b5e7"],
       [.1, 3.45, "#f5c875"], [2.0, -2.5, "#f3a2b8"], [3.8, -1.1, "#fff0d2"],
       [-4.4, 2.0, "#fff0d2"], [-.6, -3.0, "#f3a2b8"]]
        .forEach(([x, z, color]) => flower(x, z, color));
      for (const [x, z, scale] of [[-2.5, -2.7, .72], [-4.1, .3, .58], [.3, 2.7, .52]]) {
        addVoxel("#548e4c", x, .39, z, .72 * scale, .48 * scale, .68 * scale);
        addVoxel("#77ad58", x - .24 * scale, .58 * scale, z + .06, .48 * scale, .42 * scale, .48 * scale);
        addVoxel("#8fbd65", x + .22 * scale, .55 * scale, z - .12, .46 * scale, .38 * scale, .44 * scale);
      }
      for (const [x, z] of [[-2.8, -3.4], [-2.2, -3.15], [-1.6, -2.9], [-1.0, -2.65]]) {
        addVoxel("#b6a28a", x, .36, z, .42, .12, .32);
        addVoxel("#d0b99a", x - .03, .43, z - .02, .29, .06, .22);
      }
      for (let i = 0; i < 16; i++) {
        const x = (rand() - .5) * 9.2;
        const z = (rand() - .5) * 6.8;
        if (!inside(x, z, .88)) continue;
        addVoxel(i % 3 ? "#78ad55" : "#8cbd62", x, .39 + rand() * .05, z, .07, .24 + rand() * .18, .07);
      }

      // Tiny wooden hive and a short fence to give the island a lived-in feel.
      const structure = (color, x, y, z, sx, sy, sz) => addVoxel(color, x, y, z, sx, sy, sz);
      structure("#8b5e3d", -3.45, .25, -2.3, .9, .2, .8);
      structure("#e4a34a", -3.45, .55, -2.3, .78, .42, .7);
      structure("#bd793e", -3.45, .78, -2.3, .9, .12, .8);
      structure("#f2c46c", -3.45, .91, -2.3, .72, .14, .62);
      structure("#674334", -3.45, .53, -1.92, .2, .09, .04);
      for (let i = 0; i < 4; i++) {
        addVoxel("#a8784c", -2.5 + i * .48, .32, -3.65, .13, .62, .13);
      }
      addVoxel("#c08d5a", -1.78, .52, -3.65, 1.55, .10, .10);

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
      if (reducedMotion.matches) render(0);
    } catch (error) {
      console.warn("Sidebar island could not be initialized:", error);
      holder.classList.add("is-fallback");
      canvas.hidden = true;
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
    render(0);
  }

  function createZoomOverlay() {
    zoomOverlay = document.createElement("div");
    zoomOverlay.className = "island-zoom-overlay";
    zoomOverlay.hidden = true;
    zoomOverlay.setAttribute("role", "dialog");
    zoomOverlay.setAttribute("aria-modal", "true");
    zoomOverlay.setAttribute("aria-label", "Увеличенный остров");
    const closeButton = document.createElement("button");
    closeButton.className = "island-zoom-close";
    closeButton.type = "button";
    closeButton.setAttribute("aria-label", "Закрыть увеличенный остров");
    closeButton.textContent = "×";
    zoomOverlay.append(closeButton);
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
      zoomOverlay.hidden = false;
      document.body.classList.add("island-zoom-open");
      activeViewport = zoomOverlay;
      zoomOverlay.append(canvas);
      resize();
      zoomOverlay.querySelector(".island-zoom-close").focus();
    }
  }

  function closeZoom() {
    if (!zoomOverlay || zoomOverlay.hidden) return;
    holder.insertBefore(canvas, originalNextSibling);
    zoomOverlay.hidden = true;
    document.body.classList.remove("island-zoom-open");
    activeViewport = holder;
    resize();
    const expandButton = holder.querySelector(".sidebar-island-expand");
    if (expandButton) expandButton.focus();
  }

  const expandButton = holder.querySelector(".sidebar-island-expand");
  if (expandButton) expandButton.addEventListener("click", openZoom);

  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || drag) return;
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
    cameraPhi = clamp(cameraPhi + dy * .006, .58, 1.32);
    updateCamera();
    render(0);
  });
  const endDrag = (event) => {
    if (drag && (!event || event.pointerId === drag.pointerId)) drag = null;
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("lostpointercapture", endDrag);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopLoop();
    else startLoop();
  });
  reducedMotion.addEventListener("change", () => {
    stopLoop();
    render(0);
    startLoop();
  });
  if ("ResizeObserver" in window) {
    new ResizeObserver(resize).observe(holder);
  } else {
    window.addEventListener("resize", resize, { passive: true });
  }
  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
      if (visible) startLoop();
      else stopLoop();
    }, { threshold: 0.01 });
    observer.observe(holder);
  }
  window.addEventListener("pagehide", () => {
    disposed = true;
    stopLoop();
    if (renderer) renderer.dispose();
  }, { once: true });

  init();
})();

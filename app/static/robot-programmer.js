(() => {
  "use strict";

  const workspace = document.getElementById("programmer-workspace");
  const visiblePath = document.getElementById("programmer-main-connection");
  const previewPath = document.getElementById("programmer-preview-connection");
  const hitPath = document.getElementById("programmer-connection-hit");
  const startNode = document.getElementById("program-node-start");
  const moveNode = document.getElementById("program-node-move");
  if (!workspace || !visiblePath || !previewPath || !startNode || !moveNode) return;

  const nodes = [startNode, moveNode];
  const storageKey = "devroadmap.robot-programmer.v1";
  let dragState = null;
  let wireState = null;
  let edges = [{ from: startNode.id, to: moveNode.id }];

  const status = document.getElementById("programmer-run-status");

  function port(node, type) {
    return node.querySelector(".program-node-port-" + type);
  }

  function pointFor(element) {
    const area = workspace.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2 - area.left, y: rect.top + rect.height / 2 - area.top };
  }

  function curve(a, b) {
    const bend = Math.max(48, Math.abs(b.x - a.x) * 0.42);
    return "M " + a.x + " " + a.y + " C " + (a.x + bend) + " " + a.y + ", " + (b.x - bend) + " " + b.y + ", " + b.x + " " + b.y;
  }

  function draw(pointer) {
    const edge = edges[0];
    if (edge) {
      const from = nodes.find(node => node.id === edge.from);
      const to = nodes.find(node => node.id === edge.to);
      if (from && to) {
        const d = curve(pointFor(port(from, "output")), pointFor(port(to, "input")));
        visiblePath.setAttribute("d", d);
        if (hitPath) hitPath.setAttribute("d", d);
      }
    } else {
      visiblePath.setAttribute("d", "");
      if (hitPath) hitPath.setAttribute("d", "");
    }

    if (wireState) {
      const from = nodes.find(node => node.id === wireState.from);
      if (!from) return;
      const cursor = pointer || wireState.pointer;
      previewPath.setAttribute("d", curve(pointFor(port(from, "output")), cursor));
    } else {
      previewPath.setAttribute("d", "");
    }
  }

  function snapshot() {
    const area = workspace.getBoundingClientRect();
    return {
      version: 2,
      nodes: nodes.map(node => {
        const rect = node.getBoundingClientRect();
        return {
          id: node.id,
          x: area.width ? (rect.left - area.left) / area.width : 0,
          y: area.height ? (rect.top - area.top) / area.height : 0,
          parameters: Object.fromEntries(Array.from(node.querySelectorAll("input, select, textarea"))
            .filter(field => field.id)
            .map(field => [field.id, field.value]))
        };
      }),
      connections: edges.map(edge => ({ from: edge.from, to: edge.to }))
    };
  }

  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(snapshot()));
    } catch (error) {
      console.warn("Не удалось сохранить программу робота:", error);
    }
  }

  function applyProgram(data) {
    if (!data || ![1, 2].includes(data.version) || !Array.isArray(data.nodes)) {
      throw new Error("Некорректный формат программы");
    }

    data.nodes.forEach(saved => {
      const node = nodes.find(item => item.id === saved.id);
      if (!node) return;

      if (Number.isFinite(saved.x)) {
        const x = Math.max(0, Math.min(1, saved.x));
        node.style.left = (x * 100) + "%";
      }
      if (Number.isFinite(saved.y)) {
        const y = Math.max(0, Math.min(1, saved.y));
        node.style.top = (y * 100) + "%";
      }

      if (saved.parameters && typeof saved.parameters === "object") {
        Object.entries(saved.parameters).forEach(([id, value]) => {
          const field = node.querySelector("#" + CSS.escape(id));
          if (field && (typeof value === "string" || typeof value === "number")) {
            field.value = String(value);
          }
        });
      }
    });

    if (data.version === 2 && Array.isArray(data.connections)) {
      edges = data.connections.filter(edge =>
        edge && edge.from === startNode.id && edge.to === moveNode.id
      ).slice(0, 1);
    }
  }

  function restore() {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) applyProgram(JSON.parse(raw));
    } catch (error) {
      console.warn("Не удалось восстановить программу робота:", error);
      if (status) status.textContent = "Не удалось прочитать сохранённую программу";
    }
  }

  function exportJson() {
    save();
    const blob = new Blob([JSON.stringify(snapshot(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "robot-program.json";
    link.click();
    URL.revokeObjectURL(url);
  }

  function importJson(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result || ""));
        applyProgram(data);
        save();
        draw();
        if (status) status.textContent = "Программа загружена из JSON";
      } catch (error) {
        console.warn("Не удалось импортировать программу:", error);
        if (status) status.textContent = "Ошибка JSON: программа не изменена";
      }
    };
    reader.readAsText(file);
  }

  restore();
  draw();

  document.getElementById("programmer-export-json")?.addEventListener("click", exportJson);
  const importInput = document.getElementById("programmer-import-file");
  document.getElementById("programmer-import-json")?.addEventListener("click", () => importInput?.click());
  importInput?.addEventListener("change", () => {
    if (importInput.files && importInput.files[0]) importJson(importInput.files[0]);
    importInput.value = "";
  });

  document.getElementById("programmer-run-step")?.addEventListener("click", () => {
    if (!edges.some(edge => edge.from === startNode.id && edge.to === moveNode.id)) {
      if (status) status.textContent = "Сначала соедини ноды";
      return;
    }
    const robot = window.DevRoadmapRobot;
    if (!robot) {
      if (status) status.textContent = "Робот ещё загружается";
      return;
    }
    const field = document.getElementById("program-node-move-count");
    const parsed = Number.parseInt(field?.value || "1", 10);
    const count = Number.isFinite(parsed) ? Math.max(1, Math.min(99, parsed)) : 1;
    if (field) field.value = String(count);
    const started = robot.runSteps(count);
    if (status) status.textContent = started ? "Выполняется: " + count + " шаг(ов)…" : "Робот сейчас занят";
    save();
  });

  function startWire(event, sourceNode, reconnect) {
    if (event.button !== 0) return;
    const area = workspace.getBoundingClientRect();
    wireState = {
      reconnect,
      from: sourceNode.id,
      pointerId: event.pointerId,
      pointer: { x: event.clientX - area.left, y: event.clientY - area.top }
    };
    draw(wireState.pointer);
    event.preventDefault();
    event.stopPropagation();
  }

  nodes.forEach(node => {
    port(node, "output")?.addEventListener("pointerdown", event => startWire(event, node, false));
    port(node, "input")?.addEventListener("pointerdown", event => {
      const edge = edges.find(item => item.to === node.id);
      if (!edge) return;
      const source = nodes.find(item => item.id === edge.from);
      if (source) startWire(event, source, true);
    });

    const header = node.querySelector(".program-node-header");
    header?.addEventListener("pointerdown", event => {
      if (event.button !== 0 || event.target.closest(".program-node-port")) return;
      const area = workspace.getBoundingClientRect();
      const rect = node.getBoundingClientRect();
      node.style.left = (rect.left - area.left) + "px";
      node.style.top = (rect.top - area.top) + "px";
      dragState = {
        node,
        pointerId: event.pointerId,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top
      };
      header.setPointerCapture(event.pointerId);
      node.classList.add("is-dragging");
      event.preventDefault();
    });
    header?.addEventListener("pointermove", event => {
      if (!dragState || dragState.node !== node || dragState.pointerId !== event.pointerId) return;
      const area = workspace.getBoundingClientRect();
      const left = Math.max(0, Math.min(workspace.clientWidth - node.offsetWidth, event.clientX - area.left - dragState.offsetX));
      const top = Math.max(0, Math.min(workspace.clientHeight - node.offsetHeight, event.clientY - area.top - dragState.offsetY));
      node.style.left = left + "px";
      node.style.top = top + "px";
      draw();
    });
    const stopDrag = event => {
      if (!dragState || dragState.node !== node || dragState.pointerId !== event.pointerId) return;
      node.classList.remove("is-dragging");
      dragState = null;
      save();
    };
    header?.addEventListener("pointerup", stopDrag);
    header?.addEventListener("pointercancel", stopDrag);
  });

  document.addEventListener("pointermove", event => {
    if (!wireState || wireState.pointerId !== event.pointerId) return;
    const area = workspace.getBoundingClientRect();
    wireState.pointer = { x: event.clientX - area.left, y: event.clientY - area.top };
    draw(wireState.pointer);
  });

  function finishWire(event) {
    if (!wireState || wireState.pointerId !== event.pointerId) return;
    const targetPort = document.elementFromPoint(event.clientX, event.clientY)?.closest(".program-node-port-input");
    const targetNode = targetPort?.closest(".program-node");
    if (targetNode && targetNode.id !== wireState.from) {
      edges = [{ from: wireState.from, to: targetNode.id }];
    } else if (wireState.reconnect) {
      edges = [];
    }
    wireState = null;
    save();
    draw();
  }
  document.addEventListener("pointerup", finishWire);
  document.addEventListener("pointercancel", event => {
    if (!wireState || wireState.pointerId !== event.pointerId) return;
    wireState = null;
    save();
    draw();
  });

  workspace.querySelectorAll("input, select, textarea").forEach(field => {
    field.addEventListener("input", save);
    field.addEventListener("change", save);
  });

  if ("ResizeObserver" in window) {
    new ResizeObserver(() => draw()).observe(workspace);
  } else {
    window.addEventListener("resize", () => draw());
  }
  document.querySelector('.nav-item[data-view="programmer"]')?.addEventListener("click", () => requestAnimationFrame(draw));
  requestAnimationFrame(draw);
})();
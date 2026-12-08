(() => {
  "use strict";

  const workspace = document.getElementById("programmer-workspace");
  const connection = document.getElementById("programmer-main-connection");
  const connectionHit = document.getElementById("programmer-connection-hit");
  if (!workspace || !connection || !connectionHit) return;

  const startNode = document.getElementById("program-node-start");
  const moveNode = document.getElementById("program-node-move");
  const nodes = [startNode, moveNode];
  const PROGRAM_STORAGE_KEY = "devroadmap.robot-programmer.v1";
  let dragState = null;
  let wireState = null;
  let edges = [{ from: "program-node-start", to: "program-node-move" }];

  function getPort(node, type) {
    return node.querySelector(".program-node-port-" + type);
  }

  function portCenter(node, type) {
    const bounds = workspace.getBoundingClientRect();
    const rect = getPort(node, type).getBoundingClientRect();
    return { x: rect.left + rect.width / 2 - bounds.left, y: rect.top + rect.height / 2 - bounds.top };
  }

  function makePath(a, b) {
    const bend = Math.max(48, Math.abs(b.x - a.x) * 0.42);
    return \`M \${a.x} \${a.y} C \${a.x + bend} \${a.y}, \${b.x - bend} \${b.y}, \${b.x} \${b.y}\`;
  }

  function updateConnection(pointerPoint = null) {
    if (!edges.length && !wireState) {
      connection.setAttribute("d", "");
      connectionHit.setAttribute("d", "");
      return;
    }
    const edge = edges[0];
    if (edge) {
      const fromNode = nodes.find(node => node.id === edge.from);
      const toNode = nodes.find(node => node.id === edge.to);
      if (fromNode && toNode) {
        const d = makePath(portCenter(fromNode, "output"), portCenter(toNode, "input"));
        connection.setAttribute("d", d);
        connectionHit.setAttribute("d", d);
      }
    } else {
      connection.setAttribute("d", "");
      connectionHit.setAttribute("d", "");
    }
    if (wireState) {
      const fromNode = nodes.find(node => node.id === wireState.from);
      if (!fromNode) return;
      const d = makePath(portCenter(fromNode, "output"), pointerPoint || wireState.pointer);
      connection.setAttribute("d", d);
      connectionHit.setAttribute("d", "");
    }
  }

  function saveProgram() {
    const bounds = workspace.getBoundingClientRect();
    const data = {
      version: 2,
      nodes: nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        return {
          id: node.id,
          x: bounds.width ? (rect.left - bounds.left) / bounds.width : 0,
          y: bounds.height ? (rect.top - bounds.top) / bounds.height : 0,
          parameters: Object.fromEntries(
            [...node.querySelectorAll("input, select, textarea")]
              .filter((field) => field.id)
              .map((field) => [field.id, field.value])
          )
        };
      }),
      connections: edges.map(edge => ({ from: edge.from, to: edge.to }))
    };
    try {
      localStorage.setItem(PROGRAM_STORAGE_KEY, JSON.stringify(data));
    } catch (error) {
      console.warn("Не удалось сохранить программу робота:", error);
    }
  }

  function restoreProgram() {
    try {
      const raw = localStorage.getItem(PROGRAM_STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (![1, 2].includes(data?.version) || !Array.isArray(data.nodes)) return;
      data.nodes.forEach((savedNode) => {
        const node = nodes.find((item) => item.id === savedNode.id);
        if (!node) return;
        if (Number.isFinite(savedNode.x)) node.style.left = (Math.max(0, Math.min(1, savedNode.x)) * 100) + "%";
        if (Number.isFinite(savedNode.y)) node.style.top = (Math.max(0, Math.min(1, savedNode.y)) * 100) + "%";
        if (savedNode.parameters && typeof savedNode.parameters === "object") {
          Object.entries(savedNode.parameters).forEach(([id, value]) => {
            const field = node.querySelector("#" + CSS.escape(id));
            if (field && typeof value === "string") field.value = value;
          });
        }
      });
      if (data.version === 2 && Array.isArray(data.connections)) {
        edges = data.connections.filter(edge =>
          edge && edge.from === startNode.id && edge.to === moveNode.id
        ).slice(0, 1);
      }
    } catch (error) {
      console.warn("Не удалось восстановить программу робота:", error);
    }
  }

  function exportProgram() {
    const raw = localStorage.getItem(PROGRAM_STORAGE_KEY);
    const data = raw ? JSON.parse(raw) : null;
    const payload = data || (() => { saveProgram(); return JSON.parse(localStorage.getItem(PROGRAM_STORAGE_KEY)); })();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "robot-program.json";
    link.click();
    URL.revokeObjectURL(url);
  }

  function importProgram(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result || ""));
        if (![1, 2].includes(data?.version) || !Array.isArray(data.nodes)) throw new Error("Некорректный формат программы");
        localStorage.setItem(PROGRAM_STORAGE_KEY, JSON.stringify(data));
        restoreProgram();
        updateConnection();
        saveProgram();
        const status = document.getElementById("programmer-run-status");
        if (status) status.textContent = "JSON-программа загружена";
      } catch (error) {
        const status = document.getElementById("programmer-run-status");
        if (status) status.textContent = "Не удалось загрузить JSON";
        console.warn("Не удалось импортировать программу робота:", error);
      }
    };
    reader.readAsText(file);
  }

  restoreProgram();
  updateConnection();

  document.getElementById("programmer-export-json")?.addEventListener("click", exportProgram);
  const importButton = document.getElementById("programmer-import-json");
  const importFile = document.getElementById("programmer-import-file");
  importButton?.addEventListener("click", () => importFile?.click());
  importFile?.addEventListener("change", () => {
    if (importFile.files?.[0]) importProgram(importFile.files[0]);
    importFile.value = "";
  });

  const runButton = document.getElementById("programmer-run-step");
  const status = document.getElementById("programmer-run-status");
  runButton?.addEventListener("click", () => {
    if (!edges.some(edge => edge.from === startNode.id && edge.to === moveNode.id)) {
      status.textContent = "Сначала соедини ноды";
      return;
    }
    const robot = window.DevRoadmapRobot;
    if (!robot) {
      status.textContent = "Робот ещё загружается";
      return;
    }
    const countInput = document.getElementById("program-node-move-count");
    const requested = Number.parseInt(countInput?.value ?? "1", 10);
    const count = Number.isFinite(requested) ? Math.max(1, Math.min(99, requested)) : 1;
    if (countInput) countInput.value = String(count);
    const started = robot.runSteps(count);
    status.textContent = started ? \`Выполняется: \${count} шаг(ов)…\` : "Робот сейчас занят";
    saveProgram();
  });

  function beginWire(event, fromNode, reconnect = false) {
    if (event.button !== 0) return;
    if (reconnect) edges = [];
    workspace.setPointerCapture(event.pointerId);
    wireState = {
      from: fromNode.id,
      pointerId: event.pointerId,
      pointer: { x: event.clientX - workspace.getBoundingClientRect().left, y: event.clientY - workspace.getBoundingClientRect().top }
    };
    updateConnection(wireState.pointer);
    event.preventDefault();
    event.stopPropagation();
  }

  nodes.forEach(node => {
    const output = getPort(node, "output");
    const input = getPort(node, "input");
    output?.addEventListener("pointerdown", event => beginWire(event, node));
    input?.addEventListener("pointerdown", event => {
      if (edges.some(edge => edge.to === node.id)) {
        const source = nodes.find(item => item.id === edges[0].from);
        if (source) beginWire(event, source, true);
      }
    });

    const handle = node.querySelector(".program-node-header");
    handle.addEventListener("pointerdown", event => {
      if (event.button !== 0 || event.target.closest(".program-node-port")) return;
      const workspaceRect = workspace.getBoundingClientRect();
      const nodeRect = node.getBoundingClientRect();
      node.style.left = \`\${nodeRect.left - workspaceRect.left}px\`;
      node.style.top = \`\${nodeRect.top - workspaceRect.top}px\`;
      dragState = {
        node,
        pointerId: event.pointerId,
        offsetX: event.clientX - nodeRect.left,
        offsetY: event.clientY - nodeRect.top
      };
      handle.setPointerCapture(event.pointerId);
      node.classList.add("is-dragging");
      event.preventDefault();
    });
    handle.addEventListener("pointermove", event => {
      if (!dragState || dragState.node !== node || dragState.pointerId !== event.pointerId) return;
      const bounds = workspace.getBoundingClientRect();
      const maxLeft = Math.max(0, workspace.clientWidth - node.offsetWidth);
      const maxTop = Math.max(0, workspace.clientHeight - node.offsetHeight);
      const left = Math.max(0, Math.min(maxLeft, event.clientX - bounds.left - dragState.offsetX));
      const top = Math.max(0, Math.min(maxTop, event.clientY - bounds.top - dragState.offsetY));
      node.style.left = \`\${left}px\`;
      node.style.top = \`\${top}px\`;
      updateConnection();
    });
    const finishDrag = event => {
      if (!dragState || dragState.node !== node || dragState.pointerId !== event.pointerId) return;
      node.classList.remove("is-dragging");
      dragState = null;
      saveProgram();
    };
    handle.addEventListener("pointerup", finishDrag);
    handle.addEventListener("pointercancel", finishDrag);
  });

  workspace.addEventListener("pointermove", event => {
    if (!wireState || wireState.pointerId !== event.pointerId) return;
    const bounds = workspace.getBoundingClientRect();
    wireState.pointer = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    updateConnection(wireState.pointer);
  });

  function finishWire(event) {
    if (!wireState || wireState.pointerId !== event.pointerId) return;
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest(".program-node-port-input");
    const targetNode = target?.closest(".program-node");
    if (targetNode && targetNode.id !== wireState.from) {
      edges = [{ from: wireState.from, to: targetNode.id }];
    }
    wireState = null;
    saveProgram();
    updateConnection();
  }
  workspace.addEventListener("pointerup", finishWire);
  workspace.addEventListener("pointercancel", finishWire);
  connectionHit.addEventListener("pointerdown", event => {
    const source = nodes.find(node => node.id === edges[0]?.from);
    if (source) beginWire(event, source, true);
  });

  workspace.querySelectorAll("input, select, textarea").forEach(field => {
    field.addEventListener("input", saveProgram);
    field.addEventListener("change", saveProgram);
  });

  if ("ResizeObserver" in window) {
    new ResizeObserver(() => updateConnection()).observe(workspace);
  } else {
    window.addEventListener("resize", () => updateConnection());
  }
  requestAnimationFrame(updateConnection);
  document.querySelector('.nav-item[data-view="programmer"]')?.addEventListener("click", () => {
    requestAnimationFrame(updateConnection);
  });
})();
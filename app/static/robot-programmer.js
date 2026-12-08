(() => {
  "use strict";

  const workspace = document.getElementById("programmer-workspace");
  const connection = document.getElementById("programmer-main-connection");
  if (!workspace || !connection) return;

  const startNode = document.getElementById("program-node-start");
  const moveNode = document.getElementById("program-node-move");
  const nodes = [startNode, moveNode];
  let dragState = null;

  const PROGRAM_STORAGE_KEY = "devroadmap.robot-programmer.v1";

  function saveProgram() {
    const bounds = workspace.getBoundingClientRect();
    const data = {
      version: 1,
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
      })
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
      if (data?.version !== 1 || !Array.isArray(data.nodes)) return;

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
    } catch (error) {
      console.warn("Не удалось восстановить программу робота:", error);
    }
  }

  restoreProgram();

  const runButton = document.getElementById("programmer-run-step");
  const status = document.getElementById("programmer-run-status");
  runButton?.addEventListener("click", () => {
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
    status.textContent = started ? `Выполняется: ${count} шаг(ов)…` : "Робот сейчас занят";
  });

  function updateConnection() {
    const bounds = workspace.getBoundingClientRect();
    const start = startNode.querySelector(".program-node-port-output").getBoundingClientRect();
    const end = moveNode.querySelector(".program-node-port-input").getBoundingClientRect();
    const x1 = start.left + start.width / 2 - bounds.left;
    const y1 = start.top + start.height / 2 - bounds.top;
    const x2 = end.left + end.width / 2 - bounds.left;
    const y2 = end.top + end.height / 2 - bounds.top;
    const bend = Math.max(48, Math.abs(x2 - x1) * 0.42);
    connection.setAttribute("d", `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`);
  }

  nodes.forEach((node) => {
    const handle = node.querySelector(".program-node-header");
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const workspaceRect = workspace.getBoundingClientRect();
      const nodeRect = node.getBoundingClientRect();
      node.style.left = `${nodeRect.left - workspaceRect.left}px`;
      node.style.top = `${nodeRect.top - workspaceRect.top}px`;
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
    handle.addEventListener("pointermove", (event) => {
      if (!dragState || dragState.node !== node || dragState.pointerId !== event.pointerId) return;
      const bounds = workspace.getBoundingClientRect();
      const maxLeft = Math.max(0, workspace.clientWidth - node.offsetWidth);
      const maxTop = Math.max(0, workspace.clientHeight - node.offsetHeight);
      const left = Math.max(0, Math.min(maxLeft, event.clientX - bounds.left - dragState.offsetX));
      const top = Math.max(0, Math.min(maxTop, event.clientY - bounds.top - dragState.offsetY));
      node.style.left = `${left}px`;
      node.style.top = `${top}px`;
      updateConnection();
    });
    const finishDrag = (event) => {
      if (!dragState || dragState.node !== node || dragState.pointerId !== event.pointerId) return;
      node.classList.remove("is-dragging");
      dragState = null;
      saveProgram();
    };
    handle.addEventListener("pointerup", finishDrag);
    handle.addEventListener("pointercancel", finishDrag);
  });

  workspace.querySelectorAll("input, select, textarea").forEach((field) => {
    field.addEventListener("input", saveProgram);
    field.addEventListener("change", saveProgram);
  });

  if ("ResizeObserver" in window) {
    new ResizeObserver(updateConnection).observe(workspace);
  } else {
    window.addEventListener("resize", updateConnection);
  }
  requestAnimationFrame(updateConnection);
  document.querySelector('.nav-item[data-view="programmer"]')?.addEventListener("click", () => {
    requestAnimationFrame(updateConnection);
  });
})();
(() => {
  "use strict";
  const listeners = new Set();
  function getOpenModals() { return [...document.querySelectorAll("dialog[open]"), ...document.querySelectorAll("[data-app-modal].is-open")]; }
  let state = false;
  function sync() {
    const modals = getOpenModals(); const nextState = modals.length > 0;
    document.body.classList.toggle("app-modal-open", nextState);
    if (nextState === state) return; state = nextState;
    const detail = { open: state, count: modals.length, modals };
    window.dispatchEvent(new CustomEvent("devroadmap:modal-state", { detail }));
    listeners.forEach(listener => { try { listener(state, detail); } catch (error) { console.error("Modal listener failed:", error); } });
  }
  function findModal(target) { return typeof target === "string" ? document.getElementById(target) : target; }
  function open(target) { const modal = findModal(target); if (!modal) throw new Error("Modal not found"); if (modal instanceof HTMLDialogElement) { if (!modal.open) modal.showModal(); } else { modal.hidden = false; modal.classList.add("is-open"); modal.setAttribute("aria-modal", "true"); } sync(); return modal; }
  function close(target) { const modal = findModal(target); if (!modal) return; if (modal instanceof HTMLDialogElement) { if (modal.open) modal.close(); } else { modal.classList.remove("is-open"); modal.hidden = true; modal.removeAttribute("aria-modal"); } sync(); }
  function closeAll() { document.querySelectorAll("dialog[open]").forEach(modal => modal.close()); document.querySelectorAll("[data-app-modal].is-open").forEach(modal => { modal.classList.remove("is-open"); modal.hidden = true; modal.removeAttribute("aria-modal"); }); sync(); }
  function subscribe(listener) { if (typeof listener !== "function") throw new TypeError("Modal listener must be a function"); listeners.add(listener); return () => listeners.delete(listener); }
  const observer = new MutationObserver(sync); observer.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["open", "class", "hidden"] });
  document.addEventListener("close", sync, true); sync();
  window.AppModalManager = Object.freeze({ open, close, closeAll, isOpen: () => getOpenModals().length > 0, getOpenModals, subscribe });
})();
// Scroll position is restored by the application after its data has rendered.
if ("scrollRestoration" in history) history.scrollRestoration = "manual";

const state = {
  topics: [], subjects: [], currentSubject: null, subjectId: "english", selected: null, flashcards: [], dueCards: [], cardSummary: null,
  currentCard: null, answerShown: false, ratingLockedUntil: 0, editingCardId: null, cardView: "collection", flashcardsLoaded: false, sessionNextDue: null, sessionExpiresAt: null
};
const $ = (id) => document.getElementById(id);
const UI_STATE_KEY = "devroadmap-ui-state";
const validViews = ["roadmap", "progress", "cards", "programmer", "settings"];
let savedUiState = {view:"roadmap", stage:"all", scroll:{}};
let activeView = "roadmap";
let flashcardsLoadPromise = null;
let scrollSaveTimer = null;
function readUiState() {
  try {
    const stored = JSON.parse(localStorage.getItem(UI_STATE_KEY) || "{}");
    if (stored && typeof stored === "object") {
      savedUiState = {
        view: validViews.includes(stored.view) ? stored.view : "roadmap",
        stage: typeof stored.stage === "string" ? stored.stage : "all",
        scroll: stored.scroll && typeof stored.scroll === "object"
          ? Object.fromEntries(Object.entries(stored.scroll).filter(([view]) => validViews.includes(view)))
          : {}
      };
    }
  } catch (_) {}
}
function saveUiState() {
  try { localStorage.setItem(UI_STATE_KEY, JSON.stringify(savedUiState)); } catch (_) {}
}
const scrollAnchorSelectors = {
  roadmap: ".topic-card",
  progress: ".progress-row",
  cards: ".collection-card, .flashcard-manager-item",
  settings: null,
  programmer: null
};
function getScrollAnchor(view) {
  const selector = scrollAnchorSelectors[view];
  if (!selector) return null;
  const candidates = [...document.querySelectorAll(selector)];
  const element = candidates.find(item => {
    const rect = item.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < window.innerHeight;
  });
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  const matchedSelector = element.matches(".topic-card") ? ".topic-card"
    : element.matches(".progress-row") ? ".progress-row"
    : element.matches(".collection-card") ? ".collection-card" : ".flashcard-manager-item";
  return {
    selector: matchedSelector,
    index: candidates.filter(item => item.matches(matchedSelector)).indexOf(element),
    offset: rect.top
  };
}
let restoringScroll = false;
let scrollRestorePending = true;
let restoreScrollToken = 0;
function saveCurrentScroll(view = activeView) {
  // Never replace the last known position with a temporary reload/restore position.
  if (scrollRestorePending || restoringScroll) return;
  savedUiState.scroll[view] = {
    y: Math.max(0, window.scrollY || window.pageYOffset || 0),
    anchor: getScrollAnchor(view)
  };
  saveUiState();
}
function restoreViewScroll(view = activeView) {
  const token = ++restoreScrollToken;
  const saved = savedUiState.scroll[view];
  const target = Math.max(0, Number(typeof saved === "object" ? saved.y : saved) || 0);
  const anchor = saved && typeof saved === "object" ? saved.anchor : null;
  restoringScroll = true;
  // Keep the header state fixed during restoration. Toggling it on every
  // correction changes the page height and makes the anchor chase itself.
  updateHeroCompactState(target);

  // Recalculate the target from a stable content element as the page finishes rendering.
  let stableFrames = 0;
  let previousHeight = -1;
  const startedAt = performance.now();
  const attempt = () => {
    if (token !== restoreScrollToken || view !== activeView) return;
    const height = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
    const maxScroll = Math.max(0, height - window.innerHeight);
    let nextY = target;
    if (anchor && typeof anchor.selector === "string" && Number.isInteger(anchor.index)) {
      const element = document.querySelectorAll(anchor.selector)[anchor.index];
      if (element) nextY = window.scrollY + element.getBoundingClientRect().top - Number(anchor.offset || 0);
    }
    nextY = Math.max(0, Math.min(nextY, maxScroll));
    if (Math.abs(window.scrollY - nextY) > 1) window.scrollTo(0, nextY);
    if (height === previousHeight) stableFrames++;
    else stableFrames = 0;
    previousHeight = height;

    if ((stableFrames >= 4 && maxScroll >= nextY) || performance.now() - startedAt > 4000) {
      restoringScroll = false;
      scrollRestorePending = false;
      updateHeroCompactState(window.scrollY);
      window.dispatchEvent(new Event("devroadmap:ui-ready"));
      return;
    }
    window.setTimeout(() => window.requestAnimationFrame(attempt), 50);
  };
  window.requestAnimationFrame(attempt);
}
function activateView(view, restoreScroll = true) {
  if (!validViews.includes(view)) view = "roadmap";
  activeView = view;
  updateHeroCompactState();
  document.querySelectorAll(".nav-item[data-view]").forEach(button => {
    const active = button.dataset.view === view;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  validViews.forEach(name => $(name + "-view").classList.toggle("hidden", name !== view));
  window.dispatchEvent(new CustomEvent("devroadmap:view-changed", { detail: { view } }));
  if (view === "cards") {
    renderFlashcardManager();
    ensureFlashcardsLoaded().catch(() => {});
  }
  savedUiState.view = view;
  saveUiState();
  if (restoreScroll) restoreViewScroll(view);
}
function getStageOrder() {
  return [...(state.currentSubject?.stages || [])]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map(stage => stage.id);
}
function stageDisplayName(stageId) {
  return state.currentSubject?.stages?.find(stage => stage.id === stageId)?.title || stageId;
}
function updateStageFilterLabels() {
  const select = $("stage-filter");
  if (!select) return;
  const previous = select.value;
  const stages = [...(state.currentSubject?.stages || [])]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  select.replaceChildren(new Option("Все уровни", "all"));
  stages.forEach(stage => select.add(new Option(stage.title || stage.id, stage.id)));
  select.value = stages.some(stage => stage.id === previous) ? previous : "all";
  if (select.value !== previous) savedUiState.stage = "all";
}
readUiState();
const statusLabels = {not_started:"Не начато", learning:"Изучаю", practice:"Практикую", verified:"Проверено"};

async function api(path, options={}) {
  const response = await fetch(path, {
    headers: {"Content-Type":"application/json", ...(options.headers || {})},
    ...options
  });
  if (!response.ok) {
    const detail = await response.json().catch(()=>({detail:"Ошибка запроса"}));
    throw new Error(detail.detail || "Ошибка запроса");
  }
  if (response.status === 204) return null;
  return response.json();
}
function esc(value="") {
  return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
function topicCard(t, index) {
  return '<article class="topic-card" data-id="'+t.id+'"><div class="topic-number">'+String(index+1).padStart(2,"0")+'</div><div class="topic-main"><h3>'+esc(t.title)+'</h3><p>'+esc(t.description)+'</p></div><div class="topic-meta"><span class="category">'+esc(t.category)+'</span><span class="status '+t.status+'">'+statusLabels[t.status]+'</span></div></article>';
}
function renderTopics() {
  $("topic-list").setAttribute("aria-busy", "false");
  $("topic-list").classList.remove("loading-shell");
  const filter = $("stage-filter").value;
  const topics = state.topics.filter(t => filter === "all" || t.stage === filter);
  $("topic-list").innerHTML = getStageOrder().filter(stage => filter === "all" || stage === filter).map(stage => {
    const group = topics.filter(t => t.stage === stage);
    if (!group.length) return "";
    return '<div class="eyebrow" style="margin:17px 2px 8px">'+stageDisplayName(stage).toUpperCase()+'</div>'+group.map((t,i)=>topicCard(t,i)).join("");
  }).join("");
  if (!topics.length) {
    $("topic-list").innerHTML = '<div class="empty subject-empty"><strong>Пока здесь пусто</strong><span>В этом предмете ещё нет учебных тем.</span></div>';
  }
  $("topic-list").querySelectorAll(".topic-card").forEach(card => card.addEventListener("click",()=>openTopic(Number(card.dataset.id))));
}
const heroMosaic = $("hero-mosaic");
const MOSAIC_GAP = 3;
const MOSAIC_TARGET_CELL = 14;
let MOSAIC_COLS = 0;
let MOSAIC_ROWS = 0;
let mosaicCellSize = 0;
const mosaicCells = [];
let mosaicWaveTimer = null;
let lastMosaicWaveAt = 0;
let currentMosaicProgress = 0;
let mosaicWaveCanvas = null;
let mosaicWaveContext = null;
let mosaicWaveFrame = 0;
let activeMosaicWaves = [];
let mosaicCellRects = [];


function rebuildHeroMosaic() {
  if (!heroMosaic) return;
  const style = getComputedStyle(heroMosaic);
  const width = heroMosaic.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const height = heroMosaic.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  if (width <= 0 || height <= 0) return;

  const cols = Math.max(1, Math.floor((width + MOSAIC_GAP) / (MOSAIC_TARGET_CELL + MOSAIC_GAP)));
  const rows = Math.max(1, Math.floor((height + MOSAIC_GAP) / (MOSAIC_TARGET_CELL + MOSAIC_GAP)));
  const cellWidth = (width - MOSAIC_GAP * (cols - 1)) / cols;
  const cellHeight = (height - MOSAIC_GAP * (rows - 1)) / rows;
  const cellSize = Math.min(cellWidth, cellHeight);
  if (cols === MOSAIC_COLS && rows === MOSAIC_ROWS && Math.abs(cellSize - mosaicCellSize) < .1) return;

  MOSAIC_COLS = cols;
  MOSAIC_ROWS = rows;
  mosaicCellSize = cellSize;
  mosaicCells.length = 0;
  heroMosaic.querySelectorAll(".mosaic-cell").forEach(cell => cell.remove());
  heroMosaic.style.setProperty("--mosaic-cols", MOSAIC_COLS);
  heroMosaic.style.setProperty("--mosaic-rows", MOSAIC_ROWS);
  heroMosaic.style.setProperty("--mosaic-cell-size", mosaicCellSize.toFixed(2) + "px");

  const fragment = document.createDocumentFragment();
  for (let col = 0; col < MOSAIC_COLS; col++) {
    for (let row = 0; row < MOSAIC_ROWS; row++) {
      const cell = document.createElement("span");
      cell.className = "mosaic-cell";
      cell.dataset.col = col;
      cell.dataset.row = row;
      fragment.appendChild(cell);
      mosaicCells.push(cell);
    }
  }
  heroMosaic.appendChild(fragment);
  updateHeroMosaic(currentMosaicProgress);
  ensureMosaicWaveCanvas();
}

if (heroMosaic) {
  if ("ResizeObserver" in window) {
    const mosaicResizeObserver = new ResizeObserver(rebuildHeroMosaic);
    mosaicResizeObserver.observe(heroMosaic);
  } else {
    window.addEventListener("resize", rebuildHeroMosaic, {passive:true});
  }
  rebuildHeroMosaic();
}

function updateHeroMosaic(percent) {
  currentMosaicProgress = Math.max(0, Math.min(100, Number(percent) || 0));
  if (!MOSAIC_COLS) return;
  const filledColumns = currentMosaicProgress / 100 * MOSAIC_COLS;
  mosaicCells.forEach(cell => {
    const col = Number(cell.dataset.col);
    const amount = Math.max(0, Math.min(1, filledColumns - col));
    cell.classList.toggle("is-filled", amount > 0);
    cell.style.setProperty("--fill-opacity", amount > 0 ? String(.35 + amount * .47) : ".45");
  });
}
function ensureMosaicWaveCanvas() {
  if (!heroMosaic) return;
  if (!mosaicWaveCanvas) {
    mosaicWaveCanvas = document.createElement("canvas");
    mosaicWaveCanvas.className = "mosaic-wave-canvas";
    mosaicWaveCanvas.setAttribute("aria-hidden", "true");
    mosaicWaveContext = mosaicWaveCanvas.getContext("2d", { alpha: true });
  }
  if (mosaicWaveCanvas.parentElement !== heroMosaic) heroMosaic.appendChild(mosaicWaveCanvas);
  const width = heroMosaic.clientWidth;
  const height = heroMosaic.clientHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pixelWidth = Math.round(width * dpr);
  const pixelHeight = Math.round(height * dpr);
  if (mosaicWaveCanvas.width !== pixelWidth || mosaicWaveCanvas.height !== pixelHeight) {
    mosaicWaveCanvas.width = pixelWidth;
    mosaicWaveCanvas.height = pixelHeight;
    mosaicWaveCanvas.style.width = width + "px";
    mosaicWaveCanvas.style.height = height + "px";
  }
  mosaicWaveContext.setTransform(dpr, 0, 0, dpr, 0, 0);
  mosaicCellRects = mosaicCells.map(cell => ({
    x: cell.offsetLeft, y: cell.offsetTop,
    width: cell.offsetWidth, height: cell.offsetHeight,
    col: Number(cell.dataset.col), row: Number(cell.dataset.row),
    filled: cell.classList.contains("is-filled")
  }));
}

function mosaicWaveOpacity(progress) {
  const stops = [[0,0],[.18,.92],[.38,.78],[.60,.62],[.78,.30],[1,0]];
  for (let i = 1; i < stops.length; i++) {
    if (progress <= stops[i][0]) {
      const [p0,v0] = stops[i-1], [p1,v1] = stops[i];
      return v0 + (v1-v0) * ((progress-p0)/(p1-p0));
    }
  }
  return 0;
}

function drawMosaicWaves(now) {
  mosaicWaveFrame = 0;
  if (!mosaicWaveContext || !heroMosaic?.isConnected) {
    activeMosaicWaves = [];
    return;
  }
  const ctx = mosaicWaveContext;
  ctx.clearRect(0, 0, heroMosaic.clientWidth, heroMosaic.clientHeight);
  activeMosaicWaves = activeMosaicWaves.filter(wave => now - wave.startedAt < wave.totalDuration);

  for (const wave of activeMosaicWaves) {
    for (const cell of mosaicCellRects) {
      const delay = Math.hypot(cell.col - wave.col, cell.row - wave.row) * 50;
      const elapsed = now - wave.startedAt - delay;
      if (elapsed < 0 || elapsed >= 720) continue;
      const opacity = mosaicWaveOpacity(elapsed / 720) * (cell.filled ? 1 : .42);
      if (opacity <= .005) continue;
      ctx.globalAlpha = opacity;
      ctx.fillStyle = cell.filled ? "#a5b4fc" : "#65718f";
      ctx.fillRect(cell.x, cell.y, cell.width, cell.height);
    }
  }
  ctx.globalAlpha = 1;
  if (activeMosaicWaves.length) mosaicWaveFrame = window.requestAnimationFrame(drawMosaicWaves);
}

function triggerHeroMosaicWave(originCell = null) {
  if (!mosaicCells.length || document.hidden ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const now = performance.now();
  if (now - lastMosaicWaveAt < 300) return;
  lastMosaicWaveAt = now;

  const origin = originCell || mosaicCells[Math.floor(Math.random() * mosaicCells.length)];
  const col = Number(origin.dataset.col), row = Number(origin.dataset.row);
  const maxDelay = Math.max(...mosaicCellRects.map(cell => Math.hypot(cell.col-col, cell.row-row) * 50), 0);
  activeMosaicWaves.push({ col, row, startedAt: now, totalDuration: maxDelay + 720 });
  if (!mosaicWaveFrame) mosaicWaveFrame = window.requestAnimationFrame(drawMosaicWaves);
}
if (heroMosaic) {
  heroMosaic.addEventListener("click", event => {
    const cell = event.target.closest(".mosaic-cell");
    if (!cell || !heroMosaic.contains(cell)) return;
    triggerHeroMosaicWave(cell);
  });
  heroMosaic.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      triggerHeroMosaicWave();
    }
  });
  function startMosaicWaveTimer() {
    if (mosaicWaveTimer !== null || document.hidden ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
        (window.AppModalManager && window.AppModalManager.isOpen())) return;
    mosaicWaveTimer = window.setInterval(() => triggerHeroMosaicWave(), 8500);
  }
  function stopMosaicWaveTimer() {
    if (mosaicWaveTimer === null) return;
    window.clearInterval(mosaicWaveTimer);
    mosaicWaveTimer = null;
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopMosaicWaveTimer();
    else startMosaicWaveTimer();
  });
  if (window.AppModalManager) {
    window.AppModalManager.subscribe(open => {
      if (open) stopMosaicWaveTimer();
      else startMosaicWaveTimer();
    });
  }
  startMosaicWaveTimer();
}
function renderProgress(progress) {
  $("progress-details").setAttribute("aria-busy", "false");
  $("progress-details").classList.remove("loading-shell");
  const stageOrder = getStageOrder();
  const visibleStages = stageOrder.filter(stage => (progress.stages[stage]?.total || 0) > 0);
  $("progress-details").innerHTML = visibleStages.length
    ? visibleStages.map(stage => {
        const p = progress.stages[stage], percent = Math.round(p.verified/p.total*100);
        return '<div class="progress-row"><div class="progress-row-head"><span>'+esc(stageDisplayName(stage))+'</span><span>'+p.verified+' из '+p.total+' <small>· '+percent+'%</small></span></div><div class="mini-track"><i style="width:'+percent+'%"></i></div></div>';
      }).join("")
    : '<div class="empty subject-empty"><strong>Пока нет этапов</strong><span>Этапы прогресса появятся вместе с первыми темами.</span></div>';
  const currentStage = stageOrder.find(stage => {
    const item = progress.stages[stage];
    return item.total > 0 && item.verified < item.total;
  }) || [...stageOrder].reverse().find(stage => (progress.stages[stage]?.total || 0) > 0);
  const current = currentStage ? progress.stages[currentStage] : null;
  const hasTopics = progress.total > 0;
  $("current-stage").textContent = hasTopics ? stageDisplayName(currentStage) : "Пока пусто";
  $("current-stage-count").textContent = hasTopics ? current.verified+" из "+current.total+" проверено" : "Темы ещё не добавлены";
  const subjectTitle = state.currentSubject?.title || "Обучение";
  document.querySelector(".hero-topline .eyebrow").textContent = subjectTitle.toUpperCase();
  document.querySelector(".hero-current-copy > p").textContent = state.currentSubject?.description || "Добавь первую тему, чтобы начать формировать учебный план.";
  const overallPercent = Math.max(0, Math.min(100, Number(progress.percent) || 0));
  $("overall-percent").textContent = overallPercent+"%";
  document.querySelector(".hero").style.setProperty("--progress", overallPercent+"%");
  updateHeroMosaic(overallPercent);
}
let roadmapRefreshRequestId = 0;

async function refresh() {
  const requestId = ++roadmapRefreshRequestId;
  const subjectId = state.subjectId;
  const query = "?subject_id=" + encodeURIComponent(subjectId);
  let topics;
  let progress;

  try {
    [topics, progress] = await Promise.all([
      api("/api/topics" + query),
      api("/api/progress" + query)
    ]);
  } catch (error) {
    // Ignore errors from requests that no longer represent the selected subject.
    if (requestId !== roadmapRefreshRequestId || subjectId !== state.subjectId) return;
    throw error;
  }

  // A newer refresh may have completed while these requests were in flight.
  if (requestId !== roadmapRefreshRequestId || subjectId !== state.subjectId) return;

  state.topics = topics;
  renderTopics();
  renderProgress(progress);
}
function openTopic(id) {
  const t = state.topics.find(x=>x.id===id);
  if (!t) return;
  state.selected = t;
  $("modal-category").textContent = t.stage.toUpperCase()+" / "+t.category.toUpperCase();
  $("modal-title").textContent = t.title;
  $("modal-description").textContent = t.description;
  $("modal-theory").textContent = t.theory;
  $("modal-practice").textContent = t.practice;
  $("modal-acceptance").textContent = t.acceptance;
  $("topic-status").value = t.status;
  $("github-url").value = t.github_url || "";
  $("topic-notes").value = t.notes || "";
  $("save-message").textContent = "";
  AppModalManager.open("topic-dialog");
}
$("save-topic").addEventListener("click", async () => {
  if (!state.selected) return;
  const url = $("github-url").value.trim();
  if (url && !/^https:\/\/(github\.com|raw\.githubusercontent\.com)\//.test(url)) {
    $("save-message").textContent = "Укажи ссылку GitHub.";
    return;
  }
  try {
    await api("/api/topics/"+state.selected.id, {
      method:"PATCH",
      body:JSON.stringify({status:$("topic-status").value,github_url:url,notes:$("topic-notes").value})
    });
    $("save-message").textContent = "Сохранено";
    await refresh();
    window.setTimeout(()=>AppModalManager.close("topic-dialog"),350);
  } catch (error) {
    $("save-message").textContent = error.message;
  }
});
$("stage-filter").addEventListener("change", () => {
  savedUiState.stage = $("stage-filter").value;
  saveUiState();
  renderTopics();
});
$("subject-select").addEventListener("change", async event => {
  state.subjectId = event.target.value;
  state.currentSubject = state.subjects.find(subject => subject.id === state.subjectId) || null;
  updateStageFilterLabels();
  try { localStorage.setItem("devroadmap-subject", state.subjectId); } catch (_) {}
  $("stage-filter").value = "all";
  savedUiState.stage = "all";
  saveUiState();
  try {
    await refresh();
  } catch (error) {
    $("topic-list").innerHTML = '<div class="empty">Не удалось загрузить предмет: '+esc(error.message)+'</div>';
  }
});
async function loadSubjects() {
  state.subjects = await api("/api/subjects");
  const select = $("subject-select");
  select.innerHTML = state.subjects.map(subject => '<option value="'+esc(subject.id)+'">' + esc(subject.title) + '</option>').join("");
  let savedSubjectId = "";
  try { savedSubjectId = localStorage.getItem("devroadmap-subject") || ""; } catch (_) {}
  if (state.subjects.some(subject => subject.id === savedSubjectId)) {
    state.subjectId = savedSubjectId;
  } else if (!state.subjects.some(subject => subject.id === state.subjectId)) {
    state.subjectId = state.subjects.find(subject => subject.id === "english")?.id || state.subjects[0]?.id || "blank";
  }
  select.value = state.subjectId;
  state.currentSubject = state.subjects.find(subject => subject.id === state.subjectId) || null;
  updateStageFilterLabels();
}
const FONT_SETTINGS_KEY = "devroadmap-font-settings";
const FONT_STACKS = {
  mixed: '"Comic Cards", monospace',
  true: '"Comic True Mono", monospace',
  system: 'system-ui, sans-serif'
};
function readFontSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(FONT_SETTINGS_KEY) || "{}");
    return {
      interface: ["mixed", "true", "system"].includes(saved.interface) ? saved.interface : "mixed",
      cards: ["mixed", "true", "system"].includes(saved.cards) ? saved.cards : "mixed",
      scale: Number.isFinite(Number(saved.scale)) && Number(saved.scale) >= 80 && Number(saved.scale) <= 150
        ? Math.round(Number(saved.scale) / 5) * 5
        : 100
    };
  } catch (_) {
    return {interface: "mixed", cards: "mixed", scale: 100};
  }
}
function applyFontSettings(settings, persist = false) {
  const root = document.documentElement;
  const interfaceStack = FONT_STACKS[settings.interface] || FONT_STACKS.mixed;
  const cardsStack = FONT_STACKS[settings.cards] || FONT_STACKS.mixed;
  root.style.setProperty("--font-main", interfaceStack);
  root.style.setProperty("--font-headings", interfaceStack);
  root.style.setProperty("--font-review-card", cardsStack);
  root.style.setProperty("--font-card-list", cardsStack);
  const scale = Number.isFinite(Number(settings.scale)) ? Math.min(150, Math.max(80, Number(settings.scale))) : 100;
  root.style.setProperty("--ui-font-scale", String(scale / 100));
  $("interface-font-select").value = settings.interface;
  $("cards-font-select").value = settings.cards;
  $("font-scale-range").value = String(scale);
  $("font-scale-value").value = scale + "%";
  if (persist) {
    try {
      localStorage.setItem(FONT_SETTINGS_KEY, JSON.stringify(settings));
      $("font-settings-status").textContent = "Сохранено на этом устройстве.";
    } catch (_) {
      $("font-settings-status").textContent = "Браузер не разрешил сохранить настройки.";
    }
  }
}
let fontSettings = readFontSettings();
applyFontSettings(fontSettings);
$("interface-font-select").addEventListener("change", event => {
  fontSettings.interface = event.target.value;
  applyFontSettings(fontSettings, true);
});
$("cards-font-select").addEventListener("change", event => {
  fontSettings.cards = event.target.value;
  applyFontSettings(fontSettings, true);
});
$("font-scale-range").addEventListener("input", event => {
  fontSettings.scale = Number(event.target.value);
  applyFontSettings(fontSettings, true);
});

document.querySelectorAll(".nav-item[data-view]").forEach(button => button.addEventListener("click", () => {
  saveCurrentScroll();
  activateView(button.dataset.view);
}));
function renderFlashcardStats(summary) {
  const container = $("flashcard-stats");
  if (!summary) {
    container.innerHTML = '<div class="flashcard-stats-loading">Статистика пока недоступна</div>';
    return;
  }
  const total = summary.total || 0;
  const mastered = summary.mastered || 0;
  const due = summary.due || 0;
  const learning = summary.learning || 0;
  const percent = total ? Math.round(mastered / total * 100) : 0;
  container.innerHTML =
    '<div class="flashcard-stats-head"><div><span class="eyebrow">ТВОЯ КОЛОДА</span><div class="flashcard-stats-total">'+total+' <span>карточек всего</span></div></div><div class="flashcard-stats-percent"><b>'+percent+'%</b><span>освоено</span></div></div>'+
    '<div class="flashcard-stats-track" role="img" aria-label="Освоено '+percent+' процентов">'+
      '<i class="stats-mastered" style="width:'+(total ? mastered/total*100 : 0)+'%"></i>'+
      '<i class="stats-due" style="width:'+(total ? due/total*100 : 0)+'%"></i>'+
      '<i class="stats-learning" style="width:'+(total ? learning/total*100 : 0)+'%"></i>'+
    '</div>'+
    '<div class="flashcard-stats-grid">'+
      '<div class="flashcard-stat stat-mastered"><span class="stat-dot"></span><div><b>'+mastered+'</b><span>Запомнил</span></div></div>'+
      '<div class="flashcard-stat stat-due"><span class="stat-dot"></span><div><b>'+due+'</b><span>В очереди</span></div></div>'+
      '<div class="flashcard-stat stat-learning"><span class="stat-dot"></span><div><b>'+learning+'</b><span>В процессе</span></div></div>'+
    '</div>'+
    '<div class="flashcard-stats-foot">Новых: <b>'+ (summary.new || 0) +'</b> · Сегодня повторено: <b>'+ (summary.reviewed_today || 0) +'</b></div>';
}
function renderFlashcardManager() {
  if (!state.flashcardsLoaded) return;
  renderFlashcardStats(state.cardSummary);
  const list = $("flashcard-manager-list");
  list.classList.toggle("collection-view", state.cardView === "collection");
  list.classList.toggle("list-view", state.cardView === "list");
  document.querySelectorAll("[data-card-view]").forEach(button => {
    const active = button.dataset.cardView === state.cardView;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  if (!state.flashcards.length) {
    list.innerHTML = '<div class="empty">Пока нет карточек. Создай первую — она появится в повторении.</div>';
  } else {
    const difficultyLabels = {very_easy:"Очень лёгкая",easy:"Лёгкая",medium:"Средняя",hard:"Сложная",very_hard:"Очень сложная"};
    const rarityLabels = {common:"Обычная",uncommon:"Необычная",rare:"Редкая",epic:"Эпическая",legendary:"Легендарная",mythic:"Мифическая"};
    list.innerHTML = state.flashcards.map(card => {
      const details = [card.category, card.stage, card.topic_title].filter(Boolean).map(esc).join(" · ");
      const difficulty = card.difficulty || "";
      const rarity = card.rarity || "common";
      const badges = (difficulty ? '<span class="difficulty-badge difficulty-'+difficulty+'">'+difficultyLabels[difficulty]+'</span>' : '') + '<span class="rarity-badge rarity-'+rarity+'">'+rarityLabels[rarity]+'</span>';
      const actions = '<div class="flashcard-manager-actions"><button type="button" data-zoom-card="'+card.id+'" aria-label="Увеличить карточку" title="Увеличить карточку">⤢</button><button type="button" data-edit-card="'+card.id+'" aria-label="Редактировать" title="Редактировать">✎</button><button type="button" data-delete-card="'+card.id+'" aria-label="Удалить" title="Удалить">×</button></div>';
      const questionMarkup = card.question_is_html ? card.question : esc(card.question);
      if (state.cardView === "collection") {
        return '<article class="collection-card rarity-surface-'+rarity+'" data-open-card="'+card.id+'" tabindex="0" role="button" aria-label="Открыть карточку"><div class="collection-card-top"><span class="collection-card-category">'+esc(card.category || "Общее")+'</span><span class="collection-card-rarity">'+rarityLabels[rarity]+'</span></div><div class="collection-card-content"><div class="collection-card-symbol">'+({common:"◇",uncommon:"✧",rare:"✦",epic:"✺",legendary:"✹",mythic:"✷"}[rarity])+'</div><div class="collection-card-question">'+questionMarkup+'</div><p>'+esc(details || "Без категории")+'</p></div><div class="collection-card-bottom"><div class="collection-card-badges">'+badges+'</div>'+actions+'</div></article>';
      }
      return '<article class="flashcard-manager-item" data-open-card="'+card.id+'"><div class="flashcard-manager-copy"><b>'+questionMarkup+'</b></div>'+actions+'</article>';
    }).join("");
  }
  const topicSelect = $("flashcard-topic");
  const selectedTopic = topicSelect.value;
  topicSelect.innerHTML = '<option value="">Без привязки</option>' + state.topics.map(topic =>
    '<option value="'+topic.id+'">'+esc(topic.stage+" · "+topic.title)+'</option>'
  ).join("");
  topicSelect.value = selectedTopic;
}

$("export-flashcards").addEventListener("click", async () => {
  const button = $("export-flashcards");
  const status = $("flashcard-transfer-status");
  button.disabled = true;
  status.textContent = "Подготавливаем экспорт…";
  try {
    const response = await fetch("/api/flashcards/export/anki");
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.detail || "Не удалось экспортировать колоду Anki");
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "devroadmap-anki.apkg";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = "Колода Anki (.apkg) готова. Импортируй её в Anki.";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

$("clear-flashcards").addEventListener("click", async () => {
  if (!state.flashcards.length) {
    $("flashcard-transfer-status").textContent = "Коллекция уже пуста.";
    return;
  }
  const firstConfirmation = window.confirm(
    "Ты собираешься удалить ВСЕ карточки (" + state.flashcards.length + "). Это действие нельзя отменить. Продолжить?"
  );
  if (!firstConfirmation) return;
  const secondConfirmation = window.confirm(
    "Последнее предупреждение! Удалить все карточки и историю их повторений без возможности восстановления?"
  );
  if (!secondConfirmation) return;

  const button = $("clear-flashcards");
  const status = $("flashcard-transfer-status");
  button.disabled = true;
  status.textContent = "Удаляем карточки…";
  try {
    const response = await fetch("/api/flashcards/all", {method:"DELETE"});
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.detail || "Не удалось очистить коллекцию");
    await refreshFlashcards();

    status.textContent = "Коллекция очищена. Удалено карточек: " + result.deleted + ".";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

const flashcardAddDialog = $("flashcard-add-dialog");
const flashcardInsertionHistory = [];
const flashcardInsertionCounter = $("flashcard-insert-counter");
const flashcardUndoButton = $("flashcard-undo-insert");

function updateFlashcardInsertionControls() {
  const count = flashcardInsertionHistory.length;
  const form = count % 10 === 1 && count % 100 !== 11 ? "раз" : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14) ? "раза" : "раз";
  flashcardInsertionCounter.textContent = `Добавлено ${count} ${form} · можно отменять по одной`;
  flashcardUndoButton.disabled = flashcardInsertionHistory.length === 0 || flashcardUndoButton.dataset.busy === "true";
}

function recordFlashcardInsertion(ids) {
  const uniqueIds = [...new Set(ids.map(Number).filter(Number.isFinite))];
  if (!uniqueIds.length) return;
  flashcardInsertionHistory.push(uniqueIds);
  updateFlashcardInsertionControls();
}

function getNewFlashcardIds(previousIds) {
  return (state.flashcards || []).filter(card => !previousIds.has(Number(card.id))).map(card => Number(card.id));
}

flashcardUndoButton.addEventListener("click", async () => {
  const latestInsertion = flashcardInsertionHistory[flashcardInsertionHistory.length - 1];
  if (!latestInsertion?.length || flashcardUndoButton.dataset.busy === "true") return;
  flashcardUndoButton.dataset.busy = "true";
  updateFlashcardInsertionControls();
  const status = $("flashcard-transfer-status");
  const remainingIds = [];
  let removed = 0;
  try {
    for (const id of latestInsertion) {
      try {
        await api("/api/flashcards/" + id, {method:"DELETE"});
        removed++;
      } catch (error) {
        if (!String(error.message).includes("не найдена")) remainingIds.push(id);
      }
    }
    if (remainingIds.length) {
      flashcardInsertionHistory[flashcardInsertionHistory.length - 1] = remainingIds;
      status.textContent = "Удалено " + removed + ". Не удалось отменить " + remainingIds.length + " карточек.";
    } else {
      flashcardInsertionHistory.pop();
      status.textContent = "Последняя вставка отменена. Удалено карточек: " + removed + ".";
    }
    await refreshFlashcards();
  } catch (error) {
    status.textContent = "Ошибка отмены: " + error.message;
  } finally {
    flashcardUndoButton.dataset.busy = "false";
    updateFlashcardInsertionControls();
  }
});

$("add-flashcard").addEventListener("click", () => AppModalManager.open(flashcardAddDialog));
$("flashcard-choose-file").addEventListener("click", () => $("import-flashcards-file").click());
$("flashcard-create-manually").addEventListener("click", () => {
  AppModalManager.close(flashcardAddDialog);
  openFlashcardEditor();
});
$("import-flashcards-file").addEventListener("change", async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  const extension = file.name.split(".").pop().toLowerCase();
  const isApkg = extension === "apkg";
  const button = $("add-flashcard");
  const status = $("flashcard-transfer-status");
  const progress = $("flashcard-upload-progress");
  if (!isApkg && !["txt", "tsv"].includes(extension)) {
    status.textContent = "Неподдерживаемый формат. Выбери .apkg, .tsv или .txt.";
    event.target.value = "";
    return;
  }
  const previousCardIds = new Set((state.flashcards || []).map(card => Number(card.id)));
  button.disabled = true;
  progress.hidden = !isApkg;
  progress.value = 0;
  try {
    let result;
    if (isApkg) {
      if (file.size > 200 * 1024 * 1024) throw new Error("Размер APKG не должен превышать 200 МБ.");
      status.textContent = "Подготавливаем загрузку…";
      let response = await fetch("/api/flashcards/import/apkg/uploads?filename=" +
        encodeURIComponent(file.name) + "&size=" + file.size, {method:"POST"});
      let payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || "Не удалось начать загрузку");
      const uploadId = payload.upload_id;
      const chunkSize = payload.chunk_size || 5 * 1024 * 1024;
      for (let offset = 0; offset < file.size; offset += chunkSize) {
        const chunk = file.slice(offset, Math.min(offset + chunkSize, file.size));
        response = await fetch("/api/flashcards/import/apkg/uploads/" + uploadId + "/chunks", {
          method: "POST",
          headers: {"Content-Type": "application/octet-stream"},
          body: chunk
        });
        payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.detail || "Ошибка загрузки части файла");
        progress.value = Math.round(payload.received_size / file.size * 100);
        status.textContent = "Загружаем архив Anki… " + progress.value + "%";
      }
      response = await fetch("/api/flashcards/import/apkg/uploads/" + uploadId + "/complete", {method:"POST"});
      payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || "Не удалось запустить импорт");
      progress.hidden = true;
      status.textContent = "Архив загружен. Импорт выполняется в фоне…";
      while (true) {
        await new Promise(resolve => window.setTimeout(resolve, 1000));
        response = await fetch("/api/flashcards/import/apkg/uploads/" + uploadId);
        payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.detail || "Не удалось получить состояние импорта");
        if (payload.state === "processing" && payload.total > 0) {
          const percent = Math.round(payload.processed / payload.total * 100);
          status.textContent = "Обработка карточек: " + percent + "% (" + payload.processed + " из " + payload.total + "). Добавлено: " + (payload.created || 0) + ", обновлено: " + (payload.updated || 0) + ", пропущено: " + (payload.skipped || 0) + ".";
        } else {
          status.textContent = payload.message || "Импорт выполняется…";
        }
        if (payload.state === "completed") { result = payload.result; break; }
        if (payload.state === "failed") throw new Error(payload.message || "Ошибка импорта");
      }
    } else {
      status.textContent = "Импортируем текстовые карточки…";
      const content = await file.text();
      response = await fetch("/api/flashcards/import/anki", {
        method: "POST",
        headers: {"Content-Type": "text/plain; charset=utf-8"},
        body: content
      });
      result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.detail || "Не удалось импортировать файл");
    }
    await refreshFlashcards();
    recordFlashcardInsertion(getNewFlashcardIds(previousCardIds));

    status.textContent = "Импорт завершён: добавлено " + result.created +
      ", обновлено " + result.updated + ", пропущено " + result.skipped + ".";
    if (isApkg) status.textContent += " Аудиофайлов: " + (result.audio_files || 0) + ", изображений: " + (result.image_files || 0) + ".";
    if (result.errors?.length) status.textContent += " " + result.errors.slice(0, 3).join(" · ");
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
    progress.hidden = true;
    event.target.value = "";
  }
});

function openFlashcardEditor(card = null) {
  state.editingCardId = card ? card.id : null;
  $("flashcard-editor-kicker").textContent = card ? "РЕДАКТИРОВАНИЕ" : "НОВАЯ КАРТОЧКА";
  $("flashcard-editor-title").textContent = card ? "Изменить карточку" : "Добавить карточку";
  $("flashcard-question").value = card?.question || "";
  $("flashcard-answer").value = card?.answer || "";
  $("flashcard-example").value = card?.example || "";
  $("flashcard-category").value = card?.category || "Общее";
  $("flashcard-difficulty").value = card?.difficulty || "";
  $("flashcard-rarity").value = card?.rarity || "";
  $("flashcard-rarity-field").hidden = !card;
  const stageSelect = $("flashcard-stage");
  stageSelect.replaceChildren(new Option("Не указан", ""));
  [...(state.currentSubject?.stages || [])]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .forEach(stage => stageSelect.add(new Option(stage.title || stage.id, stage.id)));
  if (card?.stage && ![...stageSelect.options].some(option => option.value === card.stage)) {
    stageSelect.add(new Option(card.stage, card.stage));
  }
  stageSelect.value = card?.stage || "";
  $("flashcard-topic").value = card?.topic_id ? String(card.topic_id) : "";
  $("flashcard-editor-message").textContent = "";
  AppModalManager.open("flashcard-editor");
}


function parseQuickPastedFlashcards(text) {
  return String(text || "").split(/\r?\n/).map(line => {
    const value = line.trim().replace(/^[-*•]\s+/, "").replace(/^\x60{3}.*$/g, "").trim();
    if (!value || /^\x60{3}/.test(value)) return null;
    const separator = value.indexOf(":");
    if (separator <= 0) return null;
    const question = value.slice(0, separator).trim().replace(/^\x60+|\x60+$/g, "");
    const answer = value.slice(separator + 1).trim().replace(/^\x60+|\x60+$/g, "");
    return question && answer ? { question, answer } : null;
  }).filter(Boolean);
}

const flashcardDropzone = $("flashcard-dropzone");
flashcardDropzone.addEventListener("pointerenter", () => flashcardDropzone.classList.add("is-paste-ready"));
flashcardDropzone.addEventListener("pointerleave", () => flashcardDropzone.classList.remove("is-paste-ready"));
flashcardDropzone.addEventListener("dragover", event => { event.preventDefault(); flashcardDropzone.classList.add("is-dragover"); });
flashcardDropzone.addEventListener("dragleave", event => { if (!flashcardDropzone.contains(event.relatedTarget)) flashcardDropzone.classList.remove("is-dragover"); });
flashcardDropzone.addEventListener("drop", event => {
  event.preventDefault(); flashcardDropzone.classList.remove("is-dragover");
  const file = event.dataTransfer?.files?.[0]; if (!file) return;
  const transfer = new DataTransfer(); transfer.items.add(file);
  $("import-flashcards-file").files = transfer.files;
  $("import-flashcards-file").dispatchEvent(new Event("change", { bubbles: true }));
});
// Detect the shortcut independently from the paste event so the UI can show where it stops.
window.addEventListener("keydown", event => {
  if (!(event.ctrlKey || event.metaKey) || event.code !== "KeyV") return;
  const dialog = $("flashcard-add-dialog");
  if (!dialog?.open || !flashcardDropzone?.classList.contains("is-paste-ready")) return;
  $("flashcard-transfer-status").textContent = "Сочетание Ctrl+V получено. Читаю буфер…";
}, true);

// Capture paste before other page handlers; the dropzone itself remains hover-only and non-clickable.
window.addEventListener("paste", async event => {
  const dialog = $("flashcard-add-dialog");
  const dropzone = flashcardDropzone;
  const pasteTargetActive = dropzone?.classList.contains("is-paste-ready");
  if (!dialog?.open || !pasteTargetActive) return;
  const status = $("flashcard-transfer-status");
  status.textContent = "Событие вставки получено. Проверяю содержимое буфера…";
  const files = event.clipboardData?.files;
  if (files?.length) {
    status.textContent = "Файл из буфера получен. Начинаю импорт…";
    const transfer = new DataTransfer(); transfer.items.add(files[0]);
    $("import-flashcards-file").files = transfer.files;
    $("import-flashcards-file").dispatchEvent(new Event("change", { bubbles: true }));
    event.preventDefault(); return;
  }
  const pastedText = event.clipboardData?.getData("text/plain") || "";
  const cards = parseQuickPastedFlashcards(pastedText);
  if (!pastedText.trim()) {
    status.textContent = "Событие вставки сработало, но буфер пуст или браузер не передал его содержимое.";
    return;
  }
  if (!cards.length) {
    status.textContent = "Текст получен, но карточки не распознаны. Используй формат «вопрос: ответ», по одной карточке на строку.";
    return;
  }
  event.preventDefault();
  const button = $("add-flashcard");
  button.disabled = true; status.textContent = "Текст распознан: " + cards.length + " карточек. Добавляю…";
  let added = 0;
  const insertedIds = [];
  try {
    for (const card of cards) {
      const createdCard = await api("/api/flashcards", { method: "POST", body: JSON.stringify({ question: card.question, answer: card.answer, example: "", category: "Общее", difficulty: null, rarity: null, stage: null, topic_id: null }) });
      if (createdCard?.id != null) insertedIds.push(Number(createdCard.id));
      added++;
    }
    await refreshFlashcards();
    recordFlashcardInsertion(insertedIds);
    status.textContent = "Готово! Добавлено карточек: " + added + ".";
  } catch (error) {
    recordFlashcardInsertion(insertedIds);
    status.textContent = "Добавлено " + added + " из " + cards.length + ". Ошибка: " + error.message;
  }
  finally { button.disabled = false; }
});
document.querySelectorAll("[data-card-view]").forEach(button => button.addEventListener("click", () => {
  const nextView = button.dataset.cardView;
  if (nextView === state.cardView) return;
  state.cardView = nextView;
  renderFlashcardManager();
}));
$("save-flashcard").addEventListener("click", async () => {
  const question = $("flashcard-question").value.trim();
  const answer = $("flashcard-answer").value.trim();
  if (!question || !answer) {
    $("flashcard-editor-message").textContent = "Заполни вопрос и ответ.";
    return;
  }
  const payload = {
    question, answer,
    example: $("flashcard-example").value.trim(),
    category: $("flashcard-category").value.trim() || "Общее",
    difficulty: $("flashcard-difficulty").value || null,
    rarity: $("flashcard-rarity").value || null,
    stage: $("flashcard-stage").value || null,
    topic_id: $("flashcard-topic").value ? Number($("flashcard-topic").value) : null
  };
  const saveButton = $("save-flashcard");
  saveButton.disabled = true;
  try {
    const path = state.editingCardId
      ? "/api/flashcards/"+state.editingCardId
      : "/api/flashcards";
    await api(path, {method: state.editingCardId ? "PATCH" : "POST", body: JSON.stringify(payload)});
    await refreshFlashcards();

    AppModalManager.close("flashcard-editor");
  } catch (error) {
    $("flashcard-editor-message").textContent = error.message;
  } finally {
    saveButton.disabled = false;
  }
});
let cardZoomCooldownUntil = 0;
function openCardZoom(card) {
  const dialog = $("card-zoom-dialog");
  if (dialog.open || Date.now() < cardZoomCooldownUntil) return;
  $("card-zoom-title").textContent = card.category || "Карточка";
  $("card-zoom-question").innerHTML = card.question_is_html ? card.question : esc(card.question);
  $("card-zoom-answer").innerHTML = card.answer_is_html ? card.answer : esc(card.answer);
  AppModalManager.open(dialog);
}
const cardZoomDialog = $("card-zoom-dialog");
cardZoomDialog.addEventListener("close", () => {
  cardZoomCooldownUntil = Date.now() + 300;
});
cardZoomDialog.addEventListener("click", event => {
  // Keep dialog clicks away from delegated card-opening handlers outside it.
  event.stopPropagation();

  const image = event.target.closest(".card-zoom-content img");
  if (image) {
    event.preventDefault();
    openImageZoom(image.getAttribute("src"), image.getAttribute("alt") || "");
    return;
  }

  // A click on the native dialog backdrop is retargeted to the dialog itself.
  if (event.target === cardZoomDialog && cardZoomDialog.open) AppModalManager.close(cardZoomDialog);
});
function openImageZoom(src, alt = "") {
  if (!src || !src.startsWith("/anki-media/")) return;
  const preview = $("image-zoom-src");
  preview.src = src;
  preview.alt = alt;
  preview.classList.remove("image-zoom-natural");
  preview.title = "Нажми, чтобы закрыть";
  AppModalManager.open("image-zoom-dialog");
}
$("image-zoom-src").addEventListener("click", () => {
  AppModalManager.close("image-zoom-dialog");
});
const imageZoomDialog = $("image-zoom-dialog");
imageZoomDialog.addEventListener("click", event => {
  if (event.target === imageZoomDialog) AppModalManager.close(imageZoomDialog);
});
document.addEventListener("click", event => {
  const image = event.target.closest("#review-card img");
  if (image) {
    event.preventDefault();
    event.stopPropagation();
    openImageZoom(image.getAttribute("src"), image.getAttribute("alt") || "");
  }
});
$("flashcard-manager-list").addEventListener("keydown", event => {
  if ((event.key === "Enter" || event.key === " ") && event.target.matches("[data-open-card]")) {
    event.preventDefault();
    const card = state.flashcards.find(item => item.id === Number(event.target.dataset.openCard));
    if (card) openCardZoom(card);
  }
});
$("flashcard-manager-list").addEventListener("click", async event => {
  const editButton = event.target.closest("[data-edit-card]");
  const deleteButton = event.target.closest("[data-delete-card]");
  const zoomButton = event.target.closest("[data-zoom-card]");
  const openButton = event.target.closest("[data-open-card]");
  if (zoomButton) {
    const card = state.flashcards.find(item => item.id === Number(zoomButton.dataset.zoomCard));
    if (card) openCardZoom(card);
    return;
  }
  if (openButton && !editButton && !deleteButton && !zoomButton) {
    const card = state.flashcards.find(item => item.id === Number(openButton.dataset.openCard));
    if (card) openCardZoom(card);
    return;
  }
  if (editButton) {
    const card = state.flashcards.find(item => item.id === Number(editButton.dataset.editCard));
    if (card) openFlashcardEditor(card);
  }
  if (deleteButton) {
    const id = Number(deleteButton.dataset.deleteCard);
    if (!window.confirm("Удалить эту карточку и историю её повторений?")) return;
    try {
      await api("/api/flashcards/"+id, {method:"DELETE"});
      if (state.currentCard?.id === id) state.currentCard = null;
      await refreshFlashcards();

    } catch (error) {
      $("flashcard-manager-list").insertAdjacentHTML("afterbegin", '<p class="empty">'+esc(error.message)+'</p>');
    }
  }
});

function openFlashcardPanel() {
  $("flashcard-panel").classList.remove("hidden");
  ensureFlashcardsLoaded().catch(() => {});
}
function handleFlashcardLoadError(error) {
  console.error("Не удалось загрузить карточки:", error);
  state.flashcardsLoaded = false;
  $("flashcard-stats").setAttribute("aria-busy", "false");
  $("flashcard-manager-list").setAttribute("aria-busy", "false");
  $("flashcard-stats").classList.remove("loading-shell");
  $("flashcard-manager-list").classList.remove("loading-shell");
  $("flashcard-stats").innerHTML = '<div class="flashcard-stats-loading">Не удалось загрузить статистику</div>';
  $("flashcard-manager-list").innerHTML = '<div class="empty">Не удалось загрузить карточки: '+esc(error.message)+'</div>';
  $("flashcard-transfer-status").textContent = "Не удалось загрузить карточки: " + error.message;
}
function ensureFlashcardsLoaded() {
  if (state.flashcardsLoaded) return Promise.resolve();
  if (!flashcardsLoadPromise) {
    flashcardsLoadPromise = refreshFlashcards()
      .catch(error => { handleFlashcardLoadError(error); throw error; })
      .finally(() => { flashcardsLoadPromise = null; });
  }
  return flashcardsLoadPromise;
}
function closeFlashcardPanel() {
  $("flashcard-panel").classList.add("hidden");
}

function renderFlashcardLauncherStats(summary = state.cardSummary) {
  if (!summary) return;
  $("flashcard-due-count").textContent = state.dueCards.length;
  $("flashcard-study-count").textContent = Math.max(0, (summary.total ?? 0) - (summary.mastered ?? 0));
  $("flashcard-mastered-count").textContent = summary.mastered ?? 0;
}

function flashcardSessionUrl() {
  const now = new Date();
  const localDate = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0")
  ].join("-");
  return "/api/flashcards/session?local_date=" + localDate
    + "&utc_offset_minutes=" + (-now.getTimezoneOffset());
}

async function refreshFlashcards() {
  const [cards, session, summary] = await Promise.all([
    api("/api/flashcards"),
    api(flashcardSessionUrl()),
    api("/api/flashcards/summary")
  ]);
  state.flashcards = cards;
  state.dueCards = session.cards || [];
  state.cardSummary = summary;
  state.sessionExpiresAt = session.expires_at ? new Date(session.expires_at).getTime() : null;
  state.sessionNextDue = session.active ? null : (session.next_session_at ? new Date(session.next_session_at).getTime() : null);
  state.flashcardsLoaded = true;
  $("flashcard-stats").setAttribute("aria-busy", "false");
  $("flashcard-manager-list").setAttribute("aria-busy", "false");
  $("flashcard-stats").classList.remove("loading-shell");
  $("flashcard-manager-list").classList.remove("loading-shell");
  renderFlashcardManager();
  renderFlashcardLauncherStats(summary);
  if (!state.currentCard || !state.dueCards.some(card=>card.id===state.currentCard.id)) {
    state.currentCard = state.dueCards[0] || null;
    state.answerShown = false;
  } else {
    state.currentCard = state.dueCards.find(card=>card.id===state.currentCard.id);
  }
  renderReviewCard();
}
function formatTimeUntilNextCard() {
  const now = Date.now();
  const nextDue = state.sessionNextDue;

  if (!nextDue) return "Следующая карточка появится позже";
  const seconds = Math.max(1, Math.ceil((nextDue - now) / 1000));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;

  if (days > 0) return `Следующие карточки через ${days} дн. ${hours} ч.`;
  if (hours > 0) return `Следующие карточки через ${hours} ч. ${minutes} мин.`;
  if (minutes > 0) return `Следующие карточки через ${minutes} мин. ${remainingSeconds} сек.`;
  return `Следующие карточки через ${remainingSeconds} сек.`;
}

function applyReviewTextScale(element, kind) {
  const length = (element.textContent || "").replace(/\s+/g, " ").trim().length;
  const size = kind === "question"
    ? (length < 55 ? "large" : length < 130 ? "medium" : "small")
    : (length < 90 ? "large" : length < 280 ? "medium" : "small");
  element.classList.remove("review-text-large", "review-text-medium", "review-text-small");
  element.classList.add("review-text-" + size);
}

function renderReviewCard() {
  const card = state.currentCard;
  const cardElement = $("review-card");
  const sideContent = $("review-side-content-inner");

  $("review-ratings").querySelectorAll("[data-rating]").forEach(button => {
    button.disabled = false;
  });
  $("show-review-answer").classList.toggle("hidden", !card || state.answerShown);
  $("review-ratings").classList.toggle("hidden", !card || !state.answerShown);
  $("review-category").textContent = card?.category || "Общее";
  $("review-rarity").textContent = "";
  cardElement.querySelector(".review-card-top").classList.toggle("hidden", !card);
  $("review-symbol").classList.toggle("hidden", !card);
  $("review-difficulty").classList.toggle("hidden", !card || !card.difficulty);

  cardElement.classList.remove("rarity-surface-common","rarity-surface-uncommon","rarity-surface-rare","rarity-surface-epic","rarity-surface-legendary","rarity-surface-mythic");
  const panel = $("flashcard-panel");
  panel.classList.remove("rarity-surface-common","rarity-surface-uncommon","rarity-surface-rare","rarity-surface-epic","rarity-surface-legendary","rarity-surface-mythic");
  sideContent.querySelectorAll("audio").forEach(audio => {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  });
  sideContent.replaceChildren();

  if (!card) {
    $("review-rarity").textContent = "";
    $("review-symbol").textContent = "◇";
    const placeholder = document.createElement("div");
    placeholder.id = "review-question";
    placeholder.textContent = state.flashcards.length ? formatTimeUntilNextCard() : "Пока нет карточек";
    sideContent.appendChild(placeholder);
    return;
  }

  const difficultyLabels = {very_easy:"Очень лёгкая",easy:"Лёгкая",medium:"Средняя",hard:"Сложная",very_hard:"Очень сложная"};
  const rarityLabels = {common:"Обычная",uncommon:"Необычная",rare:"Редкая",epic:"Эпическая",legendary:"Легендарная",mythic:"Мифическая"};
  const difficulty = card.difficulty || "";
  const rarity = card.rarity || "common";
  cardElement.classList.add("rarity-surface-"+rarity);
  panel.classList.add("rarity-surface-"+rarity);
  $("review-rarity").className = "rarity-badge rarity-"+rarity;
  $("review-rarity").textContent = rarityLabels[rarity];
  $("review-symbol").textContent = ({common:"◇",uncommon:"✧",rare:"✦",epic:"✺",legendary:"✹",mythic:"✷"})[rarity];

  if (difficulty) {
    $("review-difficulty").className = "review-difficulty difficulty-"+difficulty;
    $("review-difficulty").textContent = difficultyLabels[difficulty];
  }

  const formatAudioTime = seconds => {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
    return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
  };

  const renderAudio = (container, urls) => {
    container.classList.toggle("hidden", !(urls || []).length);
    for (const [index, url] of (urls || []).entries()) {
      const player = document.createElement("div");
      player.className = "review-audio-player";

      const audio = document.createElement("audio");
      audio.preload = "metadata";
      audio.src = url;
      audio.setAttribute("aria-label", "Аудио из Anki");

      const playButton = document.createElement("button");
      playButton.type = "button";
      playButton.className = "audio-play-button";
      playButton.setAttribute("aria-label", "Воспроизвести аудио");

      const timeline = document.createElement("input");
      timeline.type = "range";
      timeline.className = "audio-timeline";
      timeline.min = "0";
      timeline.max = "1000";
      timeline.value = "0";
      timeline.setAttribute("aria-label", "Позиция аудио");

      const currentTime = document.createElement("span");
      currentTime.className = "audio-time";
      currentTime.textContent = "0:00";
      const duration = document.createElement("span");
      duration.className = "audio-time audio-duration";
      duration.textContent = "0:00";

      const time = document.createElement("div");
      time.className = "audio-time-row";
      time.append(currentTime, duration);
      const track = document.createElement("div");
      track.className = "audio-track";
      track.append(timeline, time);
      player.append(playButton, track, audio);

      if ((urls || []).length > 1) {
        const number = document.createElement("span");
        number.className = "audio-track-number";
        number.textContent = String(index + 1);
        player.prepend(number);
      }
      container.appendChild(player);

      const syncProgress = () => {
        const total = audio.duration;
        const progress = Number.isFinite(total) && total > 0 ? audio.currentTime / total : 0;
        timeline.value = String(Math.round(progress * 1000));
        const percent = (progress * 100).toFixed(2) + "%";
        timeline.style.background = `linear-gradient(to right,var(--rarity-ink,#586bd6) 0%,var(--rarity-ink,#586bd6) ${percent},#dfe3ec ${percent},#dfe3ec 100%)`;
        currentTime.textContent = formatAudioTime(audio.currentTime);
        duration.textContent = formatAudioTime(total);
      };
      const syncPlayButton = () => {
        const playing = !audio.paused && !audio.ended;
        playButton.setAttribute("aria-label", playing ? "Приостановить аудио" : "Воспроизвести аудио");
        player.classList.toggle("is-playing", playing);
      };

      playButton.addEventListener("click", async () => {
        if (audio.paused) {
          try { await audio.play(); } catch { syncPlayButton(); }
        } else {
          audio.pause();
        }
      });
      timeline.addEventListener("input", () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          audio.currentTime = (Number(timeline.value) / 1000) * audio.duration;
          syncProgress();
        }
      });
      audio.addEventListener("loadedmetadata", syncProgress);
      audio.addEventListener("durationchange", syncProgress);
      audio.addEventListener("timeupdate", syncProgress);
      audio.addEventListener("play", syncPlayButton);
      audio.addEventListener("pause", syncPlayButton);
      audio.addEventListener("ended", () => { syncPlayButton(); syncProgress(); });
      audio.addEventListener("error", () => player.classList.add("has-error"));
    }
  };

  const renderImageCarousel = source => {
    const images = [...source.querySelectorAll("img")];
    if (!images.length) return;

    const gallery = document.createElement("div");
    gallery.className = "review-image-gallery";
    const viewport = document.createElement("div");
    viewport.className = "review-image-viewport";
    const controls = document.createElement("div");
    controls.className = "review-image-controls";
    const previous = document.createElement("button");
    previous.type = "button";
    previous.className = "review-image-arrow";
    previous.textContent = "‹";
    previous.setAttribute("aria-label", "Предыдущее изображение");
    const counter = document.createElement("span");
    counter.className = "review-image-counter";
    const next = document.createElement("button");
    next.type = "button";
    next.className = "review-image-arrow";
    next.textContent = "›";
    next.setAttribute("aria-label", "Следующее изображение");

    // Anki templates often leave indentation/newline-only text nodes around images.
    // The question uses pre-wrap, so those nodes otherwise become visible blank space.
    const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT);
    const whitespaceNodes = [];
    while (walker.nextNode()) {
      if (!walker.currentNode.nodeValue.trim()) whitespaceNodes.push(walker.currentNode);
    }
    whitespaceNodes.forEach(node => node.remove());

    images.forEach(image => {
      image.removeAttribute("loading");
      viewport.appendChild(image);
    });
    // Remove empty wrappers left where images were embedded in the text.
    source.querySelectorAll("p, div, span").forEach(node => {
      if (!node.textContent.trim() && !node.querySelector("img, audio, video")) node.remove();
    });

    let activeIndex = 0;
    const showImage = index => {
      activeIndex = (index + images.length) % images.length;
      images.forEach((image, imageIndex) => {
        image.classList.toggle("is-active", imageIndex === activeIndex);
        image.setAttribute("aria-hidden", imageIndex === activeIndex ? "false" : "true");
      });
      counter.textContent = `${activeIndex + 1} / ${images.length}`;
      previous.disabled = images.length < 2;
      next.disabled = images.length < 2;
      controls.classList.toggle("hidden", images.length < 2);
    };
    previous.addEventListener("click", () => showImage(activeIndex - 1));
    next.addEventListener("click", () => showImage(activeIndex + 1));
    controls.append(previous, counter, next);
    gallery.append(viewport, controls);
    source.appendChild(gallery);
    showImage(0);
  };

  if (!state.answerShown) {
    const body = document.createElement("div");
    body.className = "review-side-body";
    const question = document.createElement("div");
    question.id = "review-question";
    question.innerHTML = card.question_is_html ? card.question : esc(card.question);
    body.appendChild(question);
    applyReviewTextScale(question, "question");
    renderImageCarousel(question);
    sideContent.appendChild(body);

    const audio = document.createElement("div");
    audio.id = "review-audio";
    audio.className = "review-audio";
    sideContent.appendChild(audio);
    renderAudio(audio, card.media_front_urls);
    return;
  }

  const answer = document.createElement("div");
  answer.id = "review-answer";
  answer.className = "review-side-body review-answer";
  const answerText = document.createElement("div");
  answerText.id = "review-answer-text";
  answerText.innerHTML = card.answer_is_html ? card.answer : esc(card.answer);
  answer.appendChild(answerText);
  applyReviewTextScale(answerText, "answer");
  renderImageCarousel(answerText);

  if (card.example) {
    const example = document.createElement("div");
    example.id = "review-example";
    example.className = "review-example";
    example.textContent = card.example;
    answer.appendChild(example);
  }
  sideContent.appendChild(answer);

  const audio = document.createElement("div");
  audio.id = "review-audio";
  audio.className = "review-audio";
  sideContent.appendChild(audio);
  renderAudio(audio, card.media_back_urls);
}



$("flashcard-launcher").addEventListener("click",()=> {
  if ($("flashcard-panel").classList.contains("hidden")) openFlashcardPanel();
  else closeFlashcardPanel();
});
$("close-flashcards").addEventListener("click",closeFlashcardPanel);
$("show-review-answer").addEventListener("click",()=>{
  state.answerShown = true;
  state.ratingLockedUntil = Date.now() + 700;
  const revealedCardId = state.currentCard?.id;
  renderReviewCard();

  const ratingButtons = $("review-ratings").querySelectorAll("[data-rating]");
  ratingButtons.forEach(button => button.disabled = true);
  window.setTimeout(() => {
    if (!state.answerShown || state.currentCard?.id !== revealedCardId) return;
    ratingButtons.forEach(button => button.disabled = false);
  }, 700);
});
function createForgottenCardModal() {
  const source = $("review-card");
  if (!source || !state.currentCard) return null;

  const previousOverflow = document.body.style.overflow;
  const previousScrollY = window.scrollY;
  const modal = document.createElement("div");
  modal.className = "forgotten-card-modal";
  modal.id = "flashcard-panel";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", "Карточка после ответа «Забыл»");

  // One shared card shell: border, background, shadow and dimensions never split.
  const cardShell = document.createElement("div");
  cardShell.className = "review-card forgotten-card-modal-card";
  const flip = document.createElement("div");
  flip.className = "forgotten-card-flip";
  const flipInner = document.createElement("div");
  flipInner.className = "forgotten-card-flip-inner";

  const makeFace = (value, isHtml, textId, scaleType, isBack = false) => {
    const face = document.createElement("div");
    face.className = "forgotten-card-face" + (isBack ? " forgotten-card-face-back" : "");
    const header = source.querySelector(".review-card-top")?.cloneNode(true);
    const symbol = source.querySelector(".review-card-symbol")?.cloneNode(true);
    const difficulty = source.querySelector(".review-difficulty")?.cloneNode(true);
    if (header) face.appendChild(header);
    if (symbol) face.appendChild(symbol);
    if (difficulty) face.appendChild(difficulty);
    const body = document.createElement("div");
    body.className = "review-side-content";
    const inner = document.createElement("div");
    inner.className = "review-side-content-inner";
    const text = document.createElement("div");
    text.id = textId;
    text.innerHTML = isHtml ? value : esc(value || "");
    applyReviewTextScale(text, scaleType);
    inner.appendChild(text);
    body.appendChild(inner);
    face.appendChild(body);
    return face;
  };

  const front = makeFace(state.currentCard.question, state.currentCard.question_is_html, "review-question", "question");
  const back = makeFace(state.currentCard.answer, state.currentCard.answer_is_html, "review-answer-text", "answer", true);
  flipInner.append(front, back);
  flip.appendChild(flipInner);
  cardShell.appendChild(flip);

  const content = document.createElement("div");
  content.className = "forgotten-card-modal-content";
  const note = document.createElement("p");
  note.className = "forgotten-card-modal-note";
  note.textContent = "Сложность и редкость карточки обновлены.";
  const confirm = document.createElement("button");
  confirm.type = "button";
  confirm.className = "primary-button forgotten-card-confirm";
  confirm.textContent = "Подтвердить";
  content.append(cardShell, note, confirm);
  modal.appendChild(content);

  const explosion = document.createElement("div");
  explosion.className = "forgotten-card-explosion";
  explosion.setAttribute("aria-hidden", "true");
  explosion.innerHTML = '<span class="forgotten-card-explosion-rays"></span><span class="forgotten-card-explosion-core"></span><span class="forgotten-card-explosion-flash"></span>';
  modal.appendChild(explosion);
  document.body.appendChild(modal);

  source.style.visibility = "hidden";
  document.body.style.overflow = "hidden";
  window.scrollTo(0, previousScrollY);

  const entrance = content.animate
    ? content.animate([{ transform: "scale(.96)", opacity: .8 }, { transform: "scale(1)", opacity: 1 }],
        { duration: 240, easing: "ease-out", fill: "both" })
    : null;

  const animationStartedAt = performance.now();
  const flipAnimation = flipInner.animate
    ? flipInner.animate([
        { transform: "rotateY(0deg)", offset: 0, easing: "cubic-bezier(.33,0,.67,.4)" },
        { transform: "rotateY(1542.857deg)", offset: 6/7, easing: "cubic-bezier(.33,.6,.67,1)" },
        { transform: "rotateY(1800deg)", offset: 1 }
      ], { duration: 7000, fill: "forwards" })
    : null;
  const previousDifficulty = state.currentCard.difficulty || "very_easy";
  const previousRarity = state.currentCard.rarity || "common";

  let settled = false;
  let resolveConfirmation;
  const confirmed = new Promise(resolve => { resolveConfirmation = resolve; });
  const close = () => {
    if (settled) return;
    settled = true;
    modal.remove();
    source.style.visibility = "";
    document.body.style.overflow = previousOverflow;
    resolveConfirmation();
  };
  confirm.addEventListener("click", close);

  const difficultyLabels = {very_easy:"Очень лёгкая",easy:"Лёгкая",medium:"Средняя",hard:"Сложная",very_hard:"Очень сложная"};
  const rarityLabels = {common:"Обычная",uncommon:"Необычная",rare:"Редкая",epic:"Эпическая",legendary:"Легендарная",mythic:"Мифическая"};
  const update = card => {
    const rarity = card.rarity || "common";
    cardShell.classList.remove("rarity-surface-common","rarity-surface-uncommon","rarity-surface-rare","rarity-surface-epic","rarity-surface-legendary","rarity-surface-mythic");
    cardShell.classList.add("rarity-surface-" + rarity);
    [front, back].forEach(face => {
      const badge = face.querySelector(".rarity-badge");
      if (badge) {
        badge.className = "rarity-badge rarity-" + rarity;
        badge.textContent = rarityLabels[rarity] || rarityLabels.common;
      }
      const difficultyBadge = face.querySelector(".review-difficulty");
      if (difficultyBadge) {
        const difficulty = card.difficulty || "very_easy";
        difficultyBadge.className = "review-difficulty difficulty-" + difficulty;
        difficultyBadge.textContent = difficultyLabels[difficulty] || difficultyLabels.very_easy;
        difficultyBadge.classList.remove("hidden");
      }
      const symbol = face.querySelector(".review-card-symbol");
      if (symbol) symbol.textContent = ({common:"◇",uncommon:"✧",rare:"✦",epic:"✺",legendary:"✹",mythic:"✷"})[rarity] || "◇";
    });
  };

  return {
    async revealUpdate(card) {
      const revealAt = 5000;
      const remaining = Math.max(0, revealAt - (performance.now() - animationStartedAt));
      if (remaining) await new Promise(resolve => window.setTimeout(resolve, remaining));
      update(card);
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const cardRect = cardShell.getBoundingClientRect();
        explosion.style.setProperty("--explosion-x", (cardRect.left + cardRect.width / 2) + "px");
        explosion.style.setProperty("--explosion-y", (cardRect.top + cardRect.height / 2) + "px");
        const cornerRadius = Math.ceil(Math.hypot(cardRect.width / 2, cardRect.height / 2) + 24);
        explosion.style.setProperty("--explosion-radius", cornerRadius + "px");
        explosion.classList.remove("is-active");
        void explosion.offsetWidth;
        explosion.classList.add("is-active");
      }
      const difficulty = card.difficulty || "very_easy";
      const rarity = card.rarity || "common";
      const difficultyText = difficultyLabels[difficulty] || difficultyLabels.very_easy;
      const previousDifficultyText = difficultyLabels[previousDifficulty] || difficultyLabels.very_easy;
      const rarityText = rarityLabels[rarity] || rarityLabels.common;
      const previousRarityText = rarityLabels[previousRarity] || rarityLabels.common;
      const difficultyLine = previousDifficulty === difficulty
        ? "Сложность: " + difficultyText + " (без изменений)."
        : "Сложность: " + previousDifficultyText + " → " + difficultyText + ".";
      const rarityLine = previousRarity === rarity
        ? "Редкость: " + rarityText + " (не снижена)."
        : "Редкость: " + previousRarityText + " → " + rarityText + ".";
      note.textContent = difficultyLine + "\n" + rarityLine;
      if (flipAnimation) await flipAnimation.finished.catch(() => {});
    },
    async waitForConfirmation() {
      if (entrance) await entrance.finished.catch(() => {});
      if (flipAnimation) await flipAnimation.finished.catch(() => {});
      confirm.focus();
      await confirmed;
    },
    close
  };
}

$("review-ratings").addEventListener("click",async event=>{
  const button = event.target.closest("[data-rating]");
  if (!button || button.disabled || !state.currentCard || Date.now() < state.ratingLockedUntil) return;

  const cardId = state.currentCard.id;
  const rating = button.dataset.rating;
  const ratingButtons = $("review-ratings").querySelectorAll("[data-rating]");
  ratingButtons.forEach(item => item.disabled = true);

  try {
    const forgottenModal = rating === "again" ? createForgottenCardModal() : null;
    let reviewedCard;
    try {
      reviewedCard = await api("/api/flashcards/"+cardId+"/review", {
        method:"POST",
        body:JSON.stringify({rating})
      });
      if (forgottenModal) {
        await forgottenModal.revealUpdate(reviewedCard);
        await forgottenModal.waitForConfirmation();
      }
    } catch (reviewError) {
      forgottenModal?.close();
      throw reviewError;
    }
    const existingCard = state.flashcards.find(card => card.id === reviewedCard.id);
    if (existingCard) Object.assign(existingCard, reviewedCard);
    if (state.currentCard?.id === reviewedCard.id) Object.assign(state.currentCard, reviewedCard);

    // Текущая сессия фиксирована: не подменяем пройденную карточку
    // следующей из общей очереди, пока пользователь не завершит эти 20.
    state.dueCards = state.dueCards.filter(card => card.id !== reviewedCard.id);
    const reviewedNextDue = new Date(reviewedCard.next_due).getTime();
    if (Number.isFinite(reviewedNextDue) && reviewedNextDue > Date.now()) {
      state.sessionNextDue = state.sessionNextDue == null
        ? reviewedNextDue
        : Math.min(state.sessionNextDue, reviewedNextDue);
    }

    // Сначала сразу обновляем текущую сессию и показываем следующую карточку.
    // Отдельные запросы не должны задерживать уменьшение очереди.
    state.currentCard = state.dueCards[0] || null;
    state.answerShown = false;
    renderFlashcardLauncherStats();
    renderReviewCard();

    // Сервер фиксирует завершение сессии и время следующей порции.
    try {
      const session = await api(flashcardSessionUrl());
      state.dueCards = session.cards || [];
      state.sessionExpiresAt = session.expires_at ? new Date(session.expires_at).getTime() : null;
      state.sessionNextDue = session.active ? null : (session.next_session_at ? new Date(session.next_session_at).getTime() : null);
      state.currentCard = state.dueCards[0] || null;
      state.answerShown = false;
      renderFlashcardLauncherStats();
      renderReviewCard();
    } catch (sessionError) {
      console.error("Не удалось обновить учебную сессию:", sessionError);
    }

    const nextCardId = state.currentCard?.id;
    const answerButton = $("show-review-answer");
    answerButton.disabled = true;
    window.setTimeout(() => {
      if (!state.answerShown && state.currentCard?.id === nextCardId) {
        answerButton.disabled = false;
      }
    }, 700);

    // Обновляем общую статистику независимо от уже обновлённой очереди.
    try {
      const summary = await api("/api/flashcards/summary");
      state.cardSummary = summary;
      renderFlashcardStats(summary);
      renderFlashcardLauncherStats(summary);
    } catch (summaryError) {
      console.error("Не удалось обновить статистику карточек:", summaryError);
    }
  } catch (error) {
    ratingButtons.forEach(item => item.disabled = false);
    if (String(error.message || "").includes("истекла")) {
      try { await refreshFlashcards(); } catch (refreshError) {
        console.error("Не удалось обновить истёкшую учебную сессию:", refreshError);
      }
    }
    console.error("Не удалось сохранить оценку карточки:", error);
  }
});

loadSubjects().then(async () => {
  $("stage-filter").value = getStageOrder().includes(savedUiState.stage) ? savedUiState.stage : "all";
  savedUiState.stage = $("stage-filter").value;
  activateView(savedUiState.view, false);
  await refresh();
  // The cards view has its own lazy request. Wait for its real content before
  // measuring page height and restoring the saved scroll position.
  if (activeView === "cards") await ensureFlashcardsLoaded().catch(() => {});
  restoreViewScroll(activeView);
}).catch(error => {
  console.error("Не удалось загрузить roadmap:", error);
  $("topic-list").innerHTML = '<div class="empty">Не удалось загрузить список предметов: '+esc(error.message)+'</div>';
  window.dispatchEvent(new Event("devroadmap:ui-ready"));
});
// Карточки загружаются только при первом открытии их раздела или панели повторения.
const heroElement = document.querySelector(".hero");
function updateHeroCompactState(scrollPosition = window.scrollY) {
  if (heroElement) heroElement.classList.toggle("is-compact", scrollPosition > 90);
}
window.addEventListener("scroll", () => {
  if (!restoringScroll) updateHeroCompactState();
}, {passive:true});

// Wheel fires before the browser's default scroll update. Predict the resulting
// position so the compact header reacts on the same input, then let scroll()
// reconcile the class with the actual position.
window.addEventListener("wheel", event => {
  if (event.ctrlKey || restoringScroll || !heroElement) return;
  const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE
    ? 16
    : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
      ? window.innerHeight
      : 1;
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const predictedScroll = Math.min(maxScroll, Math.max(0, window.scrollY + event.deltaY * unit));
  updateHeroCompactState(predictedScroll);
}, {passive:true});

updateHeroCompactState();

window.addEventListener("scroll", () => {
  if (restoringScroll) return;
  const viewAtScroll = activeView;
  if (scrollSaveTimer !== null) window.clearTimeout(scrollSaveTimer);
  scrollSaveTimer = window.setTimeout(() => {
    scrollSaveTimer = null;
    if (!restoringScroll) saveCurrentScroll(viewAtScroll);
  }, 120);
}, {passive:true});
window.addEventListener("pagehide", () => {
  if (scrollSaveTimer !== null) window.clearTimeout(scrollSaveTimer);
  saveCurrentScroll();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (scrollSaveTimer !== null) window.clearTimeout(scrollSaveTimer);
    saveCurrentScroll();
    stopMosaicWaveTimer();
    stopFlashcardClock();
  } else {
    startMosaicWaveTimer();
    startFlashcardClock();
    updateFlashcardClock();
  }
});
// Таймер расписания работает только пока вкладка видима.
let flashcardClockTimer = null;
function updateFlashcardClock() {
  if (!state.flashcardsLoaded) return;
  const now = Date.now();
  const sessionExpired = Number.isFinite(state.sessionExpiresAt) && state.sessionExpiresAt <= now;
  const nextSessionReady = !state.currentCard && Number.isFinite(state.sessionNextDue) && state.sessionNextDue <= now;
  if ((sessionExpired || nextSessionReady) && !state.checkingDue) {
    state.checkingDue = true;
    refreshFlashcards().finally(() => { state.checkingDue = false; });
    return;
  }
  if (state.currentCard || !state.flashcards.length) return;
  $("review-question").textContent = formatTimeUntilNextCard();
}
function startFlashcardClock() {
  if (flashcardClockTimer !== null || document.hidden) return;
  flashcardClockTimer = window.setInterval(updateFlashcardClock, 1000);
}
function stopFlashcardClock() {
  if (flashcardClockTimer === null) return;
  window.clearInterval(flashcardClockTimer);
  flashcardClockTimer = null;
}
startFlashcardClock();
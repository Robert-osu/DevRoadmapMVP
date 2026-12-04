const state = {
  topics: [], selected: null, flashcards: [], dueCards: [],
  currentCard: null, answerShown: false
};
const $ = (id) => document.getElementById(id);
const stageOrder = ["Junior", "Middle", "Senior"];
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
function renderStageCards(progress) {
  $("stage-cards").innerHTML = stageOrder.map(stage => {
    const item = progress.stages[stage];
    const percent = item.total ? Math.round(item.verified/item.total*100) : 0;
    return '<article class="stage-card"><div class="stage-top"><h3>'+stage+'</h3><span class="count">'+item.verified+'/'+item.total+' проверено</span></div><div class="mini-track"><i style="width:'+percent+'%"></i></div><p>'+percent+'% подтверждено практикой</p></article>';
  }).join("");
}
function topicCard(t, index) {
  return '<article class="topic-card" data-id="'+t.id+'"><div class="topic-number">'+String(index+1).padStart(2,"0")+'</div><div class="topic-main"><h3>'+esc(t.title)+'</h3><p>'+esc(t.description)+'</p></div><div class="topic-meta"><span class="category">'+esc(t.category)+'</span><span class="status '+t.status+'">'+statusLabels[t.status]+'</span></div></article>';
}
function renderTopics() {
  const filter = $("stage-filter").value;
  const topics = state.topics.filter(t => filter === "all" || t.stage === filter);
  $("topic-list").innerHTML = stageOrder.filter(stage => filter === "all" || stage === filter).map(stage => {
    const group = topics.filter(t => t.stage === stage);
    if (!group.length) return "";
    return '<div class="eyebrow" style="margin:17px 2px 8px">'+stage.toUpperCase()+'</div>'+group.map((t,i)=>topicCard(t,i)).join("");
  }).join("");
  $("topic-list").querySelectorAll(".topic-card").forEach(card => card.addEventListener("click",()=>openTopic(Number(card.dataset.id))));
}
function renderPractice() {
  const topics = state.topics.filter(t => t.practice);
  $("practice-list").innerHTML = topics.map((t,i)=>topicCard(t,i)).join("");
  $("practice-list").querySelectorAll(".topic-card").forEach(card => card.addEventListener("click",()=>openTopic(Number(card.dataset.id))));
}
function renderProgress(progress) {
  $("progress-details").innerHTML = stageOrder.map(stage => {
    const p = progress.stages[stage], percent = p.total ? Math.round(p.verified/p.total*100) : 0;
    return '<div class="progress-row"><div class="progress-row-head"><span>'+stage+'</span><span>'+p.verified+' из '+p.total+' <small>· '+percent+'%</small></span></div><div class="mini-track"><i style="width:'+percent+'%"></i></div></div>';
  }).join("");
  $("overall-percent").textContent = progress.percent+"%";
  $("overall-bar").style.width = progress.percent+"%";
}
async function refresh() {
  const [topics, progress] = await Promise.all([api("/api/topics"), api("/api/progress")]);
  state.topics = topics;
  renderStageCards(progress);
  renderTopics();
  renderPractice();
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
  $("topic-dialog").showModal();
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
    window.setTimeout(()=>$("topic-dialog").close(),350);
  } catch (error) {
    $("save-message").textContent = error.message;
  }
});
$("stage-filter").addEventListener("change", renderTopics);
document.querySelectorAll(".nav-item[data-view]").forEach(button => button.addEventListener("click",()=>{
  document.querySelectorAll(".nav-item").forEach(b=>b.classList.toggle("active",b===button));
  const view = button.dataset.view;
  ["roadmap","practice","progress"].forEach(name=>$(name+"-view").classList.toggle("hidden",name!==view));
  $("page-title").textContent = ({roadmap:"Твой roadmap",practice:"Практика на Mine3d",progress:"Твой прогресс"})[view];
}));
function openFlashcardPanel() {
  $("flashcard-panel").classList.remove("hidden");
}
function closeFlashcardPanel() {
  $("flashcard-panel").classList.add("hidden");
}

async function refreshFlashcards() {
  const [cards, due] = await Promise.all([
    api("/api/flashcards"),
    api("/api/flashcards/due")
  ]);
  state.flashcards = cards;
  state.dueCards = due;
  $("flashcard-due-count").textContent = due.length;
  if (!state.currentCard || !due.some(card=>card.id===state.currentCard.id)) {
    state.currentCard = due[0] || null;
    state.answerShown = false;
  } else {
    state.currentCard = due.find(card=>card.id===state.currentCard.id);
  }
  renderReviewCard();
}
function formatTimeUntilNextCard() {
  const now = Date.now();
  const nextDue = state.flashcards
    .map(card => new Date(card.next_due).getTime())
    .filter(timestamp => Number.isFinite(timestamp) && timestamp > now)
    .sort((a, b) => a - b)[0];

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

function renderReviewCard() {
  const card = state.currentCard;
  $("review-ratings").querySelectorAll("[data-rating]").forEach(button => {
    button.disabled = false;
  });
  $("review-answer").classList.add("hidden");
  $("review-ratings").classList.add("hidden");
  $("show-review-answer").classList.toggle("hidden",!card || state.answerShown);
  $("review-answer").classList.toggle("hidden",!card || !state.answerShown);
  $("review-ratings").classList.toggle("hidden",!card || !state.answerShown);
  if (!card) {
    $("review-question").textContent = state.flashcards.length ? formatTimeUntilNextCard() : "Пока нет карточек";
    $("review-answer-text").textContent = "";
    return;
  }
  $("review-question").textContent = card.question;
  $("review-answer-text").textContent = card.answer;
  $("review-example").textContent = card.example;
  $("review-example").classList.toggle("hidden",!card.example);
  $("review-github").classList.toggle("hidden",!card.github_url);
  if (card.github_url) $("review-github").href = card.github_url;
}



$("flashcard-launcher").addEventListener("click",()=> {
  if ($("flashcard-panel").classList.contains("hidden")) openFlashcardPanel();
  else closeFlashcardPanel();
});
$("close-flashcards").addEventListener("click",closeFlashcardPanel);
$("show-review-answer").addEventListener("click",()=>{
  state.answerShown = true;
  renderReviewCard();
});
$("review-ratings").addEventListener("click",async event=>{
  const button = event.target.closest("[data-rating]");
  if (!button || button.disabled || !state.currentCard) return;

  const cardId = state.currentCard.id;
  const rating = button.dataset.rating;
  const ratingButtons = $("review-ratings").querySelectorAll("[data-rating]");
  ratingButtons.forEach(item => item.disabled = true);

  try {
    await api("/api/flashcards/"+cardId+"/review", {
      method:"POST",
      body:JSON.stringify({rating})
    });
    state.currentCard = null;
    state.answerShown = false;
    await refreshFlashcards();
  } catch (error) {
    ratingButtons.forEach(item => item.disabled = false);
    console.error("Не удалось сохранить оценку карточки:", error);
  }
});

refresh().catch(error => {
  $("topic-list").innerHTML = '<div class="empty">Не удалось загрузить roadmap: '+esc(error.message)+'. Проверь, что backend запущен.</div>';
});
refreshFlashcards().catch(error => {
});
window.setInterval(() => {
  if (state.currentCard || !state.flashcards.length) return;
  const nextDue = Math.min(...state.flashcards
    .map(card => new Date(card.next_due).getTime())
    .filter(timestamp => Number.isFinite(timestamp)));
  if (Number.isFinite(nextDue) && nextDue <= Date.now()) {
    if (!state.checkingDue) {
      state.checkingDue = true;
      refreshFlashcards().finally(() => { state.checkingDue = false; });
    }
    return;
  }
  $("review-question").textContent = formatTimeUntilNextCard();
}, 1000);

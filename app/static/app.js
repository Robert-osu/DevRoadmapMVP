const state = {
  topics: [], selected: null, flashcards: [], dueCards: [],
  currentCard: null, answerShown: false, editingCardId: null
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
  renderTopicOptions();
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
function openFlashcardPanel(tab="study") {
  $("flashcard-panel").classList.remove("hidden");
  setFlashcardTab(tab);
}
function closeFlashcardPanel() {
  $("flashcard-panel").classList.add("hidden");
}
function setFlashcardTab(tab) {
  document.querySelectorAll(".flashcard-tab").forEach(button=>button.classList.toggle("active",button.dataset.cardTab===tab));
  $("flashcard-study-pane").classList.toggle("hidden",tab!=="study");
  $("flashcard-library-pane").classList.toggle("hidden",tab!=="library");
}
async function refreshFlashcards() {
  const [summary, cards, due] = await Promise.all([
    api("/api/flashcards/summary"),
    api("/api/flashcards"),
    api("/api/flashcards/due")
  ]);
  state.flashcards = cards;
  state.dueCards = due;
  $("flashcard-due-count").textContent = summary.due;
  $("flashcard-summary").textContent =
    summary.due+" к повторению · "+summary.total+" всего · "+summary.reviewed_today+" сегодня";
  if (!state.currentCard || !due.some(card=>card.id===state.currentCard.id)) {
    state.currentCard = due[0] || null;
    state.answerShown = false;
  } else {
    state.currentCard = due.find(card=>card.id===state.currentCard.id);
  }
  renderReviewCard();
  renderFlashcardList();
}
function renderReviewCard() {
  const card = state.currentCard;
  $("review-answer").classList.add("hidden");
  $("review-ratings").classList.add("hidden");
  $("show-review-answer").classList.toggle("hidden",!card || state.answerShown);
  $("review-answer").classList.toggle("hidden",!card || !state.answerShown);
  $("review-ratings").classList.toggle("hidden",!card || !state.answerShown);
  if (!card) {
    $("review-category").textContent = "Готово";
    $("review-stage").textContent = "";
    $("review-question").textContent = state.flashcards.length ? "На сегодня пока всё." : "Пока нет карточек";
    $("review-answer-text").textContent = "";
    $("flashcard-hint").textContent = state.flashcards.length
      ? "Новые карточки можно добавить вручную. Следующие повторения появятся по расписанию."
      : "Создай первую карточку с вопросом и ответом.";
    return;
  }
  $("review-category").textContent = card.category;
  $("review-stage").textContent = [card.stage,card.topic_title].filter(Boolean).join(" · ");
  $("review-question").textContent = card.question;
  $("review-answer-text").textContent = card.answer;
  $("review-example").textContent = card.example;
  $("review-example").classList.toggle("hidden",!card.example);
  $("review-github").classList.toggle("hidden",!card.github_url);
  if (card.github_url) $("review-github").href = card.github_url;
  $("flashcard-hint").textContent = state.answerShown
    ? "Оцени, насколько легко удалось вспомнить ответ."
    : "Сначала попробуй вспомнить ответ самостоятельно.";
}
function renderFlashcardList() {
  if (!state.flashcards.length) {
    $("flashcard-list").innerHTML = '<div class="empty">Карточек пока нет. Создай первую.</div>';
    return;
  }
  $("flashcard-list").innerHTML = state.flashcards.map(card =>
    '<article class="flashcard-list-item"><div class="flashcard-list-copy"><b>'+esc(card.question)+'</b><small>'+esc(card.category)+' · повторений: '+card.review_count+'</small></div><div class="flashcard-list-actions"><button data-edit-card="'+card.id+'" type="button" title="Редактировать">✎</button><button data-delete-card="'+card.id+'" type="button" title="Удалить">×</button></div></article>'
  ).join("");
}
function renderTopicOptions() {
  const select = $("flashcard-topic");
  const selected = select.value;
  select.innerHTML = '<option value="">Без связи</option>'+state.topics.map(topic=>
    '<option value="'+topic.id+'">'+esc(topic.stage+' · '+topic.title)+'</option>'
  ).join("");
  if (selected) select.value = selected;
}
function openFlashcardEditor(card=null) {
  state.editingCardId = card ? card.id : null;
  $("flashcard-editor-title").textContent = card ? "Редактировать карточку" : "Новая карточка";
  $("flashcard-question").value = card?.question || "";
  $("flashcard-answer").value = card?.answer || "";
  $("flashcard-example").value = card?.example || "";
  $("flashcard-category").value = card?.category || "Общее";
  $("flashcard-stage").value = card?.stage || "";
  $("flashcard-topic").value = card?.topic_id ? String(card.topic_id) : "";
  $("flashcard-github").value = card?.github_url || "";
  $("flashcard-save-message").textContent = "";
  $("flashcard-editor").showModal();
}
async function saveFlashcard() {
  const question = $("flashcard-question").value.trim();
  const answer = $("flashcard-answer").value.trim();
  if (!question || !answer) {
    $("flashcard-save-message").textContent = "Заполни вопрос и ответ.";
    return;
  }
  const url = $("flashcard-github").value.trim();
  if (url && !/^https:\/\/(github\.com|raw\.githubusercontent\.com)\//.test(url)) {
    $("flashcard-save-message").textContent = "Укажи корректную ссылку GitHub.";
    return;
  }
  const topicId = $("flashcard-topic").value;
  const payload = {
    question, answer,
    example: $("flashcard-example").value.trim(),
    category: $("flashcard-category").value.trim() || "Общее",
    stage: $("flashcard-stage").value || null,
    topic_id: topicId ? Number(topicId) : null,
    github_url: url
  };
  try {
    const path = state.editingCardId
      ? "/api/flashcards/"+state.editingCardId
      : "/api/flashcards";
    await api(path, {
      method: state.editingCardId ? "PATCH" : "POST",
      body: JSON.stringify(payload)
    });
    $("flashcard-editor").close();
    await refreshFlashcards();
    openFlashcardPanel("study");
  } catch (error) {
    $("flashcard-save-message").textContent = error.message;
  }
}
$("flashcard-launcher").addEventListener("click",()=> {
  if ($("flashcard-panel").classList.contains("hidden")) openFlashcardPanel();
  else closeFlashcardPanel();
});
$("flashcards-nav").addEventListener("click",()=>openFlashcardPanel("study"));
$("close-flashcards").addEventListener("click",closeFlashcardPanel);
document.querySelectorAll(".flashcard-tab").forEach(button =>
  button.addEventListener("click",()=>setFlashcardTab(button.dataset.cardTab))
);
$("show-review-answer").addEventListener("click",()=>{
  state.answerShown = true;
  renderReviewCard();
});
$("review-ratings").addEventListener("click",async event=>{
  const button = event.target.closest("[data-rating]");
  if (!button || !state.currentCard) return;
  button.disabled = true;
  try {
    await api("/api/flashcards/"+state.currentCard.id+"/review", {
      method:"POST",
      body:JSON.stringify({rating:button.dataset.rating})
    });
    state.currentCard = null;
    state.answerShown = false;
    await refreshFlashcards();
  } catch (error) {
    $("flashcard-hint").textContent = error.message;
    button.disabled = false;
  }
});
$("add-flashcard").addEventListener("click",()=>openFlashcardEditor());
$("save-flashcard").addEventListener("click",saveFlashcard);
$("close-flashcard-editor").addEventListener("click",()=>$("flashcard-editor").close());
$("flashcard-topic").addEventListener("change",()=>{
  const topic = state.topics.find(item=>String(item.id)===$("flashcard-topic").value);
  if (topic) $("flashcard-stage").value = topic.stage;
});
$("flashcard-list").addEventListener("click",async event=>{
  const edit = event.target.closest("[data-edit-card]");
  const remove = event.target.closest("[data-delete-card]");
  if (edit) {
    const card = state.flashcards.find(item=>item.id===Number(edit.dataset.editCard));
    if (card) openFlashcardEditor(card);
  }
  if (remove && window.confirm("Удалить эту карточку и историю повторений?")) {
    try {
      await api("/api/flashcards/"+remove.dataset.deleteCard,{method:"DELETE"});
      state.currentCard = null;
      await refreshFlashcards();
    } catch (error) {
      window.alert(error.message);
    }
  }
});
refresh().catch(error => {
  $("topic-list").innerHTML = '<div class="empty">Не удалось загрузить roadmap: '+esc(error.message)+'. Проверь, что backend запущен.</div>';
});
refreshFlashcards().catch(error => {
  $("flashcard-summary").textContent = "Не удалось загрузить карточки: "+error.message;
});

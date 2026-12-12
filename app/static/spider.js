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
  const spiderTauntsByTier = [
    [
      { variants: ["ты часто сюда заглядываешь?", "не каждый день встречаешь такого гостя", "ты сегодня рано заглянул", "кажется, у нас новый знакомый"] },
      "о, посетитель!",
      "ты что-то хотел?",
      "опять любопытничаешь?",
      "добро пожаловать в моё логово",
      "не бойся, я почти дружелюбный",
      "красивый у тебя курсор",
      "просто проверяю твою реакцию",
      "а ты забавный",
      "неплохой денёк для охоты",
      "тут уютно, правда?",
      { variants: ["я тебя заметил!", "о, я заметил гостя!", "кажется, у нас посетитель", "вижу, кто заглянул"] },
      { variants: ["не стесняйся, осматривайся", "осматривайся, только осторожно", "можешь оглядеться в моём уголке"] },
      "у меня сегодня хорошее настроение",
      "паучья территория, между прочим",
      "кажется, у нас новый знакомый",
{ text: "я просто сижу. пока что", rarity: "rare" },
      "не мешай, я отдыхаю",
      "как поживает твой день?",
{ text: "улыбнись, тебя заметили", rarity: "rare" },
      "любишь пауков?",
      { text: "я тут главный по уюту", rarity: "veryRare" },
      { text: "не забудь оставить чаевые", rarity: "veryRare" },
      "погода сегодня паучья",
      "ладно, можешь пока остаться"
    ,
      "я сегодня особенно разговорчивый",
      "можешь осмотреться, но не трогай ничего",
      "у меня тут всё по паучьему расписанию",
      "ты выглядишь вполне безобидно"
    ,
      "я как раз закончил плести новый угол",
      "не переживай, я пока просто наблюдаю",
      "у тебя очень заметный курсор",
      "интересно, куда ты направишься дальше",
      "я привык к неожиданным гостям",
      "не хочешь немного поболтать?",
      { text: "здесь эхо даже от маленьких кликов", rarity: "rare" },
      { text: "я бы предложил чай, но у меня только роса", rarity: "rare" },
{ text: "не наступи на свежую паутину", rarity: "rare" },
      "кажется, ты мне уже знаком",
      "я сегодня на удивление терпелив",
{ text: "можешь считать это экскурсией", rarity: "rare" },
      { text: "мой дом — твой временный экран", rarity: "rare" },
      "я слежу за порядком в этом углу",
      "не каждый гость так активно машет мышкой",
      "у меня отличное место для наблюдений",
      "только не трогай мои узоры",
      "я почти закончил важное плетение",
      "ладно, осматривайся дальше"
    ,
      "я сегодня никуда не тороплюсь",
      "ты опять проверяешь, смотрю ли я",
      "в этом углу всегда найдётся место для гостя",
      { text: "я слышал твои клики издалека", rarity: "rare" },
      "неплохая попытка привлечь внимание",
      { text: "у меня лапки заняты важным делом", rarity: "rare" },
      "ты случайно не заблудился?",
      "я уже приготовил для тебя экскурсию",
{ text: "паутина получилась особенно ровной", rarity: "rare" },
      "не каждый день увидишь такую работу",
      { text: "я бы помахал лапкой, но их слишком много", rarity: "rare" },
      "сегодня у меня день наблюдений",
      "ты очень любишь этот угол экрана",
{ text: "не переживай, я не кусаюсь без причины", rarity: "rare" },
      "мне нравится твоя любознательность",
{ text: "пожалуй, оставлю тебя пока в покое", rarity: "rare" },
      "тут можно зависнуть надолго",
      { text: "я почти принял тебя за своего", rarity: "rare" },
      { text: "не забудь посмотреть наверх", rarity: "rare" },
      "у меня тут отличный обзор"
    ,
{ text: "ЭЙ, ПАЛЬЦЫ УБРАЛ ОТ МОЕЙ ГОЛОВЫ!", rarity: "veryRare" },
      { text: "Я ВООБЩЕ-ТО ЗДЕСЬ ЖИВУ, А НЕ ДЛЯ ТВОИХ ЭКСПЕРИМЕНТОВ!", rarity: "veryRare" },
      "ОСТОРОЖНЕЕ, Я МОГУ И УКУСИТЬ!",
      "НУ И ЗАЧЕМ ТЫ ОПЯТЬ МЕНЯ ТРОГАЕШЬ?",
      "ЛАДНО, ЭТО УЖЕ НАЧИНАЕТ МЕНЯ НЕРВИРОВАТЬ"
    ,
    [
      { variants: ["не испытывай моё терпение", "ты проверяешь моё терпение?", "я предупреждал", "последний раз говорю"] },
      "опять ты?",
      "ну сколько можно?",
      "руки при себе, пожалуйста",
      "я вообще-то отдыхаю!",
      "ты не умеешь проходить мимо?",
      "очень смешно. нет",
      "у тебя других занятий нет?",
      { variants: ["я всё вижу", "я замечаю каждое твоё движение", "думаешь, я не слежу?"] },
      "ещё раз попробуй",
      "может, оставишь меня в покое?",
      "да что тебе от меня надо?",
      "ты специально, да?",
      "у меня уже дёргается лапка",
      "надоел ты мне",
      "иди займись чем-нибудь полезным",
      "это уже начинает раздражать",
      "я запомнил твою мышку",
      "хватит мельтешить!",
      "не трогай меня своими пикселями",
      { variants: ["отстань, двуногий", "оставь меня в покое, человек", "эй, кожаный, дай передышку"] },
      "кажется, мы не подружимся"
    ,
      { text: "я уже начинаю терять терпение", rarity: "rare" },
      "мы ведь договаривались не мешать",
      "ещё немного — и я обижусь",
      { text: "ты настойчивее будильника", rarity: "rare" },
      "мне это совсем не нравится"
    ,
      "опять нарушаешь мой покой",
      "ты словно специально ищешь неприятности",
      "я уже просил не лезть ко мне",
      "может, найдёшь себе другое занятие?",
      "мне надоело следить за каждым твоим движением",
      "ты слишком часто появляешься рядом",
      "я начинаю подозревать, что это намеренно",
      "не проверяй моё терпение снова",
      { text: "моя паутина не для игр", rarity: "rare" },
      "сделай одолжение — отойди",
      { text: "я ведь вполне ясно намекнул", rarity: "rare" },
      "ты отвлекаешь меня от важных дел",
      "сколько раз повторять одно и то же?",
      { text: "я уже не рад этому знакомству", rarity: "rare" },
      "мне совсем не нравится твоя настойчивость",
      "ещё немного — и я начну действовать",
      "можешь хотя бы не мельтешить?",
      { text: "ты явно не понимаешь намёков", rarity: "rare" },
      "я запомню каждое это движение",
      "пора заканчивать эту игру"
    ,
      "ты снова решил меня проверить",
      "я уже начинаю узнавать твои повадки",
      { text: "сколько можно кружить рядом?", rarity: "rare" },
      { text: "мне бы хотелось немного тишины", rarity: "rare" },
      "ты явно не понимаешь слова «хватит»",
      "не надо проверять, насколько я терпелив",
      "я уже отвлёкся от всех своих дел",
      { text: "ты сегодня особенно назойливый", rarity: "rare" },
      "может, оставишь меня в покое хотя бы на минуту?",
      "я ведь не трогаю тебя первым",
      "кажется, ты специально меня провоцируешь",
      { text: "моя выдержка не бесконечна", rarity: "rare" },
      { text: "я уже приготовился к очередной выходке", rarity: "rare" },
      "ты опять нарушил мои планы",
      "мне надоело делать вид, что всё нормально",
      { text: "пожалуйста, прекрати это мельтешение", rarity: "rare" },
      { text: "ты испытываешь моё терпение на прочность", rarity: "rare" },
      { text: "я начинаю сердиться всерьёз", rarity: "rare" },
      { text: "пора тебе отойти подальше", rarity: "rare" },
      { text: "последнее предупреждение было не шуткой", rarity: "rare" }
    ,
      { text: "ТЫ РЕШИЛ ПРОВЕРИТЬ МОЁ ТЕРПЕНИЕ НА ПРОЧНОСТЬ?", rarity: "veryRare" },
      "Я ТЕБЕ НЕ ИГРУШКА, МЕЖДУ ПРОЧИМ!",
      { text: "ЕЩЁ ОДНО ДВИЖЕНИЕ — И Я НАЧНУ ОТВЕЧАТЬ!", rarity: "veryRare" },
      "МОЖЕТ, ТЫ УЖЕ ОСТАВИШЬ МЕНЯ В ПОКОЕ?!",
      { text: "Я УЖЕ СЛЫШУ, КАК ЛОПАЕТСЯ МОЁ ТЕРПЕНИЕ", rarity: "veryRare" }
    ,
    [
      { variants: ["ты сам разбудил во мне охотника", "ты разбудил во мне настоящего охотника", "сейчас начнётся настоящая охота", "сейчас будет охота."] },
      "а ну убрал курсор!",
      "ты нарываешься.",
      "я сейчас тебе устрою.",
      "хватит меня доставать!",
      "терпение закончилось.",
      { text: "я тебя предупреждал, кожаный.", rarity: "rare" },
      { text: "сейчас будет неприятно.", rarity: "rare" },
      "думаешь, тебе всё можно?",
      { text: "ещё одно движение!", rarity: "rare" },
      { text: "я больше не шучу.", rarity: "rare" },
      { text: "ты сам напросился.", rarity: "rare" },
      { variants: ["убирайся с моей территории!", "не лезь на мою территорию!", "это моё логово, проваливай!"] },
      "да сколько можно?!",
      { text: "я уже сыт тобой по горло.", rarity: "rare" },
      { text: "сейчас узнаешь, кто тут хозяин.", rarity: "rare" },
      "не заставляй меня повторять.",
      "ты меня окончательно достал.",
      "я вижу каждое твоё движение.",
      "больше никаких предупреждений.",
      "ну всё, ты меня разозлил.",
      "хватит испытывать судьбу.",
      "я бы на твоём месте убежал.",
      "ты явно не понимаешь намёков.",
      { variants: ["сейчас будет охота.", "охота начинается прямо сейчас.", "ну всё, пора выходить на охоту."] },
      "у тебя ещё есть шанс уйти."
    ,
      "я предупреждал тебя в прошлый раз",
      "не заставляй меня повторять угрозы",
      "моя паутина уже готова",
      "сейчас будет очень неприятно"
    ,
      "ты окончательно вывел меня из себя",
      "я больше не собираюсь уступать",
      "каждое твоё движение меня раздражает",
      "хватит испытывать мою выдержку",
      { text: "я уже выбрал для тебя место в паутине", rarity: "rare" },
      "теперь я буду следить за каждым пикселем",
      { text: "ты сам напросился на погоню", rarity: "rare" },
      "мне надоело предупреждать тебя",
      "сейчас проверим, насколько ты быстрый",
      "я больше не настроен на разговоры",
      { text: "паутина уже натянута до предела", rarity: "rare" },
      { text: "тебе не скрыться за резкими движениями", rarity: "rare" },
      "я вижу каждый твой манёвр",
      { text: "ты разбудил очень злого паука", rarity: "rare" },
      { text: "я не собираюсь давать тебе передышку", rarity: "rare" },
      "твоё везение скоро закончится",
      { text: "пора заканчивать с любезностями", rarity: "rare" },
      "я уже нацелился на тебя",
      { text: "больше никаких предупреждений", rarity: "rare" }
    ,
      "ты слишком далеко зашёл",
      "я больше не буду стоять на месте",
      "мои нервы уже натянуты, как паутина",
      { text: "теперь я сам выбираю дистанцию", rarity: "rare" },
      "я больше не собираюсь тебя предупреждать",
      "сейчас ты узнаешь, насколько я быстр",
      "я уже выбрал цель",
      { text: "тебе стоило остановиться раньше", rarity: "rare" },
      "я не дам тебе спокойно разгуливать здесь",
      "пора отвечать за каждое движение",
      "я вижу, как ты пытаешься улизнуть",
      "моя паутина уже ждёт своего часа",
      "сейчас будет совсем не до шуток",
      "ты сам сделал этот выбор",
      "я больше не играю по-доброму",
      "попробуй теперь от меня оторваться",
      "каждый твой рывок только злит меня",
      { text: "я перехожу к решительным действиям", rarity: "rare" }
    ,
      { text: "ТЫ СЕРЬЁЗНО НЕ ПОНИМАЕШЬ НАМЁКОВ?!", rarity: "veryRare" },
      { text: "Я ПРЕДУПРЕЖДАЛ, НЕ НАДО МЕНЯ ПРОВОЦИРОВАТЬ!", rarity: "veryRare" },
      "ХВАТИТ МНЕ МЕШАТЬ, Я УЖЕ НЕ ДО ШУТОК!",
      "ТЫ СЕЙЧАС ДОИГРАЕШЬСЯ, Я ЧУВСТВУЮ!",
      { text: "МОЁ ТЕРПЕНИЕ УЖЕ ДЕРЖИТСЯ НА ОДНОЙ ПАУТИНКЕ", rarity: "veryRare" }
    ,
    [
      { variants: ["ДА ТЫ ИЗДЕВАЕШЬСЯ?!", "НУ ТЫ И НАГЛЕЦ!", "ДА СКОЛЬКО МОЖНО?!"] },
      { text: "#@%$! ОТСТАНЬ ОТ МЕНЯ!", rarity: "rare" },
      { variants: ["Я ТЕБЯ СЕЙЧАС ПОЙМАЮ!", "ТЕПЕРЬ ТЕБЕ НЕ УЙТИ ОТ МЕНЯ!", "Я ДО ТЕБЯ ДОБЕРУСЬ, СЛЫШИШЬ?!"] },
      "ХВАТИТ МЕНЯ МУЧИТЬ!!! #@%$!",
      { text: "ТЫ ПЕРЕШЁЛ ВСЕ ГРАНИЦЫ!", rarity: "rare" },
      { text: "УБЕРИ ЭТУ МЫШЬ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!", rarity: "rare" },
      "Я БОЛЬШЕ НЕ ВЫДЕРЖУ!",
      { text: "#@%$! КАК ЖЕ ТЫ МЕНЯ ДОСТАЛ!", rarity: "rare" },
      { text: "ВСЁ! МОЁ ТЕРПЕНИЕ ЛОПНУЛО!", rarity: "rare" },
      "ДА ЧТО С ТОБОЙ НЕ ТАК!!! #@%$!",
      "Я ЗАПОМНЮ ЭТО!",
      { text: "НЕМЕДЛЕННО ПРЕКРАТИ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!", rarity: "rare" },
      { text: "ТЫ ХОЧЕШЬ ВОЙНЫ?!", rarity: "rare" },
      { text: "#@%$! Я ВЕСЬ КИПЛЮ!", rarity: "rare" },
      { text: "У МЕНЯ УЖЕ ВСЕ ЛАПЫ ТРЯСУТСЯ!", rarity: "rare" },
      { text: "ХВАТИТ ТЫКАТЬ В МЕНЯ!!! #@%$!", rarity: "rare" },
      { text: "Я СЕЙЧАС ВЗОРВУСЬ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!", rarity: "rare" },
      "КОНЧАЙ ЭТОТ ЦИРК!",
      { text: "#@%$! Я ТЕБЕ ЭТО ПРИПОМНЮ!", rarity: "rare" },
      { variants: ["УБЕРИ КУРСОР, ПОКА ЦЕЛ!", "УБИРАЙ КУРСОР, ПОКА Я НЕ ВЗОРВАЛСЯ!", "УБЕРИ ЭТУ МЫШЬ, ПОКА Я ЕЩЁ СДЕРЖИВАЮСЬ!"] },
      { text: "МОЁ ЛОГОВО — НЕ ТВОЯ ИГРУШКА!!! #@%$!", rarity: "rare" },
      { text: "Я НА ГРАНИ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!", rarity: "rare" },
      "ВСЁ, Я ОФИЦИАЛЬНО В ЯРОСТИ!"
    ,
      { text: "#@%$! Я БОЛЬШЕ НЕ СОБИРАЮСЬ ТЕРПЕТЬ!", rarity: "rare" },
      { text: "ТЫ ДОСТУЧАЛСЯ ДО МОЕГО ПОСЛЕДНЕГО НЕРВА!", rarity: "rare" },
      { text: "Я НЕ ОСТАВЛЮ ТЕБЕ НИ МАЛЕЙШЕГО ШАНСА!!! #@%$!", rarity: "rare" },
      "СЕЙЧАС ТЫ ПОЖАЛЕЕШЬ, ЧТО МЕНЯ РАЗОЗЛИЛ!",
      "ЭТОТ ДЕНЬ ТЫ ЗАПОМНИШЬ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!"
    ,
      "Я В ЯРОСТИ, И ТЫ ЭТО ЗАСЛУЖИЛ!",
      "#@%$! ТЕПЕРЬ Я НЕ ОСТАВЛЮ ТЕБЯ В ПОКОЕ!",
      "МОЯ ПАУТИНА ДОСТАНЕТ ТЕБЯ ГДЕ УГОДНО!",
      "ХВАТИТ БЕГАТЬ, Я УЖЕ РЯДОМ!!! #@%$!",
      "ТЫ САМ ПРЕВРАТИЛ ЭТО В ОХОТУ!",
      "Я НЕ ОСТАНОВЛЮСЬ, ПОКА НЕ ПОЙМАЮ ТЕБЯ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!",
      "КАЖДОЕ ТВОЁ ДВИЖЕНИЕ ТЕПЕРЬ МОЯ ЦЕЛЬ!",
      "#@%$! ТЫ ДУМАЛ, Я БУДУ ТЕРПЕТЬ ВЕЧНО?!",
      "СЕЙЧАС Я ПОКАЖУ ТЕБЕ НАСТОЯЩУЮ ЯРОСТЬ!",
      "НИ ОДИН ТВОЙ МАНЁВР НЕ ОСТАНЕТСЯ БЕЗ ОТВЕТА!!! #@%$!",
      "Я УЖЕ НЕ ПОМНЮ, ЧТО ТАКОЕ СПОКОЙСТВИЕ!",
      "ТЫ СЛИШКОМ ДОЛГО МЕНЯ ПРОВОЦИРОВАЛ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!",
      "ЭТО МОЯ ТЕРРИТОРИЯ, И Я ЕЁ ЗАЩИЩУ!",
      "#@%$! ТЕПЕРЬ КАЖДЫЙ КЛИК — МОЙ ВЫЗОВ!",
      "Я ПРЕСЛЕДОВАТЬ ТЕБЯ НЕ УСТАНУ!",
      "ТЫ НЕ ПРЕДСТАВЛЯЕШЬ, КАК Я ЗОЛ!!! #@%$!",
      "МОЁ ТЕРПЕНИЕ ОКОНЧАТЕЛЬНО ЛОПНУЛО!",
      "ПОГОНЯ ЗАКОНЧИТСЯ ТОЛЬКО ПО МОИМ ПРАВИЛАМ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!",
      "Я СЕЙЧАС ПЕРЕЙДУ К САМОМУ СЕРЬЁЗНОМУ!",
      "#@%$! БЕГИ, ПОКА ЕЩЁ МОЖЕШЬ!"
    ,
      "ТЫ СЛИШКОМ ДОЛГО ИГРАЛ С МОИМ ТЕРПЕНИЕМ!",
      "Я ДОСТАНУ ТЕБЯ ДАЖЕ НА КРАЮ ЭКРАНА!!! #@%$!",
      "ТЕПЕРЬ Я САМ БУДУ ВЫБИРАТЬ МОМЕНТ АТАКИ!",
      "ТВОИ УЛОВКИ БОЛЬШЕ НЕ ПОМОГУТ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!",
      { variants: ["Я ВИЖУ КАЖДОЕ ТВОЁ ДВИЖЕНИЕ!", "Я ЗАМЕЧАЮ КАЖДЫЙ ТВОЙ РЫВОК!", "ОТ МЕНЯ НЕ СКРОЕТСЯ НИ ОДИН ТВОЙ МАНЁВР!"] },
      "#@%$! ТЫ НЕ ОСТАВИЛ МНЕ ДРУГОГО ВЫБОРА!",
      "СЕЙЧАС МОЯ ПАУТИНА ЗАПОЛНИТ ВЕСЬ ЭКРАН!",
      "Я БОЛЬШЕ НЕ БУДУ СДЕРЖИВАТЬСЯ!!! #@%$!",
      "ТЫ ПОЖАЛЕЕШЬ О КАЖДОМ СВОЁМ КЛИКЕ!",
      "МОЯ ЯРОСТЬ УЖЕ НЕ ЗНАЕТ ГРАНИЦ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!",
      "Я НЕ ДАМ ТЕБЕ НИ МГНОВЕНИЯ ПОКОЯ!",
      "#@%$! ТЕПЕРЬ ОХОТА ИДЁТ ПО-НАСТОЯЩЕМУ!",
      "ТЫ САМ ПРИГЛАСИЛ МЕНЯ В ЭТУ ПОГОНЮ!",
      "Я БУДУ ПРЕСЛЕДОВАТЬ ТЕБЯ ДО ПОСЛЕДНЕГО!!! #@%$!",
      "НИ ОДИН УГОЛ ЭКРАНА ТЕБЯ НЕ СПРЯЧЕТ!",
      "СЕЙЧАС ТЫ УЗНАЕШЬ, НА ЧТО Я СПОСОБЕН — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!",
      "Я НЕ ПРОЩАЮ ТАКОГО ОТНОШЕНИЯ К СЕБЕ!",
      "#@%$! ХВАТИТ БЕГАТЬ, ПОРА ОТВЕЧАТЬ!",
      "Я УЖЕ НЕ МОГУ СЕБЯ СДЕРЖИВАТЬ!",
      "ЭТО БОЛЬШЕ НЕ ИГРА, ЭТО МОЯ ОХОТА!!! #@%$!"
    ,
      { text: "ДА ТЫ СОВСЕМ СТРАХ ПОТЕРЯЛ?! #@%$!", rarity: "veryRare" },
      { text: "Я ТЕБЯ СЕЙЧАС ЗАПЕЛЕНАЮ ДО САМОГО ПОТОЛКА!!!", rarity: "veryRare" },
      { text: "ВСЁ, ХВАТИТ, МЕНЯ ПОНЕСЛО!!! #@%$!", rarity: "veryRare" },
      { text: "ТЫ НАРВАЛСЯ НА САМОГО ЗЛОГО ПАУКА В ЭТОМ ДОМЕ!", rarity: "rare" },
      { text: "А НУ УБРАЛ КУРСОР, ПОКА Я НЕ ВЗОРВАЛСЯ!!! #@%$!", rarity: "veryRare" }
    
  ];

  // Separate reactions for shots that miss; tone follows the current rage tier.
  const spiderMissTauntsByTier = [
    [
      { variants: ["так, это была пристрелка.", "ладно, попробую ещё раз.", "сейчас попробую ещё раз", "в следующий раз наведусь точнее"] },
      "ой, мимо!",
      "стой смирно, пожалуйста!",
      "хм… куда же ты делся?",
      "почти получилось!",
      { variants: ["я вообще-то целился!", "я ведь целился прямо в тебя!", "мой выстрел должен был попасть!"] },
      "не двигайся так быстро!",
    ,
      "ну вот, опять не рассчитал",
      "кажется, курсор быстрее меня",
      { variants: ["попробую взять чуть выше", "в следующий раз прицелюсь повыше", "кажется, нужно изменить угол выстрела"] },
      "неудачный выстрел, бывает",
      "в следующий раз учту"
    ,
      "ой, опять не рассчитал расстояние",
      "кажется, я выстрелил чуть мимо",
      "надо было подождать секунду",
      "ты неожиданно быстро сменил курс",
      "моя паутина пролетела стороной",
      "ладно, это была разминка",
      "в следующий раз наведусь точнее",
      "куда ты успел переместиться?",
      "похоже, я поспешил",
      "неудачный угол для выстрела",
      "я почти угадал направление",
      "ветер паутину сбил, наверное",
      "нужно немного потренироваться",
      "так, беру этот промах на заметку",
      "не думай, что тебе всегда будет везти",
      "я просто проверял твою реакцию",
      "паутина сегодня живёт своей жизнью",
      "это вышло случайно",
      "ты увернулся в самый последний момент"
    ,
      "ой, ты успел проскочить",
      "кажется, я выбрал не тот момент",
      "паутина ушла чуть в сторону",
      "я недооценил твою скорость",
      "надо было прицелиться получше",
      "неплохой уворот, признаю",
      "ты оказался проворнее, чем я думал",
      "я почти зацепил край курсора",
      "попробую рассчитать движение заранее",
      "в этот раз не повезло мне",
      "мой выстрел запоздал",
      "я потерял тебя на мгновение",
      "похоже, нужно целиться дальше",
      "не ожидал такого резкого поворота",
      "ты ловко ушёл от паутины",
      "ладно, продолжаем тренировку",
      "я ещё не пристрелялся",
      "следующий раз будет точнее",
      "ты увернулся буквально чудом",
      "запомню этот приём"
    ,
      "ОЙ, МИМО! НО Я ЕЩЁ УЧУСЬ!",
      "ХИТРО, НО В СЛЕДУЮЩИЙ РАЗ ПОПАДУ!",
      "ТЫ СЛИШКОМ БЫСТРО ДЁРГАЕШЬСЯ!",
      "ЭТО БЫЛО СЛУЧАЙНО, Я ПРОСТО ПРИЦЕЛИВАЮСЬ!",
      "НЕ РАДУЙСЯ, Я ЕЩЁ НЕ ЗАКОНЧИЛ!"
    ,
    [
      { variants: ["да перестань менять направление", "ты всё время меняешь скорость", "неужели ты всегда так быстро двигаешься?", "ты слишком резко меняешь направление"] },
      "да стой ты!",
      "опять промахнулся…",
      "не уворачивайся!",
      "это ещё не конец.",
      "я почти тебя поймал!",
      "хватит дёргаться!",
      { variants: ["в следующий раз не уйдёшь.", "в следующий раз я тебя не упущу.", "ещё одна попытка — и ты не увернёшься."] },
      { text: "ну и ловкий же ты.", rarity: "rare" }
    ,
      "да как ты это сделал?",
      { text: "мне нужно целиться внимательнее", rarity: "rare" },
      { variants: ["ты слишком резко меняешь направление", "ты всё время меняешь курс", "не вертись так резко, я не успеваю"] },
      "это был случайный промах",
      { text: "я ещё не закончил погоню", rarity: "rare" }
    ,
      "я был уверен, что попаду",
      { text: "ты специально ждёшь выстрела?", rarity: "rare" },
      "мне нужно действовать хитрее",
      { text: "этот манёвр я не ожидал", rarity: "rare" },
      "ты опять оказался быстрее",
      { text: "я почти предугадал твой путь", rarity: "rare" },
      { text: "попробую поймать тебя на развороте", rarity: "rare" },
      "так, теперь я внимательнее",
      "не радуйся раньше времени",
      "ты заставляешь меня нервничать",
      "я уже привыкну к твоим выкрутасам",
      "мой прицел сбился из-за тебя",
      "ещё один такой манёвр — и всё",
      "я не собираюсь прекращать стрельбу",
      "тебе просто повезло",
      "я обязательно подберу момент",
      { text: "паутина прошла совсем рядом", rarity: "rare" },
      { text: "ты слишком хорошо уворачиваешься", rarity: "rare" },
      { text: "следующий выстрел будет неожиданным", rarity: "rare" }
    ,
      { text: "ты опять меня перехитрил", rarity: "rare" },
      "я промахнулся из-за твоего финта",
      "не думай, что я растерялся",
      { text: "попробую предсказать следующий рывок", rarity: "rare" },
      "я был совсем рядом",
      "этот манёвр оказался неожиданным",
      { text: "я почти закрыл тебе путь", rarity: "rare" },
      { text: "мне нужно стрелять на опережение", rarity: "rare" },
      { text: "ты заставляешь меня менять тактику", rarity: "rare" },
      "я не собираюсь отпускать тебя",
      "в следующий раз не дам тебе развернуться",
      { text: "ты слишком ловко петляешь", rarity: "rare" },
      { text: "я запомнил направление твоего рывка", rarity: "rare" },
      "мой следующий выстрел будет хитрее",
      "я снова попробую поймать момент",
      "этот промах ничего не меняет",
      { text: "ты просто выиграл несколько секунд", rarity: "rare" },
      "паутина ещё не закончилась"
    ,
      { text: "А НУ СТОЙ, Я ТОЛЬКО НАЧАЛ ЦЕЛИТЬСЯ!", rarity: "veryRare" },
      { text: "ТЫ ЧТО, СПЕЦИАЛЬНО МНЕ МЕШАЕШЬ?!", rarity: "veryRare" },
      "ЛАДНО, ПРИЗНАЮ, ЭТО БЫЛ НЕ ЛУЧШИЙ ВЫСТРЕЛ!",
      "В СЛЕДУЮЩИЙ РАЗ Я УЧТУ ТВОИ ФОКУСЫ!",
      { text: "ДА КАК ТЫ УХИТРИЛСЯ УВЕРНУТЬСЯ?!", rarity: "veryRare" }
    ,
    [
      { text: "КАК ТЫ УСПЕЛ СМЕНИТЬ НАПРАВЛЕНИЕ?!", rarity: "rare", variants: ["КАК ТЫ УСПЕЛ СМЕНИТЬ НАПРАВЛЕНИЕ?!", "ТЫ СЛИШКОМ ЧАСТО МЕНЯЕШЬ КУРС!", "ТЫ СЛИШКОМ ЧАСТО МЕНЯЕШЬ ТРАЕКТОРИЮ!"] },
      "ЧТО?! Как ты увернулся?!",
      "да перестань уворачиваться!",
      "я же прямо в тебя целился!",
      "ещё раз — и точно попаду!",
      "не испытывай меня!",
      { text: "ты издеваешься своей ловкостью?!", rarity: "rare" },
      { text: "так, теперь я разозлился ещё сильнее.", rarity: "rare" },
      { text: "больше не промахнусь!", rarity: "rare" }
    ,
      { text: "ТЫ СНОВА УШЁЛ ОТ ПАУТИНЫ!", rarity: "rare" },
      "МОЯ ТОЧНОСТЬ СЕГОДНЯ МЕНЯ ПОДВОДИТ!",
      { text: "Я УЖЕ ПОДСТРОИЛСЯ ПОД ТВОИ ДВИЖЕНИЯ!", rarity: "rare" },
      { text: "НЕ ДУМАЙ, ЧТО Я СДАЛСЯ!", rarity: "veryRare" },
      { text: "СЛЕДУЮЩИЙ ВЫСТРЕЛ БУДЕТ БЫСТРЕЕ!", rarity: "rare" }
    ,
      { text: "Я ВИДЕЛ ТВОЙ МАНЁВР, НО НЕ УСПЕЛ!", rarity: "rare" },
      { text: "ТЫ ИЗДЕВАЕШЬСЯ НАД МОИМ ПРИЦЕЛОМ!", rarity: "rare" },
      { text: "МОЯ ПАУТИНА ПРОШЛА В ПАРЕ ПИКСЕЛЕЙ!", rarity: "rare" },
      { text: "НЕ СМЕЙ СЧИТАТЬ ЭТО ПОБЕДОЙ!", rarity: "veryRare" },
      "Я УЖЕ ПОНЯЛ ТВОЮ ТАКТИКУ!",
      { variants: ["Я ПОЧТИ ПЕРЕКРЫЛ ТЕБЕ ПУТЬ!", "Я ЧУТЬ НЕ ОТРЕЗАЛ ТЕБЕ ДОРОГУ!", "ТВОЙ МАРШРУТ ПОЧТИ БЫЛ МОИМ!"] },
      { text: "ЭТОТ ПРОМАХ МЕНЯ ТОЛЬКО РАЗОЗЛИЛ!", rarity: "rare" },
      { text: "Я СЕЙЧАС ПОДСТРОЮСЬ ПОД ТВОЮ СКОРОСТЬ!", rarity: "rare" },
      "НЕ ДУМАЙ, ЧТО Я УСТАЛ!",
      { text: "ТЫ НЕ МОЖЕШЬ ВЕЧНО УХОДИТЬ ОТ ВЫСТРЕЛОВ!", rarity: "veryRare" },
      "Я ВЫСТРЕЛЮ СНОВА, И ОЧЕНЬ СКОРО!",
      "ТВОЯ УДАЧА НЕ БЕСКОНЕЧНА!",
      "Я УЖЕ ГОТОВЛЮ СЛЕДУЮЩУЮ ПАУТИНУ!",
      { text: "ТЫ ВЫВОДИШЬ МЕНЯ ИЗ СЕБЯ КАЖДЫМ УКЛОНЕНИЕМ!", rarity: "rare" },
      { text: "Я НЕ ДАМ ТЕБЕ ПЕРЕВЕСТИ ДУХ!", rarity: "rare" },
      "СЛЕДУЮЩИЙ ВЫСТРЕЛ БУДЕТ ПО ТВОЕМУ МАРШРУТУ!",
      "Я ЗАПОМНИЛ, КАК ТЫ УВОРАЧИВАЕШЬСЯ!",
      "ЭТО БЫЛА ПОСЛЕДНЯЯ ЛЁГКАЯ ПОБЕДА!"
    ,
      "ТЫ ОПЯТЬ ИСЧЕЗ В ПОСЛЕДНЮЮ СЕКУНДУ!",
      { text: "Я УЖЕ ПОЧТИ ЗАКРЫЛ ТВОЙ МАРШРУТ!", rarity: "rare" },
      "КАК МОЖНО ТАК БЫСТРО МЕНЯТЬ КУРС?!",
      "ТЫ СПЕЦИАЛЬНО ЛОМАЕШЬ МОЙ ПРИЦЕЛ!",
      "Я СЛИШКОМ ХОРОШО ВИЖУ ТВОИ УЛОВКИ!",
      "ЭТОТ УВОРОТ МЕНЯ НЕ ОСТАНОВИТ!",
      { text: "Я ПЕРЕСТРОЮСЬ И ПОПАДУ В СЛЕДУЮЩИЙ РАЗ!", rarity: "rare" },
      "ТЫ УХОДИШЬ ОТ ПАУТИНЫ В ПОСЛЕДНИЙ МОМЕНТ!",
      "МОЯ ПАУТИНА БЫЛА ТАК БЛИЗКО!",
      "НЕ ДУМАЙ, ЧТО Я ПОТЕРЯЛ ТВОЙ СЛЕД!",
      "Я УЖЕ ПРЕДУСМОТРЕЛ ТВОЙ СЛЕДУЮЩИЙ МАНЁВР!",
      "Я НЕ ДАМ ТЕБЕ ПЕРЕХВАТИТЬ ИНИЦИАТИВУ!",
      "СЕЙЧАС Я ВОЗЬМУ ТЕБЯ НА ПРИЦЕЛ ЗАНОВО!",
      { text: "ЭТОТ ПРОМАХ ТОЛЬКО УСИЛИЛ МОЮ ЗЛОСТЬ!", rarity: "rare" },
      "ТЫ НЕ МОЖЕШЬ УВОРАЧИВАТЬСЯ БЕСКОНЕЧНО!",
      "Я УЖЕ ГОТОВЛЮ НОВЫЙ ВЫСТРЕЛ!",
      "ТВОЙ СЛЕДУЮЩИЙ ПОВОРОТ ТЕБЯ НЕ СПАСЁТ!",
      { text: "Я ПОЧТИ ПРИЖАЛ ТЕБЯ К КРАЮ!", rarity: "rare" },
      "НЕ СМЕЙ ДУМАТЬ, ЧТО Я СДАЛСЯ!"
    ,
      "НЕ УВЕРЕН, ЧТО ТЫ СМОЖЕШЬ УВОРАЧИВАТЬСЯ ВЕЧНО!",
      "Я УЖЕ ПОДСТРАИВАЮСЬ ПОД ТВОИ ДВИЖЕНИЯ!",
      "ЭТОТ ПРОМАХ ТЕБЕ ЕЩЁ АУКНЕТСЯ!",
      "ТЫ МЕНЯ ОТВЛЁК, НО БОЛЬШЕ НЕ ПОЛУЧИТСЯ!",
      "Я ПОЧТИ ПОПАЛ, НЕ ДЕЛАЙ ВИД, ЧТО НЕТ!"
    ,
    [
      { variants: ["Я УЖЕ НЕ ВЫНОШУ ЭТИХ ПРОМАХОВ!", "ЭТОТ ПРОМАХ БУДЕТ ОТОМЩЁН!", "ЭТОТ ПРОМАХ СТАНЕТ МОИМ ПОСЛЕДНИМ!"] },
      "КАК ТЫ УВЕРНУЛСЯ?!",
      { text: "#@%$! ДА СТОЙ ТЫ НА МЕСТЕ!", rarity: "rare" },
      { text: "НЕВОЗМОЖНО ПРОМАХНУТЬСЯ ТАК СИЛЬНО!", rarity: "rare" },
      { variants: ["Я ТЕБЯ ВСЁ РАВНО ДОСТАНУ!!! #@%$!", "ТЫ ОТ МЕНЯ НЕ УСКОЛЬЗНЁШЬ!!! #@%$!", "Я ДОТЯНУСЬ ДО ТЕБЯ, ЧЕГО БЫ ЭТО НИ СТОИЛО!!! #@%$!"] },
      { text: "ХВАТИТ УВОРАЧИВАТЬСЯ!", rarity: "rare" },
      "ДА ЧТО ТЫ ТАКОЕ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!",
      "СЛЕДУЮЩАЯ ПАУТИНА БУДЕТ ТВОЕЙ!",
      "#@%$! Я УЖЕ ПОЧТИ ПОПАЛ!"
    ,
      "ЭТО БЫЛ ПОСЛЕДНИЙ ПРОМАХ, ЯСНО?!",
      "Я ПЕРЕХВАЧУ ТЕБЯ НА СЛЕДУЮЩЕМ ПОВОРОТЕ!!! #@%$!",
      { text: "ТВОИ УКЛОНЕНИЯ МЕНЯ НЕ СПАСУТ ОТ ЯРОСТИ!", rarity: "rare" },
      { text: "Я УЖЕ ВЫЧИСЛИЛ ТВОЮ ТРАЕКТОРИЮ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!", rarity: "rare" },
      { text: "ТЕПЕРЬ Я БУДУ ЦЕЛИТЬСЯ ЕЩЁ ЖЁСТЧЕ!", rarity: "rare" }
    ,
      { text: "#@%$! ТЫ НЕ МОЖЕШЬ ИЗБЕЖАТЬ КАЖДОЙ ПАУТИНЫ!", rarity: "rare" },
      "Я УЖЕ НА ПРЕДЕЛЕ ИЗ-ЗА ТВОИХ УКЛОНЕНИЙ!",
      { text: "ДА КАК ТЫ УСПЕВАЕШЬ УХОДИТЬ!!! #@%$!", rarity: "rare" },
      "МОЯ ЯРОСТЬ СЕЙЧАС ПРЕВРАТИТСЯ В ШТОРМ!",
      { text: "Я БУДУ СТРЕЛЯТЬ ДО ПОСЛЕДНЕГО — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!", rarity: "rare" },
      "ТВОИ ДВИЖЕНИЯ БОЛЬШЕ НЕ БУДУТ СЮРПРИЗОМ!",
      "#@%$! Я ПОЙМАЮ ТЕБЯ НА СЛЕДУЮЩЕМ РЫВКЕ!",
      { text: "ХВАТИТ УНИЖАТЬ МОЮ МЕТКОСТЬ!", rarity: "rare" },
      { text: "Я УЖЕ НЕ В СОСТОЯНИИ СПОКОЙНО ПРОМАХИВАТЬСЯ!!! #@%$!", rarity: "rare" },
      "ТЫ СЛИШКОМ ДОЛГО УХОДИШЬ ОТ РАСПЛАТЫ!",
      { text: "СЛЕДУЮЩАЯ ПАУТИНА ПЕРЕКРОЕТ ТЕБЕ ПУТЬ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!", rarity: "rare" },
      "Я ЦЕЛЮСЬ ТУДА, КУДА ТЫ ЕЩЁ НЕ ДВИНУЛСЯ!",
      { text: "#@%$! ТЕПЕРЬ Я БУДУ ПРЕДУГАДЫВАТЬ ТВОИ РЫВКИ!", rarity: "rare" },
      { text: "ТЫ ЗАСТАВИЛ МЕНЯ ЗАБЫТЬ ПРО ОТДЫХ!!! #@%$!", rarity: "rare" },
      "Я НЕ СДАМСЯ ИЗ-ЗА ПАРЫ УКЛОНЕНИЙ!",
      { text: "МОЙ СЛЕДУЮЩИЙ ВЫСТРЕЛ БУДЕТ БЕЗ ПРЕДУПРЕЖДЕНИЯ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!", rarity: "rare" },
      "Я УЖЕ НЕ ВИЖУ НИЧЕГО, КРОМЕ ТВОЕГО КУРСОРА!",
      { text: "#@%$! ТЫ ПОЖАЛЕЕШЬ, ЧТО ТАК ХОРОШО УВОРАЧИВАЕШЬСЯ!", rarity: "rare" },
      "Я ДОБЕРУСЬ ДО ТЕБЯ, ЧЕГО БЫ МНЕ ЭТО НИ СТОИЛО!"
    ,
      { text: "ТЫ ДУМАЕШЬ, ЧТО МОЖЕШЬ ИЗМОТАТЬ МЕНЯ УКЛОНЕНИЯМИ!!! #@%$!", rarity: "rare" },
      "ТВОЙ КУРСОР НЕ БУДЕТ ВЕЧНО УСКОЛЬЗАТЬ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!",
      "Я ПЕРЕКРОЮ ТЕБЕ ВСЕ ВОЗМОЖНЫЕ ПУТИ!",
      "#@%$! ДАЖЕ МОЙ САМЫЙ БЫСТРЫЙ ВЫСТРЕЛ ТЕБЯ НЕ ДОГОНЯЕТ?!",
      "Я ВЫЧИСЛЮ ТВОЙ СЛЕДУЮЩИЙ РЫВОК!",
      "ТЕПЕРЬ Я БУДУ СТРЕЛЯТЬ ТУДА, ГДЕ ТЫ ОКАЖЕШЬСЯ!!! #@%$!",
      "ТЫ ПРЕВРАТИЛ МОЮ ОХОТУ В КОШМАР!",
      "Я НЕ ПОЗВОЛЮ ТЕБЕ СНОВА УЙТИ — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!",
      "#@%$! Я УЖЕ НАВЁЛСЯ НА ТВОЙ СЛЕДУЮЩИЙ ШАГ!",
      "ХВАТИТ ИЗДЕВАТЬСЯ НАД МОЕЙ МЕТКОСТЬЮ!",
      "ТВОЯ ЛОВКОСТЬ НЕ СПАСЁТ ТЕБЯ ОТ МОЕЙ ЯРОСТИ!!! #@%$!",
      "Я БУДУ ПРЕДУГАДЫВАТЬ КАЖДОЕ ТВОЁ ДВИЖЕНИЕ!",
      "ДАЖЕ ЕСЛИ ПРОМАХНУСЬ, Я ВЫСТРЕЛЮ СНОВА — ДА ЧТО ЗА #@%$ ПРОИСХОДИТ?!",
      "ТЫ НЕ ОСТАВИЛ МНЕ НИ ОДНОГО СПОКОЙНОГО МГНОВЕНИЯ!",
      "#@%$! Я ПОЙМАЮ ТЕБЯ НА НЕОЖИДАННОМ ПОВОРОТЕ!",
      "МОЯ ПАУТИНА УЖЕ ЛЕТИТ В ТВОЮ СТОРОНУ!",
      "Я НЕ ОТСТУПЛЮ ПОСЛЕ ТАКОГО ПРОМАХА!!! #@%$!",
      "СЛЕДУЮЩИЙ ВЫСТРЕЛ БУДЕТ МОИМ ОТВЕТОМ!"
    ,
      { text: "КАКОГО ЧЁРТА ТЫ ОПЯТЬ УВЕРНУЛСЯ?! #@%$!", rarity: "veryRare" },
      { text: "ДА СТОЙ ТЫ, ЧЁРТ ТЕБЯ ПОБЕРИ!!!", rarity: "veryRare" },
      { text: "МОЯ ПАУТИНА НЕ ДОЛЖНА ПРОМАХИВАТЬСЯ!!! #@%$!", rarity: "veryRare" },
      "ТЫ ИЗДЕВАЕШЬСЯ НАД МОЕЙ МЕТКОСТЬЮ?!",
      { text: "СЛЕДУЮЩИЙ ВЫСТРЕЛ БУДЕТ ПОСЛЕДНИМ ДЛЯ ТВОЕЙ СВОБОДЫ!!! #@%$!", rarity: "veryRare" }
    
  ];

  // Each phrase may later be tagged as common, rare, or veryRare.
  // Plain strings remain common until the lists are classified in the next step.
  const tauntRarityWeights = { common: 1, rare: 0.25, veryRare: 0.06 };
  function chooseTaunt(list) {
    if (!Array.isArray(list) || list.length === 0) return "";
    const weighted = list.map(entry => {
      const item = typeof entry === "string" ? { text: entry, rarity: "common" } : entry;
      const variants = Array.isArray(item.variants) ? item.variants : [item.text];
      return {
        variants: variants.filter(text => typeof text === "string" && text.length > 0),
        weight: tauntRarityWeights[item.rarity] ?? tauntRarityWeights.common
      };
    }).filter(item => item.variants.length > 0 && item.weight > 0);
    if (!weighted.length) return "";
    const totalWeight = weighted.reduce((sum, item) => sum + item.weight, 0);
    let roll = Math.random() * totalWeight;
    for (const item of weighted) {
      roll -= item.weight;
      if (roll < 0) return item.variants[Math.floor(Math.random() * item.variants.length)];
    }
    const last = weighted[weighted.length - 1].variants;
    return last[Math.floor(Math.random() * last.length)];
  }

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
    trapped = true;
    trapPoint = { ...impactPoint };
    const tauntTier = Math.min(3, Math.floor(spiderHeat / 25));
    const tierTaunts = spiderTauntsByTier[tauntTier];
    spiderTaunt = { text: chooseTaunt(tierTaunts), startedAt: now, duration: 2600 };
    spiderHeat = Math.max(0, spiderHeat - 10);
    trapClicksRemaining = 6;
    trapExpiresAt = now + 10000;
    lastWebShotAt = now;
    webShot = null;

    // Hide the real pointer only after the projectile catches it.
    trapCursorStyle = document.createElement("style");
    trapCursorStyle.dataset.spiderTrapCursor = "true";
    document.body.classList.add("spider-trap-active");
    trapCursorStyle.textContent = `
      *, *::before, *::after { cursor: none !important; }
      body.spider-trap-active > :not(canvas.dom-spider-overlay) {
        filter: blur(2.5px);
        transition: filter 180ms ease;
      }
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
        const missTaunts = spiderMissTauntsByTier[missTier];
        spiderTaunt = {
          text: chooseTaunt(missTaunts),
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
      ctx.lineWidth = 2.8; ctx.setLineDash([5,6]);
      const aimDx = cursor.x - rx, aimDy = cursor.y - ry;
      const aimLength = Math.hypot(aimDx, aimDy) || 1;
      const aimEnd = {
        x: cursor.x + aimDx / aimLength * config.webOvershootDistance,
        y: cursor.y + aimDy / aimLength * config.webOvershootDistance
      };
      ctx.beginPath(); ctx.moveTo(rx,ry); ctx.lineTo(aimEnd.x,aimEnd.y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = "rgba(190,207,255,.7)";
      ctx.beginPath(); ctx.arc(aimEnd.x, aimEnd.y, 7, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = "rgba(190,207,255,.9)";
      ctx.beginPath(); ctx.arc(rx,ry,5+p*3,0,Math.PI*2); ctx.fill();
    } else if (webShot.projectile) {
      const shot = webShot.projectile;
      const alpha = webShot.phase === "fade" ? 1-clamp((now-webShot.fadeStartedAt)/280,0,1) : 1;
      const angle = Math.atan2(shot.y-shot.previousY, shot.x-shot.previousX);
      ctx.globalAlpha = alpha;
      ctx.translate(shot.x, shot.y); ctx.rotate(angle); ctx.scale(4, 4);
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

    // The web stays attached to the point where the shot landed.
    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(191, 207, 255, .82)";
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(body.x, body.y);
    ctx.quadraticCurveTo(
      (body.x + trapPoint.x) * 0.5 + Math.sin(now / 180) * 9,
      (body.y + trapPoint.y) * 0.5 + Math.cos(now / 210) * 9,
      trapPoint.x,
      trapPoint.y
    );
    ctx.stroke();

    const dx = trapPoint.x - body.x;
    const dy = trapPoint.y - body.y;
    const length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length;
    const ny = dx / length;
    ctx.strokeStyle = "rgba(210, 220, 255, .42)";
    ctx.lineWidth = 1.8;
    for (let i = -2; i <= 2; i++) {
      ctx.beginPath();
      ctx.moveTo(trapPoint.x, trapPoint.y);
      ctx.lineTo(trapPoint.x - dx * 0.13 + nx * i * 11, trapPoint.y - dy * 0.13 + ny * i * 11);
      ctx.stroke();
    }

    // Keep the caught pointer at its original size.
    ctx.translate(trapPoint.x, trapPoint.y);
    // Draw a frozen pointer glyph at the impact point, not at the live mouse.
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

    // Only the web's impact ring is enlarged; the pointer itself stays unchanged.
    ctx.save();
    ctx.scale(4, 4);
    ctx.strokeStyle = `rgba(224, 232, 255, ${pulse})`;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.arc(8, 12, 34 + Math.sin(now / 150) * 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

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
    ctx.globalAlpha = 1 - progress * 0.12;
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
      const candidate = fleeing ? null : nearestWord(desired, leg.length * 0.55, exclude);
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
    const sizeScale = spiderHeat >= 75 ? 2 : spiderHeat >= 50 ? 1.7 : spiderHeat >= 25 ? 1.4 : 1;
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
    if (document.hidden) {
      saveState();
      if (saveTimer) {
        window.clearInterval(saveTimer);
        saveTimer = 0;
      }
    } else if (!saveTimer) {
      if (!document.hidden) saveTimer = window.setInterval(saveState, saveIntervalMs);
    }
    const programmerExpanded = document.fullscreenElement === document.querySelector(".programmer-workspace-shell");
    const shouldPause = document.hidden || motionPreference.matches || editorActive || programmerExpanded;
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
    if (event.button !== 0 || dragging || distance(body, { x: event.clientX, y: event.clientY }) > 19) return;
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
    window.removeEventListener("pointerdown", startDragging);
    window.removeEventListener("pointerdown", handleTrapClick, true);
    window.removeEventListener("pointerdown", blockTrapInteraction, true);
    window.removeEventListener("pointerup", blockTrapInteraction, true);
    window.removeEventListener("click", blockTrapInteraction, true);
    window.removeEventListener("mousedown", blockTrapInteraction, true);
    window.removeEventListener("mouseup", blockTrapInteraction, true);
    window.removeEventListener("auxclick", blockTrapInteraction, true);
    window.removeEventListener("contextmenu", blockTrapInteraction, true);
    if (trapCursorStyle) trapCursorStyle.remove();
    returningCursor = null;
    document.body.classList.remove("spider-trap-active");
    window.removeEventListener("pointerup", stopDragging);
    window.removeEventListener("pointercancel", stopDragging);
    window.removeEventListener("pointerleave", clearCursor);
    window.removeEventListener("blur", clearCursor);
    document.removeEventListener("visibilitychange", syncAnimationState);
    document.removeEventListener("focusin", handleEditorFocus);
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
  window.addEventListener("pointerdown", handleTrapClick, true);
  window.addEventListener("pointerdown", blockTrapInteraction, true);
  window.addEventListener("pointerup", blockTrapInteraction, true);
  window.addEventListener("click", blockTrapInteraction, true);
  window.addEventListener("mousedown", blockTrapInteraction, true);
  window.addEventListener("mouseup", blockTrapInteraction, true);
  window.addEventListener("auxclick", blockTrapInteraction, true);
  window.addEventListener("contextmenu", blockTrapInteraction, true);
  window.addEventListener("pointerdown", startDragging);
  window.addEventListener("pointerup", stopDragging);
  window.addEventListener("pointercancel", stopDragging);
  window.addEventListener("pointerleave", clearCursor, { passive: true });
  window.addEventListener("blur", clearCursor);
  document.addEventListener("visibilitychange", syncAnimationState);
  document.addEventListener("fullscreenchange", syncAnimationState);
  document.addEventListener("focusin", handleEditorFocus);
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
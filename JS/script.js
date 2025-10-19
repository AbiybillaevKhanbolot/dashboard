/**
 * script.js
 * Источник: https://www.cbr-xml-daily.ru/daily_json.js
 * Минималистичный дашборд с конвертером, карточками и графиком.
 */

const API = "https://www.cbr-xml-daily.ru/daily_json.js";
const POPULAR = ["USD", "EUR", "KGS", "GBP", "CNY"]; // покажем наиболее интересные
const HISTORY_KEY = "currency_history_v1";
const META_KEY = "currency_meta_v1";

let dataCache = null;
let chart = null;
let autoInterval = null;

// UI элементы
const lastUpdateEl = document.getElementById("lastUpdate");
const refreshBtn = document.getElementById("refreshBtn");
const cardsContainer = document.getElementById("cards");
const fromSelect = document.getElementById("fromCur");
const toSelect = document.getElementById("toCur");
const cardBaseSelect = document.getElementById("cardBase");
const intervalSelect = document.getElementById("intervalSelect");
const amountInput = document.getElementById("amount");
const convertBtn = document.getElementById("convertBtn");
const resultEl = document.getElementById("result");
const swapBtn = document.getElementById("swap");
const chartCtx = document.getElementById("chartMain").getContext("2d");
const legendEl = document.getElementById("legend");

// ---------- Helpers ----------
function nowISO() { return new Date().toLocaleString(); }
function saveMeta(obj){ localStorage.setItem(META_KEY, JSON.stringify(obj)); }
function loadMeta(){ try { return JSON.parse(localStorage.getItem(META_KEY)) || {}; } catch(e){return{}} }

// Источники курсов: вернёт объект, где ключ = код валюты, value = рубли за 1 единицу валюты
function buildRatesMap(apiJson) {
  const rates = {};
  // Добавим базовую RUB:
  rates["RUB"] = 1.0;
  if (apiJson && apiJson.Valute) {
    for (const code in apiJson.Valute) {
      const v = apiJson.Valute[code];
      // v.Value = стоимость Nominal единиц валюты в рублях
      // рубли за 1 единицу валюты = Value / Nominal
      rates[code] = v.Value / v.Nominal;
    }
  }
  return rates;
}

// Конвертация A -> B: amount * (rateA_rub / rateB_rub)
function convertAmount(amount, rates, from, to) {
  if (!rates[from] || !rates[to]) return null;
  const a = Number(amount);
  if (isNaN(a)) return null;
  const inTarget = a * (rates[from] / rates[to]);
  return inTarget;
}

// Динамическая длина истории (максимум точек)
const MAX_POINTS = 20;

// Сохранение истории в localStorage (структура: { dates:[], history: {USD:[], EUR:[], ...} })
function saveHistory(history) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
}
function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || {dates:[], history:{}}; }
  catch(e) { return {dates:[], history:{}}; }
}

// Добавить точку в историю (скользящий буфер)
function pushHistoryPoint(hist, key, value, timeLabel) {
  if (!hist.history[key]) hist.history[key] = [];
  hist.history[key].push(value);
  if (hist.history[key].length > MAX_POINTS) hist.history[key].shift();

  hist.dates.push(timeLabel);
  if (hist.dates.length > MAX_POINTS) hist.dates.shift();
}

// ---------- UI Rendering ----------
function populateSelects(codes) {
  const codesSorted = codes.slice().sort();
  for (const sel of [fromSelect, toSelect, cardBaseSelect]) {
    sel.innerHTML = "";
    for (const c of codesSorted) {
      const opt = document.createElement("option");
      opt.value = c;
      opt.textContent = c;
      sel.appendChild(opt);
    }
  }
  // Начальные значения
  fromSelect.value = "USD" in codes ? "USD" : codesSorted[0];
  toSelect.value = "RUB";
  cardBaseSelect.value = "RUB";
}

function renderCards(rates, base = "RUB") {
  cardsContainer.innerHTML = "";
  const keys = POPULAR.concat(Object.keys(rates)).filter((v, i, a) => a.indexOf(v) === i);
  // мы покажем только уникальные и существующие
  const shown = POPULAR.filter(k => rates[k] || k === "RUB");
  for (const code of shown) {
    const val = rates[code] ? (rates[code] / rates[base]) : null;
    const container = document.createElement("div");
    container.className = "mini";
    container.innerHTML = `
      <div class="code">${code} → ${base}</div>
      <div class="val">${val ? (+val).toFixed(4) : "—"}</div>
      <div class="diff small">${code === base ? "1.0000" : "актуально"}</div>
    `;
    cardsContainer.appendChild(container);
  }
}

// Рисуем/обновляем общий график (несколько валют сразу)
function updateMainChart(history, ratesToShow = ["USD","EUR","KGS"]) {
  const labels = history.dates || [];
  const datasets = [];
  const palette = ["#2563eb","#10b981","#ef4444","#7c3aed","#f59e0b"];

  ratesToShow.forEach((code, idx) => {
    const arr = history.history[code] || [];
    datasets.push({
      label: code,
      data: arr,
      borderColor: palette[idx % palette.length],
      tension: 0.25,
      fill: false,
      pointRadius: 2,
    });
  });

  if (chart) chart.destroy();
  chart = new Chart(chartCtx, {
    type: "line",
    data: { labels, datasets },
    options: {
      responsive: true,
      plugins: { legend: { display: false } },
      scales: { y: { beginAtZero: false } }
    }
  });

  // легенда под графиком
  legendEl.innerHTML = ratesToShow.map((c, i) =>
    `<span style="display:inline-flex;align-items:center;gap:6px;margin-right:8px">
       <span style="width:12px;height:8px;background:${palette[i]};display:inline-block;border-radius:2px"></span><b>${c}</b>
     </span>`
  ).join("");
}

// ---------- Основная логика: загрузка данных ----------
async function fetchRates(force=false) {
  // если есть кэш в meta и не force, и время старания < 6 часов — можно использовать
  try {
    const res = await fetch(API, { cache: "no-store" });
    if (!res.ok) throw new Error("Network response not ok");
    const json = await res.json();
    return json;
  } catch (err) {
    console.warn("Ошибка при fetch:", err);
    throw err;
  }
}

async function refreshAll(force=false) {
  try {
    refreshBtn.disabled = true;
    refreshBtn.textContent = "⟳ ...";

    const apiJson = await fetchRates(force);
    dataCache = apiJson;
    const rates = buildRatesMap(apiJson);

    // обновим lastUpdate
    const t = apiJson.Date ? new Date(apiJson.Date).toLocaleString() : nowISO();
    lastUpdateEl.textContent = t;

    // populate selects (once)
    const codes = Object.keys(rates);
    populateSelects(codes);

    // Render cards (base from select)
    const base = cardBaseSelect.value || "RUB";
    renderCards(rates, base);

    // Обновление истории: берем историю из localStorage и добавляем точку для каждой показываемой валюты
    const hist = loadHistory();
    const timeLabel = new Date().toLocaleTimeString();
    const keysToRecord = Object.keys(rates).filter(k => POPULAR.includes(k)).slice(0,5);
    // записываем значения рубли-за-единицу, но для удобства нормируем относительно RUB (то есть 1 валюты -> рубли)
    for (const k of keysToRecord) {
      const val = rates[k] || null;
      if (val !== null) {
        // сохраняем в истории как значение в рублях (или в относительных единицах)
        pushHistoryPoint(hist, k, +(val).toFixed(4), timeLabel);
      }
    }
    saveHistory(hist);

    // Обновляем график (берём первые 3 популярные если есть)
    updateMainChart(hist, keysToRecord.slice(0,3));

    // Сохраним мета-инфо
    saveMeta({ updated: Date.now(), apiDate: apiJson.Date });

    // enable UI
    refreshBtn.disabled = false;
    refreshBtn.textContent = "⟳ Обновить";
  } catch (e) {
    refreshBtn.disabled = false;
    refreshBtn.textContent = "⟳ Обновить";
    lastUpdateEl.textContent = "Ошибка загрузки";
    console.error(e);
  }
}

// ---------- События UI ----------
refreshBtn.addEventListener("click", () => refreshAll(true));

convertBtn.addEventListener("click", doConvert);
amountInput.addEventListener("keydown", (e) => { if (e.key === "Enter") doConvert(); });

swapBtn.addEventListener("click", () => {
  const a = fromSelect.value;
  fromSelect.value = toSelect.value;
  toSelect.value = a;
});

function doConvert(){
  const amount = Number(amountInput.value);
  if (isNaN(amount)) { resultEl.textContent = "Ошибка"; return; }
  // используем текущий dataCache
  if (!dataCache) { resultEl.textContent = "Данные не загружены"; return; }
  const rates = buildRatesMap(dataCache);
  const from = fromSelect.value;
  const to = toSelect.value;
  const out = convertAmount(amount, rates, from, to);
  if (out === null) resultEl.textContent = "—";
  else resultEl.textContent = `${(+out).toFixed(4)} ${to}`;
}

// изменение базовой валюты карточек
cardBaseSelect.addEventListener("change", () => {
  if (!dataCache) return;
  renderCards(buildRatesMap(dataCache), cardBaseSelect.value);
});

// интервал авто-обновления
intervalSelect.addEventListener("change", () => {
  setAutoInterval(Number(intervalSelect.value));
});

// ---------- Авто-интервал ----------
function setAutoInterval(ms) {
  if (autoInterval) {
    clearInterval(autoInterval);
    autoInterval = null;
  }
  if (ms > 0) {
    autoInterval = setInterval(() => refreshAll(false), ms);
  }
}

// ---------- Инициализация ----------
(async function init(){
  // загрузка сохранённой истории в график
  const hist = loadHistory();
  if (hist && hist.dates && hist.dates.length) {
    updateMainChart(hist, Object.keys(hist.history).slice(0,3));
  }

  // если есть мета инфо и он свежий — всё равно попытаемся обновить (API даёт ежедневную актуальность),
  // но не критично если не получилось — у нас history из localStorage
  try { await refreshAll(false); } catch(e) { console.warn("Initial refresh failed"); }

  // стартовый авто-интервал (по умолчанию 10 минут)
  setAutoInterval(Number(intervalSelect.value));
})();

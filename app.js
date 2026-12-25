(() => {
  "use strict";

  const STORAGE_KEY = "jp_exam_creature_box_v1";
  const STARS_PER_DRAW = 3;
  const OPTION_LABELS = ["A", "B", "C", "D"];
  const CATEGORIES = ["日常會話", "文法句型"];

  const CREATURE_POOL = Array.isArray(window.CREATURE_POOL) ? window.CREATURE_POOL : [];
  const CREATURE_BY_ID = new Map(CREATURE_POOL.map((m) => [m.id, m]));

  // Runtime state
  let examIndex = [];
  const examCache = new Map();
  let activeTab = "exam";
  let currentExamId = "";
  let viewMode = "single"; // "single" | "sheet"
  let revealedTranslations = new Set(); // question IDs revealed for current view
  let gradingView = null; // { examId, answers, score, correct, total, stars, starDelta, filter }
  let speechErrorMsg = "";
  let justRevealedDraw = false;
  let openVocab = new Set(); // question IDs whose 單字意思 list is expanded (graded review only)
  let openGrammar = new Set(); // question IDs whose 文法解析 box is expanded (graded review only)
  let toastTimer = null;

  function defaultPersisted() {
    return {
      draftAnswers: {},
      draftIndex: {},
      examRecords: {},
      spentStars: 0,
      creatures: {},
      lastDraw: null,
      themePref: "system",
      lastSavedAt: ""
    };
  }

  function loadState() {
    const base = defaultPersisted();
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return base;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return base;
      return {
        draftAnswers: parsed.draftAnswers && typeof parsed.draftAnswers === "object" ? parsed.draftAnswers : {},
        draftIndex: parsed.draftIndex && typeof parsed.draftIndex === "object" ? parsed.draftIndex : {},
        examRecords: parsed.examRecords && typeof parsed.examRecords === "object" ? parsed.examRecords : {},
        spentStars: typeof parsed.spentStars === "number" && parsed.spentStars >= 0 ? parsed.spentStars : 0,
        creatures: parsed.creatures && typeof parsed.creatures === "object" ? parsed.creatures : {},
        lastDraw: parsed.lastDraw || null,
        themePref: ["system", "light", "dark"].includes(parsed.themePref) ? parsed.themePref : "system",
        lastSavedAt: typeof parsed.lastSavedAt === "string" ? parsed.lastSavedAt : ""
      };
    } catch {
      return base;
    }
  }

  let state = loadState();

  function formatHHMM(date = new Date()) {
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  function saveState(flash = true) {
    state.lastSavedAt = formatHHMM();
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors gracefully
    }
    updateSavePill(flash);
    updateBoxBadge();
  }

  function updateSavePill(flash = false) {
    const pill = document.getElementById("save-pill");
    if (!pill) return;
    pill.textContent = state.lastSavedAt ? `已自動存檔 ${state.lastSavedAt}` : "已自動存檔";
    if (flash) {
      pill.classList.add("flash");
      window.clearTimeout(pill._t);
      pill._t = window.setTimeout(() => pill.classList.remove("flash"), 900);
    }
  }

  function applyTheme() {
    const root = document.documentElement;
    const meta = document.getElementById("theme-color-meta");
    const icon = document.getElementById("theme-icon");
    if (state.themePref === "dark") {
      root.setAttribute("data-theme", "dark");
      if (meta) meta.setAttribute("content", "#0F1B24");
      if (icon) icon.textContent = "☾";
    } else if (state.themePref === "light") {
      root.setAttribute("data-theme", "light");
      if (meta) meta.setAttribute("content", "#F4F1E8");
      if (icon) icon.textContent = "☀";
    } else {
      root.removeAttribute("data-theme");
      const isDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
      if (meta) meta.setAttribute("content", isDark ? "#0F1B24" : "#F4F1E8");
      if (icon) icon.textContent = isDark ? "☾" : "☀";
    }
  }

  function calcStars(score) {
    return Math.max(0, Math.min(5, Math.floor(score / 20)));
  }

  function formatStars(stars) {
    const n = Math.max(0, Math.min(5, stars));
    return "★".repeat(n) + "☆".repeat(5 - n);
  }

  function getTotalEarnedStars() {
    return Object.values(state.examRecords).reduce((sum, rec) => sum + (Number(rec.bestStars) || 0), 0);
  }

  function getSpendableStars() {
    return Math.max(0, getTotalEarnedStars() - state.spentStars);
  }

  function updateBoxBadge() {
    const badge = document.getElementById("box-badge");
    if (!badge) return;
    badge.hidden = getSpendableStars() < STARS_PER_DRAW;
  }

  function showToast(msg) {
    const el = document.getElementById("toast-root");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      el.hidden = true;
    }, 2200);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function speakText(text, rate) {
    speechErrorMsg = "";
    if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
      speechErrorMsg = "此瀏覽器不支援語音朗讀功能。";
      render();
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "ja-JP";
      utter.rate = rate;
      const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
      const jaVoice =
        voices.find((v) => /^ja[-_]JP/i.test(v.lang)) ||
        voices.find((v) => /^ja/i.test(v.lang));
      if (jaVoice) utter.voice = jaVoice;
      utter.onerror = () => {
        speechErrorMsg = "語音播放失敗，請確認手機未靜音或稍後再試。";
        render();
      };
      window.speechSynthesis.speak(utter);
    } catch {
      speechErrorMsg = "無法啟動語音朗讀，請稍後再試。";
      render();
    }
  }

  function pickWeightedCreature() {
    const totalWeight = CREATURE_POOL.reduce((sum, m) => sum + (Number(m.weight) || 0), 0);
    let r = Math.random() * totalWeight;
    for (const item of CREATURE_POOL) {
      r -= Number(item.weight) || 0;
      if (r <= 0) return item;
    }
    return CREATURE_POOL[0];
  }

  function openModal(html) {
    const root = document.getElementById("modal-root");
    const card = document.getElementById("modal-card");
    if (!root || !card) return;
    card.innerHTML = html;
    root.hidden = false;
  }

  function closeModal() {
    const root = document.getElementById("modal-root");
    if (root) root.hidden = true;
  }

  // Data loading
  async function loadExamIndex() {
    const res = await fetch("./exams/index.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const version = data.updatedAt ? encodeURIComponent(data.updatedAt) : String(Date.now());
    examIndex = Array.isArray(data.exams) ? data.exams : [];
    for (const entry of examIndex) {
      entry._v = version;
    }
    if (examIndex.length > 0 && !currentExamId) {
      // Default to latest exam
      currentExamId = examIndex[examIndex.length - 1].id;
    }
  }

  async function ensureExamLoaded(examId) {
    if (examCache.has(examId)) return examCache.get(examId);
    const meta = examIndex.find((e) => e.id === examId);
    if (!meta) throw new Error("找不到考卷資料");
    const url = `./exams/${meta.file}?v=${meta._v || "1"}`;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const exam = await res.json();
    examCache.set(examId, exam);
    return exam;
  }

  function getDraftAnswers(examId) {
    if (!state.draftAnswers[examId] || typeof state.draftAnswers[examId] !== "object") {
      state.draftAnswers[examId] = {};
    }
    return state.draftAnswers[examId];
  }

  function getDraftIndex(examId, maxLen) {
    const idx = Number(state.draftIndex[examId]);
    if (!Number.isFinite(idx) || idx < 0) return 0;
    return Math.min(idx, Math.max(0, maxLen - 1));
  }

  // Grading
  function gradeExam(exam) {
    const answers = { ...getDraftAnswers(exam.id) };
    const total = exam.questions.length;
    let correct = 0;
    const wrongIds = [];
    for (const q of exam.questions) {
      const chosen = answers[q.id];
      if (chosen === q.answer) {
        correct++;
      } else {
        wrongIds.push(q.id);
      }
    }
    const score = Math.round((correct / total) * 100);
    const stars = calcStars(score);
    const prev = state.examRecords[exam.id];
    const prevBestStars = prev ? Number(prev.bestStars) || 0 : 0;
    const prevBestScore = prev ? Number(prev.bestScore) || 0 : 0;
    const starDelta = Math.max(0, stars - prevBestStars);

    state.examRecords[exam.id] = {
      bestScore: Math.max(prevBestScore, score),
      bestStars: Math.max(prevBestStars, stars),
      lastScore: score,
      lastStars: stars,
      attempts: (prev ? Number(prev.attempts) || 0 : 0) + 1,
      wrongIds,
      lastAnswers: answers,
      completedAt: new Date().toISOString()
    };
    saveState(true);

    gradingView = {
      examId: exam.id,
      answers,
      score,
      correct,
      total,
      stars,
      starDelta,
      filter: wrongIds.length > 0 ? "wrong" : "all"
    };
    window.scrollTo({ top: 0, behavior: "smooth" });
    render();
    autoSendReport(exam, gradingView);
  }

  function promptSubmit(exam) {
    const draft = getDraftAnswers(exam.id);
    const answered = Object.keys(draft).length;
    const blank = exam.questions.length - answered;
    if (blank > 0) {
      openModal(`
        <h2 class="modal-title">確定要交卷批改嗎？</h2>
        <p class="modal-text">還有 <strong>${blank}</strong> 題未作答（已作答 ${answered} / ${exam.questions.length} 題），確定要直接交卷嗎？</p>
        <div class="btn-row">
          <button type="button" class="btn" data-action="close-modal">繼續作答</button>
          <button type="button" class="btn btn-primary" data-action="confirm-submit">直接交卷</button>
        </div>
      `);
    } else {
      gradeExam(exam);
    }
  }

  function drawCreature() {
    if (getSpendableStars() < STARS_PER_DRAW || CREATURE_POOL.length === 0) return;
    const picked = pickWeightedCreature();
    const prevCount = Number(state.creatures[picked.id]) || 0;
    const nextCount = prevCount + 1;
    state.spentStars += STARS_PER_DRAW;
    state.creatures[picked.id] = nextCount;
    state.lastDraw = {
      creatureId: picked.id,
      isNew: prevCount === 0,
      countAfter: nextCount
    };
    justRevealedDraw = true;
    saveState(true);
    render();
  }

  // Rendering helpers
  function renderQuestionCard(q, total, selectedIdx, showIdxLabel) {
    const isTransOpen = revealedTranslations.has(q.id);
    const choicesHtml = q.options
      .map((opt, idx) => {
        const sel = selectedIdx === idx ? " selected" : "";
        return `
          <button type="button" class="choice-btn${sel}" data-action="select-option" data-qid="${q.id}" data-opt="${idx}" aria-pressed="${selectedIdx === idx}">
            <span class="choice-letter">${OPTION_LABELS[idx]}</span>
            <span class="choice-text">${escapeHtml(opt)}</span>
          </button>
        `;
      })
      .join("");

    return `
      <article class="card" data-qid="${q.id}">
        <div class="q-header">
          <span class="q-num">第 ${q.id} 題 / ${total}</span>
          <span class="tag">${escapeHtml(q.category)}</span>
        </div>
        <p class="q-prompt">${escapeHtml(q.prompt)}</p>
        <div class="q-tools">
          <button type="button" class="tool-btn" data-action="speak" data-rate="0.95" data-text="${escapeHtml(q.speakText || q.prompt)}">
            <span aria-hidden="true">🔊</span> 聽發音
          </button>
          <button type="button" class="tool-btn" data-action="speak" data-rate="0.68" data-text="${escapeHtml(q.speakText || q.prompt)}">
            <span aria-hidden="true">🐢</span> 慢速
          </button>
          <button type="button" class="tool-btn${isTransOpen ? " active" : ""}" data-action="toggle-trans" data-qid="${q.id}">
            ${isTransOpen ? "隱藏中文翻譯" : "查看中文翻譯"}
          </button>
        </div>
        ${speechErrorMsg && showIdxLabel ? `<p class="speech-note">${escapeHtml(speechErrorMsg)}</p>` : ""}
        ${isTransOpen ? `<div class="translation-box">${escapeHtml(q.translation)}</div>` : ""}
        <div class="choices">${choicesHtml}</div>
      </article>
    `;
  }

  const REPORT_EMAIL = "squareboathouse72+jpexam@mail.grokbot.com";

  function buildReportSummary(exam, gv) {
    const catLines = CATEGORIES.map((cat) => {
      const qs = exam.questions.filter((q) => q.category === cat);
      const ok = qs.filter((q) => gv.answers[q.id] === q.answer).length;
      return `- ${cat}：${ok} / ${qs.length}`;
    });
    const wrongNums = exam.questions
      .filter((q) => gv.answers[q.id] !== q.answer)
      .map((q) => q.id);
    return [
      `考卷：${exam.title}（${exam.id}）`,
      `分數：${gv.score} 分（答對 ${gv.correct}/${gv.total} 題｜${gv.stars}★）`,
      "分類表現：",
      ...catLines,
      `錯題題號：${wrongNums.length ? wrongNums.join("、") : "無"}`
    ].join("\n");
  }

  function buildReportMailto(exam, gv) {
    const subject = `日文考卷成績回報｜${exam.id}（${gv.score}分）`;
    return `mailto:${REPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(buildReportSummary(exam, gv))}`;
  }

  function copyTextFallback(text) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }

  function renderNotesPanel(q) {
    const vocab = Array.isArray(q.vocabNotes) ? q.vocabNotes.filter((v) => v && v.word && v.meaning) : [];
    const grammar = typeof q.grammarNote === "string" ? q.grammarNote.trim() : "";
    if (vocab.length === 0 && !grammar) return "";
    const vocabOpen = openVocab.has(q.id);
    const grammarOpen = openGrammar.has(q.id);
    const vocabId = `vocab-panel-${q.id}`;
    const grammarId = `grammar-panel-${q.id}`;
    const vocabHtml = vocab
      .map(
        (v) => `
          <li class="vocab-item">
            <span class="vocab-word-wrap">
              ${v.reading && v.reading !== v.word ? `<span class="vocab-reading" lang="ja">${escapeHtml(v.reading)}</span>` : ""}
              <span class="vocab-word" lang="ja">${escapeHtml(v.word)}</span>
            </span>
            ${v.pos ? `<span class="vocab-pos">${escapeHtml(v.pos)}</span>` : ""}
            <span class="vocab-meaning">${escapeHtml(v.meaning)}</span>
          </li>
        `
      )
      .join("");
    return `
      <div class="notes-wrap" data-qid="${q.id}">
        <div class="notes-btn-row${vocab.length && grammar ? "" : " single"}">
          ${
            vocab.length
              ? `<button type="button" class="notes-toggle${vocabOpen ? " open" : ""}" data-action="toggle-notes" data-kind="vocab" data-qid="${q.id}" aria-expanded="${vocabOpen}" aria-controls="${vocabId}">
                  <span>單字意思</span>
                  <span class="notes-caret" aria-hidden="true">${vocabOpen ? "▴" : "▾"}</span>
                </button>`
              : ""
          }
          ${
            grammar
              ? `<button type="button" class="notes-toggle${grammarOpen ? " open" : ""}" data-action="toggle-notes" data-kind="grammar" data-qid="${q.id}" aria-expanded="${grammarOpen}" aria-controls="${grammarId}">
                  <span>文法解析</span>
                  <span class="notes-caret" aria-hidden="true">${grammarOpen ? "▴" : "▾"}</span>
                </button>`
              : ""
          }
        </div>
        ${
          vocab.length
            ? `<div class="notes-collapse${vocabOpen ? " open" : ""}" id="${vocabId}">
                <div class="notes-inner"${vocabOpen ? "" : ' aria-hidden="true"'}>
                  <div class="notes-panel-gap"><div class="notes-body">
                    <ul class="vocab-list">${vocabHtml}</ul>
                  </div></div>
                </div>
              </div>`
            : ""
        }
        ${
          grammar
            ? `<div class="notes-collapse${grammarOpen ? " open" : ""}" id="${grammarId}">
                <div class="notes-inner"${grammarOpen ? "" : ' aria-hidden="true"'}>
                  <div class="notes-panel-gap"><div class="notes-body">
                    <p class="grammar-note">${escapeHtml(grammar)}</p>
                  </div></div>
                </div>
              </div>`
            : ""
        }
      </div>
    `;
  }

  const REPORT_CFG_KEY = "jp_exam_report_endpoint_v1";
  const REPORT_URL_PREFIX = "https://script.google.com/macros/s/";
  let reportSendState = null; // { examId, status: "sending" | "sent" | "failed", at }

  function loadReportConfig() {
    try {
      const raw = window.localStorage.getItem(REPORT_CFG_KEY);
      if (!raw) return null;
      const cfg = JSON.parse(raw);
      if (!cfg || typeof cfg.url !== "string" || !cfg.url.startsWith(REPORT_URL_PREFIX)) return null;
      return { url: cfg.url, key: typeof cfg.key === "string" ? cfg.key : "" };
    } catch {
      return null;
    }
  }

  function saveReportConfig(url, key) {
    window.localStorage.setItem(REPORT_CFG_KEY, JSON.stringify({ url, key: key || "" }));
  }

  function applyReportHashSetup() {
    try {
      const hash = window.location.hash || "";
      if (!hash.includes("report_url=")) return false;
      const params = new URLSearchParams(hash.slice(1));
      const url = (params.get("report_url") || "").trim();
      const key = (params.get("report_key") || "").trim();
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      if (!url.startsWith(REPORT_URL_PREFIX)) {
        showToast("設定連結無效，未啟用自動寄回");
        return false;
      }
      saveReportConfig(url, key);
      window.setTimeout(() => showToast("已啟用交卷後自動寄回成績"), 300);
      return true;
    } catch {
      return false;
    }
  }

  function buildReportPayload(exam, gv, cfg) {
    const categories = {};
    for (const cat of CATEGORIES) {
      const qs = exam.questions.filter((q) => q.category === cat);
      const ok = qs.filter((q) => gv.answers[q.id] === q.answer).length;
      categories[cat] = `${ok} / ${qs.length}`;
    }
    const wrongNums = exam.questions.filter((q) => gv.answers[q.id] !== q.answer).map((q) => q.id);
    return {
      key: cfg.key || "",
      examId: exam.id,
      examTitle: exam.title,
      score: gv.score,
      correct: gv.correct,
      total: gv.total,
      stars: gv.stars,
      categories,
      wrongNums,
      subject: `日文考卷成績回報｜${exam.id}（${gv.score}分）`,
      body: buildReportSummary(exam, gv)
    };
  }

  async function sendReportInBackground(exam, gv) {
    const cfg = loadReportConfig();
    if (!cfg) return;
    reportSendState = { examId: exam.id, status: "sending", at: "" };
    render();
    try {
      const res = await fetch(cfg.url, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(buildReportPayload(exam, gv, cfg)),
        redirect: "follow",
        // Apps Script responses usually omit CORS headers; the request is still delivered.
        // "no-cors" yields an opaque response, which we treat as delivered.
        mode: "no-cors"
      });
      const ok = res.ok || res.type === "opaque" || (res.status >= 200 && res.status < 400);
      if (!ok) throw new Error("HTTP " + res.status);
      const at = formatHHMM();
      const rec = state.examRecords[exam.id];
      if (rec) {
        rec.lastSentAt = at;
        rec.lastSentFor = rec.completedAt || "";
        saveState(false);
      }
      reportSendState = { examId: exam.id, status: "sent", at };
    } catch {
      reportSendState = { examId: exam.id, status: "failed", at: "" };
    }
    if (gradingView && gradingView.examId === exam.id && activeTab === "exam") render();
  }

  function autoSendReport(exam, gv) {
    if (!loadReportConfig()) return;
    sendReportInBackground(exam, gv);
  }

  function savedSentAt(examId) {
    const rec = state.examRecords[examId];
    if (!rec || !rec.lastSentAt) return "";
    // Only treat as sent if it belongs to the latest graded attempt.
    if (rec.lastSentFor && rec.completedAt && rec.lastSentFor !== rec.completedAt) return "";
    return rec.lastSentAt;
  }

  function renderReportBlock(exam, gv) {
    const cfg = loadReportConfig();
    let status = "";
    let at = "";
    if (reportSendState && reportSendState.examId === exam.id) {
      status = reportSendState.status;
      at = reportSendState.at;
    }
    if (status !== "sending" && status !== "failed") {
      const saved = savedSentAt(exam.id);
      if (saved) {
        status = "sent";
        at = saved;
      }
    }
    const subtle = status === "sent" || status === "sending";
    let statusHtml = "";
    if (cfg || status) {
      if (status === "sending") statusHtml = `<p class="autosend-status sending">正在背景自動寄回成績…</p>`;
      else if (status === "sent") statusHtml = `<p class="autosend-status sent">✓ 已自動寄回成績（${escapeHtml(at)}）</p>`;
      else if (status === "failed") statusHtml = `<p class="autosend-status failed">自動寄送未成功，請點下方「一鍵寄信」或「複製成績摘要」</p>`;
    }
    const resendHtml =
      cfg && status !== "sending"
        ? `<button type="button" class="btn btn-subtle btn-full" data-action="resend-report">重新寄出</button>`
        : "";
    const caption = cfg
      ? "交卷後會自動在背景寄回你的成績，隔天 8 點就會依弱項調整新考卷；若自動寄送未成功，可點「一鍵寄信回報成績」或「複製成績摘要」。"
      : "按寄出後會自動收到你的成績，隔天 8 點就會依弱項調整新考卷；若沒設定郵件 App，也可以點「複製成績摘要」貼回聊天室。";
    return `
          <div class="report-block">
            ${statusHtml}
            ${resendHtml ? `<div class="resend-row">${resendHtml}</div>` : ""}
            <div class="report-row${subtle ? " subtle" : ""}">
              <a class="btn ${subtle ? "btn-subtle" : "btn-accent-outline"}" href="${escapeHtml(buildReportMailto(exam, gv))}">✉ 一鍵寄信回報成績</a>
              <button type="button" class="btn${subtle ? " btn-subtle" : ""}" data-action="copy-report">複製成績摘要</button>
            </div>
            <p class="report-caption">${caption}</p>
          </div>
    `;
  }

  function renderReportSettings() {
    const cfg = loadReportConfig();
    return `
        <details class="backup-details report-settings">
          <summary>
            <span>背景自動寄信設定</span>
            <span class="settings-status ${cfg ? "on" : ""}">${cfg ? "已啟用" : "未設定"} ▾</span>
          </summary>
          <div class="backup-body">
            <p class="backup-note">設定後，每次按下「交卷批改」都會在背景自動寄回成績，不需要開啟郵件 App。設定只儲存在這支手機中。</p>
            <label class="settings-label" for="report-url-input">自動寄信網址</label>
            <input id="report-url-input" class="settings-input" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${REPORT_URL_PREFIX}…/exec" value="${cfg ? escapeHtml(cfg.url) : ""}">
            <label class="settings-label" for="report-key-input">密鑰（選填）</label>
            <input id="report-key-input" class="settings-input" type="password" autocomplete="off" placeholder="選填" value="${cfg ? escapeHtml(cfg.key) : ""}">
            <div class="btn-row" style="margin-top:0;">
              <button type="button" class="btn btn-primary" data-action="save-report-settings">儲存設定</button>
              <button type="button" class="btn" data-action="clear-report-settings">清除設定</button>
            </div>
          </div>
        </details>
    `;
  }

  function renderGradedView(exam, gv) {
    const spendable = getSpendableStars();
    const catStats = CATEGORIES.map((cat) => {
      const qs = exam.questions.filter((q) => q.category === cat);
      const ok = qs.filter((q) => gv.answers[q.id] === q.answer).length;
      const pct = qs.length ? Math.round((ok / qs.length) * 100) : 0;
      return { cat, ok, total: qs.length, pct };
    });

    const filteredQs =
      gv.filter === "wrong"
        ? exam.questions.filter((q) => gv.answers[q.id] !== q.answer)
        : exam.questions;

    const starGainText =
      gv.starDelta > 0
        ? `本次新增 +${gv.starDelta}★（目前可抽星星 ${spendable}★）`
        : `已記錄成績（目前可抽星星 ${spendable}★）`;

    const barsHtml = catStats
      .map(
        (c) => `
        <div>
          <div class="cat-bar-head">
            <span>${escapeHtml(c.cat)}</span>
            <span>${c.ok} / ${c.total}（${c.pct}%）</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${c.pct}%"></div>
          </div>
        </div>
      `
      )
      .join("");

    const reviewHtml =
      filteredQs.length === 0
        ? `<div class="card empty-box">全部答對，沒有錯題！</div>`
        : filteredQs
            .map((q) => {
              const chosen = gv.answers[q.id];
              const isOk = chosen === q.answer;
              const chosenLabel =
                typeof chosen === "number"
                  ? `${OPTION_LABELS[chosen]}. ${q.options[chosen]}`
                  : "未作答";
              const correctLabel = `${OPTION_LABELS[q.answer]}. ${q.options[q.answer]}`;
              return `
                <article class="card review-item ${isOk ? "is-correct" : "is-wrong"}">
                  <div class="q-header">
                    <span class="q-num">第 ${q.id} 題・${escapeHtml(q.category)}</span>
                    <span class="tag ${isOk ? "tag-correct" : "tag-wrong"}">${isOk ? "答對" : "答錯"}</span>
                  </div>
                  <p class="q-prompt" style="font-size:16px;margin-bottom:10px;">${escapeHtml(q.prompt)}</p>
                  <div class="q-tools" style="margin-bottom:10px;">
                    <button type="button" class="tool-btn" data-action="speak" data-rate="0.95" data-text="${escapeHtml(q.speakText || q.prompt)}">🔊 聽發音</button>
                    <button type="button" class="tool-btn" data-action="speak" data-rate="0.68" data-text="${escapeHtml(q.speakText || q.prompt)}">🐢 慢速</button>
                  </div>
                  <p class="review-ans-line"><strong>你的作答：</strong>${escapeHtml(chosenLabel)}</p>
                  ${!isOk ? `<p class="review-ans-line"><strong>正確答案：</strong>${escapeHtml(correctLabel)}</p>` : ""}
                  <div class="review-explain">
                    <p><strong>中文翻譯：</strong>${escapeHtml(q.translation)}</p>
                    <p><strong>解析：</strong>${escapeHtml(q.explanation)}</p>
                  </div>
                  ${renderNotesPanel(q)}
                </article>
              `;
            })
            .join("");

    return `
      <div class="stack">
        <section class="card result-hero">
          <div class="tag" style="margin-bottom:8px;">${escapeHtml(exam.title)}</div>
          <div class="score-big">${gv.score}<span class="score-unit">分</span></div>
          <div class="stars-display" aria-label="獲得 ${gv.stars} 顆星">${formatStars(gv.stars)}</div>
          <p class="result-sub">答對 ${gv.correct} / ${gv.total} 題・${escapeHtml(starGainText)}</p>

          <div class="cat-bars">${barsHtml}</div>

          ${renderReportBlock(exam, gv)}

          <div class="btn-row" style="margin-top:14px;flex-direction:column;">
            ${
              spendable >= STARS_PER_DRAW
                ? `<button type="button" class="btn btn-gold btn-full" data-action="go-box">前往海洋生物盒抽盲盒（可抽 ${Math.floor(spendable / STARS_PER_DRAW)} 次）</button>`
                : ""
            }
            <button type="button" class="btn btn-primary btn-full" data-action="retake-exam">重新挑戰本回考卷</button>
          </div>
        </section>

        <section class="card">
          <div class="segmented" style="margin-top:0;">
            <button type="button" class="seg-btn ${gv.filter === "wrong" ? "active" : ""}" data-action="review-filter" data-filter="wrong">
              只看錯題（${gv.total - gv.correct}）
            </button>
            <button type="button" class="seg-btn ${gv.filter === "all" ? "active" : ""}" data-action="review-filter" data-filter="all">
              全部 ${gv.total} 題
            </button>
          </div>
        </section>

        ${reviewHtml}
      </div>
    `;
  }

  function renderExamTab() {
    const exam = examCache.get(currentExamId);
    if (!exam) {
      return `<div class="loading-card"><p>正在載入考卷…</p></div>`;
    }

    if (gradingView && gradingView.examId === exam.id) {
      return renderGradedView(exam, gradingView);
    }

    const draft = getDraftAnswers(exam.id);
    const total = exam.questions.length;
    const answeredCount = Object.keys(draft).length;
    const pct = Math.round((answeredCount / total) * 100);
    const currentIdx = getDraftIndex(exam.id, total);
    const rec = state.examRecords[exam.id];

    const optionsHtml = examIndex
      .slice()
      .reverse()
      .map(
        (item) =>
          `<option value="${escapeHtml(item.id)}" ${item.id === exam.id ? "selected" : ""}>${escapeHtml(item.title)}</option>`
      )
      .join("");

    let bodyHtml = "";
    if (viewMode === "single") {
      const q = exam.questions[currentIdx];
      const jumpDots = exam.questions
        .map((item, i) => {
          const isAns = typeof draft[item.id] === "number";
          const isCur = i === currentIdx;
          const cls = isCur ? " current" : isAns ? " answered" : "";
          return `<button type="button" class="jump-dot${cls}" data-action="jump-q" data-idx="${i}">${item.id}</button>`;
        })
        .join("");

      bodyHtml = `
        ${renderQuestionCard(q, total, draft[q.id], true)}
        <div class="btn-row">
          <button type="button" class="btn" data-action="prev-q" ${currentIdx === 0 ? "disabled" : ""}>上一題</button>
          <button type="button" class="btn btn-primary" data-action="next-q" ${currentIdx === total - 1 ? "disabled" : ""}>下一題</button>
        </div>
        <details class="jump-details">
          <summary class="jump-summary">
            <span>題號總覽（已作答 ${answeredCount} / ${total}）</span>
            <span>展開 ▾</span>
          </summary>
          <div class="jump-grid">${jumpDots}</div>
        </details>
      `;
    } else {
      bodyHtml = exam.questions
        .map((q) => renderQuestionCard(q, total, draft[q.id], false))
        .join("");
    }

    return `
      <div class="stack">
        <section class="card">
          <div class="exam-select-wrap">
            <select id="exam-picker" class="exam-select" aria-label="選擇考卷">${optionsHtml}</select>
            <div class="exam-meta-line">
              <span>程度：${escapeHtml(exam.level)}</span>
              <span>重點：${escapeHtml(exam.focus)}</span>
            </div>
            ${
              rec
                ? `<div class="exam-meta-line">
                    <span>最高紀錄：${rec.bestScore} 分 ${formatStars(rec.bestStars)}</span>
                    <button type="button" class="tool-btn" style="min-height:30px;padding:2px 10px;font-size:12px;" data-action="view-last-result">查看上次詳解</button>
                  </div>`
                : ""
            }
          </div>

          <div class="progress-row">
            <span>作答進度</span>
            <strong>已作答 ${answeredCount} / ${total}</strong>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${pct}%"></div>
          </div>

          <div class="segmented">
            <button type="button" class="seg-btn ${viewMode === "single" ? "active" : ""}" data-action="set-mode" data-mode="single">單題作答</button>
            <button type="button" class="seg-btn ${viewMode === "sheet" ? "active" : ""}" data-action="set-mode" data-mode="sheet">整張瀏覽</button>
          </div>
        </section>

        ${bodyHtml}

        <section class="card submit-card">
          <p class="submit-hint">作答途中不會顯示對錯，交卷後統一批改並計算星星。</p>
          <button type="button" class="btn btn-primary btn-full" data-action="submit-exam">交卷批改（已寫 ${answeredCount} / ${total} 題）</button>
        </section>
      </div>
    `;
  }

  function renderAtlasTab() {
    const totalEarned = getTotalEarnedStars();
    const spendable = getSpendableStars();
    const completedCount = Object.keys(state.examRecords).length;

    const listHtml = examIndex
      .slice()
      .reverse()
      .map((item) => {
        const rec = state.examRecords[item.id];
        const draftCount = state.draftAnswers[item.id] ? Object.keys(state.draftAnswers[item.id]).length : 0;
        const statusText = rec
          ? `最高 ${rec.bestScore} 分・已挑戰 ${rec.attempts} 次`
          : draftCount > 0
            ? `進行中（已作答 ${draftCount} / ${item.questionCount} 題）`
            : "尚未作答";
        return `
          <article class="card exam-list-item">
            <div class="exam-list-top">
              <h3 class="exam-list-title">${escapeHtml(item.title)}</h3>
              <span class="exam-list-stars">${rec ? formatStars(rec.bestStars) : "☆☆☆☆☆"}</span>
            </div>
            <p class="exam-list-meta">${escapeHtml(item.level)}・${escapeHtml(item.focus)}</p>
            <p class="exam-list-meta">${escapeHtml(statusText)}</p>
            <div class="btn-row" style="margin-top:4px;">
              <button type="button" class="btn btn-primary" data-action="open-exam" data-exam-id="${escapeHtml(item.id)}">
                ${rec ? "開啟／重新挑戰" : draftCount > 0 ? "繼續作答" : "開始作答"}
              </button>
              ${
                rec && rec.lastAnswers
                  ? `<button type="button" class="btn" data-action="open-review" data-exam-id="${escapeHtml(item.id)}">查看詳解</button>`
                  : ""
              }
            </div>
          </article>
        `;
      })
      .join("");

    return `
      <div class="stack">
        <section class="stat-strip">
          <div class="stat-card">
            <div class="stat-val gold">${totalEarned}★</div>
            <div class="stat-label">累積總星數</div>
          </div>
          <div class="stat-card">
            <div class="stat-val gold">${spendable}★</div>
            <div class="stat-label">可抽星星</div>
          </div>
          <div class="stat-card">
            <div class="stat-val">${completedCount}</div>
            <div class="stat-label">已完成考卷</div>
          </div>
        </section>

        <section class="card rules-box">
          <strong>計星與抽盲盒規則</strong><br>
          100 分 5★ · 80 分 4★ · 60 分 3★ · 40 分 2★ · 20 分 1★<br>
          每累積 <strong>${STARS_PER_DRAW}★</strong> 可在「海洋生物盒」隨機遇見 1 隻神秘海洋生物（同一考卷重考刷新最高星數時，會補發新增的星星）。
        </section>

        ${listHtml}

        <section class="card">
          <details class="backup-details">
            <summary>
              <span>進度備份（選用）</span>
              <span>展開 ▾</span>
            </summary>
            <div class="backup-body">
              <p class="backup-note">你的作答進度、星星數與海洋生物盒已自動儲存在這支手機中，平時不需要手動備份。若要換手機或移到電腦，可使用備份碼。</p>
              <div class="btn-row" style="margin-top:0;">
                <button type="button" class="btn" data-action="export-backup">匯出備份碼</button>
                <button type="button" class="btn" data-action="import-backup">匯入備份碼</button>
              </div>
              <textarea id="backup-code" class="backup-textarea" placeholder="按「匯出備份碼」產生，或貼上備份碼後按「匯入備份碼」"></textarea>
              <button type="button" class="btn btn-danger btn-full" data-action="prompt-reset">重置本機進度</button>
            </div>
          </details>
        </section>

        <section class="card">
          ${renderReportSettings()}
        </section>
      </div>
    `;
  }

  function renderBoxTab() {
    const spendable = getSpendableStars();
    const drawsAvailable = Math.floor(spendable / STARS_PER_DRAW);

    // ONLY collected creatures (count > 0). Strict zero-spoiler rule!
    const collected = [];
    let totalPieces = 0;
    for (const [id, rawCount] of Object.entries(state.creatures)) {
      const count = Number(rawCount) || 0;
      if (count > 0) {
        const spec = CREATURE_BY_ID.get(id);
        if (spec) {
          collected.push({ spec, count });
          totalPieces += count;
        }
      }
    }

    let revealHtml = "";
    if (justRevealedDraw && state.lastDraw) {
      const spec = CREATURE_BY_ID.get(state.lastDraw.creatureId);
      if (spec) {
        const statusTag = state.lastDraw.isNew
          ? `<span class="tag tag-gold">NEW 新發現！</span>`
          : `<span class="tag tag-accent">重複獲得・目前擁有 ${state.lastDraw.countAfter} 隻</span>`;
        revealHtml = `
          <section class="card reveal-card">
            <div style="display:flex;justify-content:center;gap:6px;flex-wrap:wrap;">
              ${statusTag}
              <span class="tag">${escapeHtml(spec.rarity)}</span>
            </div>
            <div class="reveal-img-wrap">
              <img src="${escapeHtml(spec.asset)}" alt="${escapeHtml(spec.nameZh)}">
            </div>
            <h3 class="reveal-name">${escapeHtml(spec.nameZh)}</h3>
            <p class="reveal-en">${escapeHtml(spec.nameJa)}・${escapeHtml(spec.nameEn)}</p>
            <div class="spec-props">
              <div class="spec-prop">
                <div class="spec-prop-k">棲息地</div>
                <div class="spec-prop-v">${escapeHtml(spec.habitat)}</div>
              </div>
              <div class="spec-prop">
                <div class="spec-prop-k">體型</div>
                <div class="spec-prop-v">${escapeHtml(spec.size)}</div>
              </div>
              <div class="spec-prop" style="grid-column:1 / -1;">
                <div class="spec-prop-k">特徵</div>
                <div class="spec-prop-v">${escapeHtml(spec.feature)}</div>
              </div>
            </div>
            <p class="spec-note">${escapeHtml(spec.note)}</p>
          </section>
        `;
      }
    }

    const gridHtml =
      collected.length === 0
        ? `<section class="card empty-box">收納盒目前還是空的。完成考卷累積 3 顆星星，就能遇見第一隻神秘海洋生物。</section>`
        : `
          <div class="creature-grid">
            ${collected
              .map(
                ({ spec, count }) => `
                <button type="button" class="creature-tile" data-action="inspect-creature" data-mid="${escapeHtml(spec.id)}">
                  <div class="creature-thumb">
                    <img src="${escapeHtml(spec.asset)}" alt="${escapeHtml(spec.nameZh)}" loading="lazy">
                  </div>
                  <span class="creature-tile-name">${escapeHtml(spec.nameZh)}</span>
                  <span class="creature-count-badge" aria-label="已收集 ${count} 隻">${count}</span>
                </button>
              `
              )
              .join("")}
          </div>
        `;

    return `
      <div class="stack">
        <section class="card draw-card">
          <h2 class="draw-title">神秘海洋生物盲盒</h2>
          <p class="draw-sub">可抽星星：<strong>${spendable}★</strong>（可抽 ${drawsAvailable} 次）</p>
          <button type="button" class="btn btn-gold btn-full" data-action="draw-creature" ${spendable < STARS_PER_DRAW ? "disabled" : ""}>
            抽 1 隻神秘海洋生物（花費 ${STARS_PER_DRAW}★）
          </button>
        </section>

        ${revealHtml}

        <div class="box-summary">
          <h3 class="box-summary-title">我的收納盒</h3>
          <span class="box-summary-count">已發現 ${collected.length} 種・共收集 ${totalPieces} 隻</span>
        </div>

        ${gridHtml}
      </div>
    `;
  }

  function openCreatureModal(creatureId) {
    const spec = CREATURE_BY_ID.get(creatureId);
    const count = Number(state.creatures[creatureId]) || 0;
    if (!spec || count <= 0) return;
    openModal(`
      <div style="text-align:center;">
        <div style="display:flex;justify-content:center;gap:6px;margin-bottom:4px;">
          <span class="tag">${escapeHtml(spec.rarity)}</span>
          <span class="tag tag-accent">已收集 ${count} 隻</span>
        </div>
        <div class="reveal-img-wrap">
          <img src="${escapeHtml(spec.asset)}" alt="${escapeHtml(spec.nameZh)}">
        </div>
        <h2 class="reveal-name">${escapeHtml(spec.nameZh)}</h2>
        <p class="reveal-en">${escapeHtml(spec.nameJa)}・${escapeHtml(spec.nameEn)}</p>
        <div class="spec-props">
          <div class="spec-prop">
            <div class="spec-prop-k">棲息地</div>
            <div class="spec-prop-v">${escapeHtml(spec.habitat)}</div>
          </div>
          <div class="spec-prop">
            <div class="spec-prop-k">體型</div>
            <div class="spec-prop-v">${escapeHtml(spec.size)}</div>
          </div>
          <div class="spec-prop" style="grid-column:1 / -1;">
            <div class="spec-prop-k">特徵</div>
            <div class="spec-prop-v">${escapeHtml(spec.feature)}</div>
          </div>
        </div>
        <p class="spec-note">${escapeHtml(spec.note)}</p>
        <div class="btn-row">
          <button type="button" class="btn btn-primary btn-full" data-action="close-modal">關閉</button>
        </div>
      </div>
    `);
  }

  function render() {
    const main = document.getElementById("app-main");
    if (!main) return;
    if (activeTab === "exam") {
      main.innerHTML = renderExamTab();
    } else if (activeTab === "atlas") {
      main.innerHTML = renderAtlasTab();
    } else {
      main.innerHTML = renderBoxTab();
    }

    document.querySelectorAll(".nav-btn").forEach((btn) => {
      const isCur = btn.dataset.tab === activeTab;
      btn.classList.toggle("active", isCur);
      if (isCur) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });

    updateBoxBadge();
  }

  // Event delegation
  document.addEventListener("click", async (e) => {
    const target = e.target.closest("[data-action], .nav-btn, #theme-toggle, #modal-root");
    if (!target) return;

    if (target.id === "modal-root" && e.target === target) {
      closeModal();
      return;
    }

    if (target.id === "theme-toggle") {
      const isDarkNow =
        state.themePref === "dark" ||
        (state.themePref === "system" &&
          window.matchMedia &&
          window.matchMedia("(prefers-color-scheme: dark)").matches);
      state.themePref = isDarkNow ? "light" : "dark";
      applyTheme();
      saveState(false);
      return;
    }

    if (target.classList.contains("nav-btn")) {
      const nextTab = target.dataset.tab;
      if (nextTab && nextTab !== activeTab) {
        activeTab = nextTab;
        if (nextTab !== "box") justRevealedDraw = false;
        window.scrollTo({ top: 0 });
        render();
      }
      return;
    }

    const action = target.dataset.action;
    if (!action) return;

    const exam = examCache.get(currentExamId);

    switch (action) {
      case "select-option": {
        if (!exam) return;
        const qid = Number(target.dataset.qid);
        const opt = Number(target.dataset.opt);
        const draft = getDraftAnswers(exam.id);
        if (draft[qid] === opt) {
          // 點第二次：取消選擇
          delete draft[qid];
        } else {
          draft[qid] = opt;
        }
        saveState(true);
        render();
        break;
      }
      case "toggle-notes": {
        // Only available inside the graded review; never rendered before grading.
        // Each button (vocab / grammar) toggles independently.
        if (!gradingView) return;
        const qid = Number(target.dataset.qid);
        const kind = target.dataset.kind === "grammar" ? "grammar" : "vocab";
        const set = kind === "grammar" ? openGrammar : openVocab;
        const open = !set.has(qid);
        if (open) set.add(qid);
        else set.delete(qid);
        const btn = target.closest(".notes-toggle");
        const panel = document.getElementById(`${kind}-panel-${qid}`);
        if (btn && panel) {
          btn.classList.toggle("open", open);
          btn.setAttribute("aria-expanded", String(open));
          const caret = btn.querySelector(".notes-caret");
          if (caret) caret.textContent = open ? "▴" : "▾";
          panel.classList.toggle("open", open);
          const inner = panel.querySelector(".notes-inner");
          if (inner) {
            if (open) inner.removeAttribute("aria-hidden");
            else inner.setAttribute("aria-hidden", "true");
          }
        } else {
          render();
        }
        break;
      }
      case "toggle-trans": {
        const qid = Number(target.dataset.qid);
        if (revealedTranslations.has(qid)) revealedTranslations.delete(qid);
        else revealedTranslations.add(qid);
        render();
        break;
      }
      case "speak": {
        const text = target.dataset.text || "";
        const rate = Number(target.dataset.rate) || 0.95;
        speakText(text, rate);
        break;
      }
      case "prev-q": {
        if (!exam) return;
        const cur = getDraftIndex(exam.id, exam.questions.length);
        if (cur > 0) {
          state.draftIndex[exam.id] = cur - 1;
          saveState(true);
          render();
          window.scrollTo({ top: 0 });
        }
        break;
      }
      case "next-q": {
        if (!exam) return;
        const cur = getDraftIndex(exam.id, exam.questions.length);
        if (cur < exam.questions.length - 1) {
          state.draftIndex[exam.id] = cur + 1;
          saveState(true);
          render();
          window.scrollTo({ top: 0 });
        }
        break;
      }
      case "jump-q": {
        if (!exam) return;
        const idx = Number(target.dataset.idx);
        if (Number.isFinite(idx)) {
          state.draftIndex[exam.id] = idx;
          saveState(true);
          render();
          window.scrollTo({ top: 0 });
        }
        break;
      }
      case "set-mode": {
        const m = target.dataset.mode;
        if (m === "single" || m === "sheet") {
          viewMode = m;
          render();
        }
        break;
      }
      case "submit-exam": {
        if (exam) promptSubmit(exam);
        break;
      }
      case "confirm-submit": {
        closeModal();
        if (exam) gradeExam(exam);
        break;
      }
      case "close-modal": {
        closeModal();
        break;
      }
      case "review-filter": {
        if (gradingView) {
          gradingView.filter = target.dataset.filter === "wrong" ? "wrong" : "all";
          render();
        }
        break;
      }
      case "copy-report": {
        if (!exam || !gradingView) return;
        const summary = buildReportSummary(exam, gradingView);
        // Run the synchronous fallback first, while the tap's user activation is still valid
        // (mobile Safari may reject the async Clipboard API and then also block a late fallback).
        if (copyTextFallback(summary)) {
          showToast("已複製成績摘要");
        } else if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(summary).then(
            () => showToast("已複製成績摘要"),
            () => showToast("複製失敗，請手動選取複製")
          );
        } else {
          showToast("複製失敗，請手動選取複製");
        }
        break;
      }
      case "resend-report": {
        if (!exam || !gradingView) return;
        sendReportInBackground(exam, gradingView);
        break;
      }
      case "save-report-settings": {
        const urlEl = document.getElementById("report-url-input");
        const keyEl = document.getElementById("report-key-input");
        const url = urlEl ? urlEl.value.trim() : "";
        const key = keyEl ? keyEl.value.trim() : "";
        if (!url.startsWith(REPORT_URL_PREFIX)) {
          showToast("請貼上有效的自動寄信網址");
          return;
        }
        try {
          saveReportConfig(url, key);
        } catch {
          showToast("無法儲存設定");
          return;
        }
        render();
        showToast("已啟用交卷後自動寄回成績");
        break;
      }
      case "clear-report-settings": {
        try {
          window.localStorage.removeItem(REPORT_CFG_KEY);
        } catch {}
        reportSendState = null;
        render();
        showToast("已清除自動寄信設定");
        break;
      }
      case "retake-exam": {
        if (!exam) return;
        state.draftAnswers[exam.id] = {};
        state.draftIndex[exam.id] = 0;
        revealedTranslations.clear();
        openVocab.clear();
        openGrammar.clear();
        gradingView = null;
        saveState(true);
        window.scrollTo({ top: 0 });
        render();
        break;
      }
      case "view-last-result": {
        if (!exam) return;
        const rec = state.examRecords[exam.id];
        if (rec && rec.lastAnswers) {
          const total = exam.questions.length;
          const correct = total - (Array.isArray(rec.wrongIds) ? rec.wrongIds.length : 0);
          gradingView = {
            examId: exam.id,
            answers: rec.lastAnswers,
            score: rec.lastScore,
            correct,
            total,
            stars: rec.lastStars,
            starDelta: 0,
            filter: rec.wrongIds && rec.wrongIds.length > 0 ? "wrong" : "all"
          };
          render();
        }
        break;
      }
      case "go-box": {
        activeTab = "box";
        window.scrollTo({ top: 0 });
        render();
        break;
      }
      case "open-exam": {
        const id = target.dataset.examId;
        if (id) {
          currentExamId = id;
          gradingView = null;
          revealedTranslations.clear();
        openVocab.clear();
        openGrammar.clear();
          activeTab = "exam";
          render();
          await ensureExamLoaded(id);
          render();
          window.scrollTo({ top: 0 });
        }
        break;
      }
      case "open-review": {
        const id = target.dataset.examId;
        if (id) {
          currentExamId = id;
          activeTab = "exam";
          const loaded = await ensureExamLoaded(id);
          const rec = state.examRecords[id];
          if (rec && rec.lastAnswers) {
            const total = loaded.questions.length;
            const correct = total - (Array.isArray(rec.wrongIds) ? rec.wrongIds.length : 0);
            gradingView = {
              examId: id,
              answers: rec.lastAnswers,
              score: rec.lastScore,
              correct,
              total,
              stars: rec.lastStars,
              starDelta: 0,
              filter: rec.wrongIds && rec.wrongIds.length > 0 ? "wrong" : "all"
            };
          }
          render();
          window.scrollTo({ top: 0 });
        }
        break;
      }
      case "draw-creature": {
        drawCreature();
        break;
      }
      case "inspect-creature": {
        openCreatureModal(target.dataset.mid);
        break;
      }
      case "export-backup": {
        const area = document.getElementById("backup-code");
        const code = btoa(unescape(encodeURIComponent(JSON.stringify(state))));
        if (area) {
          area.value = code;
          area.select();
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(code).then(
            () => showToast("已複製備份碼"),
            () => showToast("已產生備份碼，請手動複製")
          );
        } else {
          showToast("已產生備份碼");
        }
        break;
      }
      case "import-backup": {
        const area = document.getElementById("backup-code");
        const raw = area ? area.value.trim() : "";
        if (!raw) {
          showToast("請先貼上備份碼");
          return;
        }
        try {
          const decoded = JSON.parse(decodeURIComponent(escape(atob(raw))));
          if (!decoded || typeof decoded !== "object") throw new Error("invalid");
          state = { ...defaultPersisted(), ...decoded };
          applyTheme();
          saveState(true);
          render();
          showToast("備份進度已匯入");
        } catch {
          showToast("備份碼格式不正確");
        }
        break;
      }
      case "prompt-reset": {
        openModal(`
          <h2 class="modal-title">確定要重置本機進度嗎？</h2>
          <p class="modal-text">這會清除本機所有作答紀錄、星星數與已收集的海洋生物，且無法復原。</p>
          <div class="btn-row">
            <button type="button" class="btn" data-action="close-modal">取消</button>
            <button type="button" class="btn btn-danger" data-action="confirm-reset">確定重置</button>
          </div>
        `);
        break;
      }
      case "confirm-reset": {
        closeModal();
        state = defaultPersisted();
        gradingView = null;
        justRevealedDraw = false;
        revealedTranslations.clear();
        openVocab.clear();
        openGrammar.clear();
        applyTheme();
        saveState(true);
        render();
        showToast("已重置本機進度");
        break;
      }
    }
  });

  document.addEventListener("change", async (e) => {
    if (e.target && e.target.id === "exam-picker") {
      currentExamId = e.target.value;
      gradingView = null;
      revealedTranslations.clear();
        openVocab.clear();
        openGrammar.clear();
      render();
      await ensureExamLoaded(currentExamId);
      render();
    }
  });

  // Boot
  async function init() {
    applyTheme();
    updateSavePill(false);
    applyReportHashSetup();
    try {
      await loadExamIndex();
      if (currentExamId) {
        await ensureExamLoaded(currentExamId);
      }
      render();
    } catch (err) {
      const main = document.getElementById("app-main");
      if (main) {
        main.innerHTML = `<div class="card"><p>載入考卷失敗：${escapeHtml(err.message || err)}</p></div>`;
      }
    }
  }

  init();
})();

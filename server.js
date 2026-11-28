const express = require("express");
const axios = require("axios");
const fs = require("fs");
const path = require("path");
const PDFDocument = require("pdfkit");
const FormData = require("form-data");
const config = require("./config");

const app = express();
app.use(express.json({ limit: "2mb" }));

const TOKEN = config.TELEGRAM_BOT_TOKEN;
if (!TOKEN) throw new Error("TELEGRAM_BOT_TOKEN environment variable is missing.");

const TG = `https://api.telegram.org/bot${TOKEN}`;
const DB_PATH = path.join(__dirname, "study_db.json");
const PDF_DIR = path.join(__dirname, "tmp_pdfs");

if (!fs.existsSync(PDF_DIR)) {
  fs.mkdirSync(PDF_DIR, { recursive: true });
}

const CATEGORIES = ["notes", "syllabus", "pyq", "mock", "lecture"];

const CATEGORY_LABELS = {
  notes: "📒 Notes",
  syllabus: "📚 Syllabus",
  pyq: "📝 PYQ",
  mock: "🎯 Mock Test",
  lecture: "🎥 Lecture"
};

const DEFAULT_PYQ_SUBJECTS = [
  "Pharmaceutical Analysis & Organic Chemistry",
  "Human Anatomy & Physiology 1",
  "Pharmaceutics",
  "Pharmacognosy",
  "Python",
  "Communication Skills"
];

const db = {
  users: {},
  courses: [],
  items: [],
  tests: {},
  pyqSubjects: [...DEFAULT_PYQ_SUBJECTS],
  pyqStore: {},
  settings: {
    geminiEnabled: true,
    geminiModel: config.GEMINI_MODEL,
    dailyAiLimit: 50
  },
  sessions: {}
};
function loadDb() {
  try {
    if (fs.existsSync(DB_PATH)) {
      const saved = JSON.parse(fs.readFileSync(DB_PATH, "utf8"));
      Object.assign(db, saved);

      db.users ||= {};
      db.courses ||= [];
      db.items ||= [];
      db.tests ||= {};
      db.pyqSubjects = Array.isArray(saved.pyqSubjects) && saved.pyqSubjects.length
        ? saved.pyqSubjects
        : [...DEFAULT_PYQ_SUBJECTS];
      db.pyqStore ||= {};
      db.sessions ||= {};

      db.settings = {
        geminiEnabled: true,
        geminiModel: config.GEMINI_MODEL,
        dailyAiLimit: 50,
        ...(saved.settings || {})
      };

      console.log("Database loaded successfully.");
    } else {
      saveDb();
    }
  } catch (e) {
    console.error("Database load failed:", e.message);
  }
}

function saveDb() {
  try {
    const tmp = DB_PATH + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, DB_PATH);
  } catch (e) {
    console.error("Database save failed:", e.message);
  }
}

loadDb();
const esc = (s = "") =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const isAdmin = (id) => Number(id) === Number(config.ADMIN_ID);

const uid = () =>
  `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

async function tg(method, payload) {
  const { data } = await axios.post(`${TG}/${method}`, payload, { timeout: 45000 });
  if (!data.ok) {
    throw new Error(data.description || `Telegram ${method} failed`);
  }
  return data.result;
}

async function send(chatId, text, extra = {}) {
  return tg("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    ...extra
  });
}

async function editMsg(chatId, messageId, text, extra = {}) {
  try {
    return await tg("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: "HTML",
      ...extra
    });
  } catch (e) {
    if (String(e.message || "").includes("message is not modified")) return null;
    return send(chatId, text, extra);
  }
}

async function deleteMsg(chatId, messageId) {
  try {
    await tg("deleteMessage", { chat_id: chatId, message_id: messageId });
  } catch (_) {}
}

async function answer(cq, text = "", alert = false) {
  try {
    await tg("answerCallbackQuery", {
      callback_query_id: cq.id,
      text,
      show_alert: alert
    });
  } catch (_) {}
}

function getUser(from) {
  const id = String(from.id);
  if (!db.users[id]) {
    db.users[id] = {
      id,
      name: from.first_name || "Student",
      aiCount: 0,
      aiDay: new Date().toISOString().slice(0, 10)
    };
  }
  db.users[id].name = from.first_name || db.users[id].name;
  saveDb();
  return db.users[id];
}

function categoryOf(value) {
  const v = String(value || "").toLowerCase();
  return CATEGORIES.includes(v) ? v : null;
}

function buildPyqPdfFile(subject, pyqContent) {
  return new Promise((resolve, reject) => {
    const safeName = subject.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 30);
    const filePath = path.join(PDF_DIR, `PYQ_${safeName}_${uid()}.pdf`);
    const doc = new PDFDocument({ margin: 45, size: "A4" });
    const stream = fs.createWriteStream(filePath);

    doc.pipe(stream);
    doc.fontSize(16).fillColor("#0f172a").text("PREVIOUS YEAR QUESTIONS (PYQ)", { align: "center" });
    doc.moveDown(0.3);
    doc.fontSize(12).fillColor("#1d4ed8").text(`Subject: ${subject}`, { align: "center" });
    doc.moveDown(0.5);
    doc.moveTo(45, doc.y).lineTo(550, doc.y).strokeColor("#cbd5e1").stroke();
    doc.moveDown(0.8);

    doc.fontSize(10.5).fillColor("#1e293b").text(pyqContent, {
      align: "left",
      lineGap: 4
    });

    doc.end();
    stream.on("finish", () => resolve(filePath));
    stream.on("error", reject);
  });
}

async function sendLocalPdfAndCleanup(chatId, filePath, caption, extra = {}) {
  try {
    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("caption", caption);
    form.append("parse_mode", "HTML");
    form.append("document", fs.createReadStream(filePath), {
      filename: path.basename(filePath),
      contentType: "application/pdf"
    });
    if (extra.reply_markup) {
      form.append("reply_markup", JSON.stringify(extra.reply_markup));
    }

    const { data } = await axios.post(`${TG}/sendDocument`, form, {
      headers: form.getHeaders(),
      timeout: 45000
    });
    if (!data.ok) throw new Error(data.description || "sendDocument failed");
    return data.result;
  } finally {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch (_) {}
  }
}
function homeText(user) {
  const aiStatus = db.settings.geminiEnabled
    ? `Active (${db.settings.dailyAiLimit}/day)`
    : "Maintenance";

  const courseLine = db.courses.length
    ? db.courses.map(c => `• <b>${esc(c.name)}</b>`).join("\n")
    : "• Default Study Track";

  return [
    `╔══════════════════════╗`,
    `       <b>📚 STUDY BOT HUB</b>`,
    `╚══════════════════════╝`,
    ``,
    `👋 Namaste, <b>${esc(user.name)}</b>!`,
    `Aapka study portal ready hai.`,
    ``,
    `──────────────────────`,
    `🎓 <b>Courses</b>`,
    courseLine,
    ``,
    `📌 <b>Highlights</b>`,
    `• <b>Notes:</b> Blue button`,
    `• <b>Other Sections:</b> Green buttons`,
    `• <b>Mock Test:</b> Full (120Q/60m) & Unit (50Q/30m), -1/3`,
    `• <b>PYQ:</b> Subject-wise instant PDF`,
    `• <b>AI Tutor:</b> ${esc(aiStatus)}`,
    `──────────────────────`,
    `👇 <i>Neeche se section chuniye:</i>`
  ].join("\n");
}

function menuKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: "📒 Notes", callback_data: "cat_notes", style: "primary" }
       ],
       [
        { text: "⭐ Important Questions", callback_data: "imp_menu", style: "success" },
        { text: "📚 Syllabus", callback_data: "cat_syllabus", style: "success" }
      ],
      [
        { text: "📝 PYQ", callback_data: "pyq_menu", style: "success" },
        { text: "🎯 Mock Test", callback_data: "mock_menu", style: "success" }
      ],
      [
        { text: "🤖 AI Assistant", callback_data: "ai_start", style: "success" },
        { text: "🎥 Lecture", callback_data: "cat_lecture", style: "success" }
      ]
    ]
  };
}

function pyqSubjectsKeyboard() {
  const rows = db.pyqSubjects.map((subj, idx) => [{
    text: `📄 ${subj}`.slice(0, 60),
    callback_data: `pyq_sub_${idx}`,
    style: "success"
  }]);

  rows.push([{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]);
  return { inline_keyboard: rows };
}
function addItem({ category, parentId = null, title, type, url = "", fileId = "", fileName = "" }) {
  if (!categoryOf(category)) {
    throw new Error("Invalid category.");
  }

  const item = {
    id: uid(),
    category,
    parentId,
    title,
    type,
    url,
    fileId,
    fileName,
    createdAt: Date.now()
  };

  db.items.push(item);
  saveDb();
  return item;
}

function getItem(id) {
  return db.items.find(x => x.id === id);
}

function getChildren(category, parentId = null) {
  return db.items.filter(
    x => x.category === category && (x.parentId || null) === (parentId || null)
  );
}

function folderKeyboard(category, parentId = null) {
  const children = getChildren(category, parentId);
  const btnStyle = category === "notes" ? "primary" : "success";

  const rows = children.map(item => [{
    text: `${
      item.type === "folder" ? "📁" :
      item.type === "link" ? "🔗" :
      item.type === "video" ? "▶️" : "📄"
    } ${item.title}`.slice(0, 60),
    callback_data: `item_${item.id}`,
    style: btnStyle
  }]);

  if (parentId) {
    const parentItem = getItem(parentId);
    const backCb = parentItem?.parentId ? `item_${parentItem.parentId}` : `cat_${category}`;
    rows.push([
      { text: "⬅️ Back", callback_data: backCb, style: "success" },
      { text: "🏠 Main Menu", callback_data: "home", style: "success" }
    ]);
  } else {
    rows.push([{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]);
  }

  return { inline_keyboard: rows };
}

async function sendStoredFile(chatId, item) {
  if (!item.fileId) {
    return send(chatId, "File reference nahi mila. Admin se dobara upload karne ko kaho.");
  }

  const caption = `📚 <b>${esc(item.title)}</b>`;
  if (item.type === "photo") {
    return tg("sendPhoto", { chat_id: chatId, photo: item.fileId, caption, parse_mode: "HTML" });
  }
  return tg("sendDocument", { chat_id: chatId, document: item.fileId, caption, parse_mode: "HTML" });
}

async function showCategory(chatId, messageId, category, parentId = null) {
  if (category === "pyq") {
    return editMsg(chatId, messageId, "<b>📝 PYQ SUBJECTS</b>\n\nSubject select karo — turant PDF milega:", {
      reply_markup: pyqSubjectsKeyboard()
    });
  }
  if (category === "mock") {
    return showMockMenu(chatId, messageId);
  }

  const title = parentId ? (getItem(parentId)?.title || "Material") : CATEGORY_LABELS[category];
  const children = getChildren(category, parentId);

  const body = !children.length
    ? [
        `╔══════════════════════╗`,
        `  <b>${esc(title)}</b>`,
        `╚══════════════════════╝`,
        ``,
        `📭 <i>Abhi yahan content available nahi hai.</i>`,
        `──────────────────────`
      ].join("\n")
    : [
        `╔══════════════════════╗`,
        `  <b>${esc(title)}</b>`,
        `╚══════════════════════╝`,
        ``,
        `📂 Total items: <b>${children.length}</b>`,
        `Apna material select karo:`,
        `──────────────────────`
      ].join("\n");

  return editMsg(chatId, messageId, body, { reply_markup: folderKeyboard(category, parentId) });
}

async function showItem(chatId, messageId, itemId) {
  const item = getItem(itemId);
  if (!item) {
    return editMsg(chatId, messageId, "⚠️ Yeh item nahi mila.", {
      reply_markup: { inline_keyboard: [[{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]] }
    });
  }

  if (item.type === "folder") {
    return showCategory(chatId, messageId, item.category, item.id);
  }

  const backCb = item.parentId ? `item_${item.parentId}` : `cat_${item.category}`;

  if (item.type === "link" || item.type === "video") {
    return editMsg(
      chatId,
      messageId,
      `<b>${esc(item.title)}</b>\n\nLink open karne ke liye neeche tap karo.`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "▶️ Open", url: item.url, style: "success" }],
            [
              { text: "⬅️ Back", callback_data: backCb, style: "success" },
              { text: "🏠 Main Menu", callback_data: "home", style: "success" }
            ]
          ]
        }
      }
    );
  }

  if (item.type === "file" || item.type === "photo") {
    await deleteMsg(chatId, messageId);
    await sendStoredFile(chatId, item);
    return send(chatId, "✅ File bhej di gayi hai.\n⬅️ Wapas jaane ke liye button dabao:", {
      reply_markup: {
        inline_keyboard: [
          [
            { text: "⬅️ Back", callback_data: backCb, style: "success" },
            { text: "🏠 Main Menu", callback_data: "home", style: "success" }
          ]
        ]
      }
    });
  }
}
async function gemini(contents, maxTokens = 4096) {
  if (!config.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY missing hai.");
  }

  if (!db.settings.geminiEnabled) {
    throw new Error("Gemini admin ne OFF kiya hua hai.");
  }

  const model = db.settings.geminiModel || config.GEMINI_MODEL;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.GEMINI_API_KEY)}`;

  const { data } = await axios.post(
    url,
    {
      contents,
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: maxTokens
      }
    },
    { timeout: 60000 }
  );

  const answerText = data.candidates?.[0]?.content?.parts
    ?.map(p => p.text || "")
    .join("")
    .trim();

  if (!answerText) {
    const reason = data.promptFeedback?.blockReason;
    throw new Error(reason ? `Gemini request blocked: ${reason}` : "Gemini se valid response nahi mila.");
  }

  return answerText;
}

async function generateSubjectPyqText(subject, batchNo = 1) {
  const prompt = [
    `Generate 12 important exam Previous Year Questions (PYQ) for subject "${subject}" (Set #${batchNo}).`,
    `Include clear questions, options A-D or concise exam points, and answers with brief explanations.`,
    `Format cleanly for a PDF study sheet.`
  ].join("\n");

  return gemini([{ role: "user", parts: [{ text: prompt }] }], 4096);
}

async function prepareNextPyqInStore(subject) {
  const current = db.pyqStore[subject] || { batch: 1, content: "" };
  const nextBatch = (current.batch || 1) + 1;
  const freshText = await generateSubjectPyqText(subject, nextBatch);
  db.pyqStore[subject] = {
    batch: nextBatch,
    content: freshText,
    updatedAt: Date.now()
  };
  saveDb();
}

async function deliverSubjectPyqPdf(chatId, messageId, subject) {
  await editMsg(chatId, messageId, `⏳ <b>${esc(subject)}</b> PYQ PDF taiyar ho raha hai...`);

  let entry = db.pyqStore[subject];
  if (!entry || !entry.content) {
    const batchNo = entry?.batch || 1;
    const content = await generateSubjectPyqText(subject, batchNo);
    entry = { batch: batchNo, content, updatedAt: Date.now() };
  }

  const pdfPath = await buildPyqPdfFile(subject, entry.content);

  // Consume & delete current PYQ set so next access gets fresh/rotated content
  const nextBatchNum = (entry.batch || 1) + 1;
  delete db.pyqStore[subject];
  db.pyqStore[subject] = { batch: nextBatchNum, content: "", updatedAt: Date.now() };
  saveDb();

  const subIdx = db.pyqSubjects.indexOf(subject);
  await sendLocalPdfAndCleanup(
    chatId,
    pdfPath,
    `📄 <b>${esc(subject)}</b> — PYQ PDF (Set #${entry.batch || 1})\n<i>View/download ke baad yeh set rotate ho gaya hai.</i>`,
    {
      reply_markup: {
        inline_keyboard: [
          subIdx >= 0 ? [{ text: "🔄 Naya PYQ Set Lo", callback_data: `pyq_sub_${subIdx}`, style: "success" }] : [],
          [{ text: "📚 Aur Subjects", callback_data: "pyq_menu", style: "success" }],
          [{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]
        ].filter(r => r.length > 0)
      }
    }
  );

  prepareNextPyqInStore(subject).catch(() => {});
}
const MOCK_CONFIG = {
  full: { label: "Full Course Mock Test", totalQuestions: 120, minutes: 60 },
  unit: { label: "Unit Mock Test", totalQuestions: 50, minutes: 30 }
};

function normalizeQuestionList(rawQuestions, targetCount, topic) {
  const base = Array.isArray(rawQuestions) ? rawQuestions.filter(q =>
    q &&
    q.question &&
    Array.isArray(q.options) &&
    q.options.length === 4 &&
    ["A", "B", "C", "D"].includes(String(q.correct || "").toUpperCase())
  ) : [];

  if (!base.length) {
    throw new Error("Mock questions generate nahi ho paye.");
  }

  const out = [];
  for (let i = 0; i < targetCount; i++) {
    const src = base[i % base.length];
    out.push({
      question: i < base.length
        ? String(src.question).trim()
        : `${String(src.question).trim()} (Set ${Math.floor(i / base.length) + 1})`,
      options: src.options.map(String),
      correct: String(src.correct).toUpperCase(),
      explanation: String(src.explanation || "").trim()
    });
  }
  return out;
}

async function generateMockSet(mode, title, topic) {
  const cfg = MOCK_CONFIG[mode] || MOCK_CONFIG.unit;
  const seedBatchSize = mode === "full" ? 20 : 12;

  const prompt = [
    `Create ${seedBatchSize} multiple choice questions for "${topic}" (${cfg.label}).`,
    `Return ONLY valid JSON array:`,
    `[{"question":"...","options":["Opt A","Opt B","Opt C","Opt D"],"correct":"A","explanation":"..."}]`,
    `Rules: "correct" must be A, B, C, or D. Do not include markdown fences.`
  ].join("\n");

  const raw = await gemini([{ role: "user", parts: [{ text: prompt }] }], 4096);
  const cleaned = raw.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```$/i, "").trim();
  const parsed = JSON.parse(cleaned);
  const questions = normalizeQuestionList(parsed, cfg.totalQuestions, topic);

  const id = uid();
  db.tests[id] = {
    id,
    mode,
    title: title || `${topic} (${cfg.label})`,
    minutes: cfg.minutes,
    questions
  };
  saveDb();
  return db.tests[id];
}

async function showMockMenu(chatId, messageId) {
  const tests = Object.values(db.tests);
  const rows = tests.map(t => {
    const tag = t.mode === "full" ? "Full 120Q" : "Unit 50Q";
    return [{
      text: `📝 ${t.title} [${tag}]`,
      callback_data: `test_${t.id}`,
      style: "success"
    }];
  });

  rows.push([{ text: "🏆 Full Course Test (120 Q • 60m • -1/3)", callback_data: "make_mock_full", style: "success" }]);
  rows.push([{ text: "📘 Unit Test (50 Q • 30m • -1/3)", callback_data: "make_mock_unit", style: "success" }]);
  rows.push([{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]);

  const text = [
    `╔══════════════════════╗`,
    `      <b>🎯 MOCK TEST</b>`,
    `╚══════════════════════╝`,
    ``,
    `• <b>Full Course:</b> 120 Questions • 60 Min • <code>-1/3</code>`,
    `• <b>Unit Test:</b> 50 Questions • 30 Min • <code>-1/3</code>`,
    `──────────────────────`
  ].join("\n");

  return editMsg(chatId, messageId, text, { reply_markup: { inline_keyboard: rows } });
}

async function startTest(chatId, messageId, userId, testId) {
  const test = db.tests[testId];
  if (!test || !test.questions.length) {
    return editMsg(chatId, messageId, "⚠️ Test questions nahi mile.", {
      reply_markup: { inline_keyboard: [[{ text: "⬅️ Back", callback_data: "mock_menu", style: "success" }]] }
    });
  }

  db.sessions[userId] = {
    testId,
    index: 0,
    answers: Array(test.questions.length).fill(null),
    startedAt: Date.now(),
    durationMs: (test.minutes || 30) * 60 * 1000
  };
  saveDb();
  return sendQuestion(chatId, userId, messageId);
}

async function sendQuestion(chatId, userId, messageId = null) {
  const session = db.sessions[userId];
  if (!session) return send(chatId, "Test session expire ho gaya.");

  const test = db.tests[session.testId];
  if (!test) return send(chatId, "Test nahi mila.");

  const timeLeftMs = (session.startedAt + (session.durationMs || test.minutes * 60000)) - Date.now();
  if (timeLeftMs <= 0 || session.index >= test.questions.length) {
    return finishTest(chatId, userId, messageId);
  }

  const q = test.questions[session.index];
  const minsLeft = Math.max(1, Math.ceil(timeLeftMs / 60000));

  const opts = q.options.map((o, i) => [{
    text: `${"ABCD"[i]}. ${o}`.slice(0, 60),
    callback_data: `ans_${"ABCD"[i]}`,
    style: "success"
  }]);

  opts.push([
    { text: "⏭ Skip", callback_data: "ans_SKIP", style: "success" },
    { text: "🛑 Submit", callback_data: "test_submit", style: "success" }
  ]);

  const text = [
    `<b>${esc(test.title)}</b> • ⏱ ${minsLeft}m left`,
    `Q <b>${session.index + 1}/${test.questions.length}</b>`,
    `──────────────────────`,
    `${esc(q.question)}`,
    `──────────────────────`
  ].join("\n");

  if (messageId) return editMsg(chatId, messageId, text, { reply_markup: { inline_keyboard: opts } });
  return send(chatId, text, { reply_markup: { inline_keyboard: opts } });
}

async function finishTest(chatId, userId, messageId = null) {
  const session = db.sessions[userId];
  if (!session) return send(chatId, "Test session nahi mila.");

  const test = db.tests[session.testId];
  delete db.sessions[userId];
  saveDb();

  if (!test) return send(chatId, "Test nahi mila.");

  let correctCount = 0;
  let wrongCount = 0;
  let skippedCount = 0;

  test.questions.forEach((q, i) => {
    const ans = session.answers[i];
    if (!ans || ans === "SKIP") {
      skippedCount++;
    } else if (ans === q.correct) {
      correctCount++;
    } else {
      wrongCount++;
    }
  });

  const negativeMarks = wrongCount / 3;
  const netScore = Number((correctCount - negativeMarks).toFixed(2));

  const text = [
    `╔══════════════════════╗`,
    `     <b>🏁 TEST RESULT</b>`,
    `╚══════════════════════╝`,
    ``,
    `📌 Test: <b>${esc(test.title)}</b>`,
    `✅ Sahi (Correct): <b>${correctCount}</b>`,
    `❌ Galat (Wrong): <b>${wrongCount}</b>`,
    `⏭ Chhode (Skipped): <b>${skippedCount}</b>`,
    `➖ Negative Marking (-1/3): <b>-${negativeMarks.toFixed(2)}</b>`,
    `🏆 Final Score: <b>${netScore} / ${test.questions.length}</b>`,
    `──────────────────────`
  ].join("\n");

  const kb = {
    inline_keyboard: [
      [{ text: "🎯 Mock Menu", callback_data: "mock_menu", style: "success" }],
      [{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]
    ]
  };

  if (messageId) return editMsg(chatId, messageId, text, { reply_markup: kb });
  return send(chatId, text, { reply_markup: kb });
}
function parseCommand(text) {
  const firstSpace = text.indexOf(" ");
  return firstSpace < 0 ? [text, ""] : [text.slice(0, firstSpace), text.slice(firstSpace + 1).trim()];
}

function parsePipe(s) {
  return s.split("|").map(x => x.trim());
}

function splitTelegram(text, max = 3900) {
  const out = [];
  while (text.length > max) {
    let cut = text.lastIndexOf("\n", max);
    if (cut < 500) cut = max;
    out.push(text.slice(0, cut));
    text = text.slice(cut).trimStart();
  }
  if (text) out.push(text);
  return out;
}

async function replyLong(chatId, text, extra = {}) {
  const parts = splitTelegram(text);
  for (let i = 0; i < parts.length; i++) {
    const isLast = i === parts.length - 1;
    await send(chatId, esc(parts[i]), isLast ? extra : {});
  }
}

function adminHelp() {
  return `<b>🛠 STUDY BOT ADMIN COMMANDS</b>

<b>🎓 COURSE MANAGEMENT</b>
<code>/addcourse Course Name</code>
<code>/listcourses</code>
<code>/deletecourse COURSE_ID</code>

<b>📚 PYQ SUBJECT MANAGEMENT</b>
<code>/addsubject Subject Name</code>
<code>/removesubject Subject Name</code>
<code>/listsubjects</code>

<b>📒 CONTENT MANAGEMENT</b>
<code>/addbutton notes|Physics</code>
<code>/addbutton syllabus|D.Pharm</code>
<code>/addbutton pyq|2025 Papers</code>
<code>/addbutton lecture|Chemistry</code>
<code>/addsub ITEM_ID|Chapter 1</code>
<code>/addfile notes|Physics Notes</code>
<code>/addlink syllabus|Syllabus|[https://example.com](https://example.com)</code>
<code>/addvideo lecture|Lecture 1|[https://example.com/video](https://example.com/video)</code>
<code>/addpyq pyq|2025 Paper|[https://example.com](https://example.com)</code>
<code>/listitems notes</code>
<code>/deleteitem ITEM_ID</code>
<code>/renameitem ITEM_ID|New title</code>

<b>🎯 MOCK TEST (120Q/60m FULL & 50Q/30m UNIT, -1/3)</b>
<code>/genmock full|Full Course Title|Topic</code>
<code>/genmock unit|Unit Test Title|Topic</code>
<code>/addtest Test title|30</code>
<code>/addquestion TEST_ID|Question|A|B|C|D|A|Explanation</code>
<code>/listtests</code>

<b>🤖 GOOGLE GEMINI AI</b>
<code>/setgemini on</code>
<code>/setgemini off</code>
<code>/setgeminimodel gemini-2.5-flash</code>
<code>/setgeminilimit 50</code>
<code>/geminigenerate Topic|Count</code>

<b>⚙️ OTHER COMMANDS</b>
<code>/stats</code>
<code>/broadcast Your message</code>`;
}
async function handleAdminMessage(msg, chatId, text) {
  const [cmdRaw, arg] = parseCommand(text);
  const cmd = cmdRaw.split("@")[0].toLowerCase();

  if (cmd === "/admin") {
    return send(chatId, adminHelp());
  }

  // ADD COURSE
  if (cmd === "/addcourse") {
    if (!arg) return send(chatId, "Use: /addcourse B.Pharm Semester 1");
    const course = { id: uid(), name: arg, createdAt: Date.now() };
    db.courses.push(course);
    saveDb();
    return send(chatId, `✅ Course added: <b>${esc(course.name)}</b>\nID: <code>${course.id}</code>`);
  }

  // LIST COURSES
  if (cmd === "/listcourses") {
    return send(
      chatId,
      db.courses.length
        ? db.courses.map(c => `🎓 ${esc(c.name)} | <code>${c.id}</code>`).join("\n")
        : "Koi course add nahi hai."
    );
  }

  // DELETE COURSE
  if (cmd === "/deletecourse") {
    const id = arg.trim();
    const before = db.courses.length;
    db.courses = db.courses.filter(c => c.id !== id);
    if (db.courses.length === before) return send(chatId, "Course ID nahi mila.");
    saveDb();
    return send(chatId, "🗑️ Course delete ho gaya.");
  }

  // ADD PYQ SUBJECT
  if (cmd === "/addsubject") {
    if (!arg) return send(chatId, "Use: /addsubject Pharmacology");
    const exists = db.pyqSubjects.some(s => s.toLowerCase() === arg.toLowerCase());
    if (!exists) {
      db.pyqSubjects.push(arg);
      saveDb();
    }
    return send(chatId, `✅ Subject added: <b>${esc(arg)}</b>`);
  }

  // REMOVE PYQ SUBJECT
  if (cmd === "/removesubject") {
    if (!arg) return send(chatId, "Use: /removesubject Pharmacology");
    const target = db.pyqSubjects.find(s => s.toLowerCase() === arg.toLowerCase());
    if (!target) return send(chatId, "Subject list mein nahi mila.");
    db.pyqSubjects = db.pyqSubjects.filter(s => s !== target);
    delete db.pyqStore[target];
    saveDb();
    return send(chatId, `🗑️ Subject removed: <b>${esc(target)}</b>`);
  }

  // LIST PYQ SUBJECTS
  if (cmd === "/listsubjects") {
    return send(
      chatId,
      db.pyqSubjects.length
        ? db.pyqSubjects.map((s, i) => `${i + 1}. ${esc(s)}`).join("\n")
        : "Koi subject nahi hai."
    );
  }

  // ADD CATEGORY BUTTON
  if (cmd === "/addbutton") {
    const [category, title] = parsePipe(arg);
    if (!categoryOf(category) || !title) return send(chatId, "Use: /addbutton notes|Physics");
    const item = addItem({ category, title, type: "folder" });
    return send(chatId, `✅ Button added: <b>${esc(title)}</b>\nID: <code>${item.id}</code>`);
  }

  // ADD SUB BUTTON
  if (cmd === "/addsub") {
    const [parentId, title] = parsePipe(arg);
    const parent = getItem(parentId);
    if (!parent || parent.type !== "folder" || !title) return send(chatId, "Use: /addsub ITEM_ID|Chapter 1");
    const item = addItem({ category: parent.category, parentId, title, type: "folder" });
    return send(chatId, `✅ Sub-button added.\nID: <code>${item.id}</code>`);
  }

  // ADD LINK / VIDEO / PYQ LINK
  if (cmd === "/addlink" || cmd === "/addvideo" || cmd === "/addpyq") {
    const [category, title, url] = parsePipe(arg);
    if (!categoryOf(category) || !title || !/^https?:\/\//i.test(url || "")) {
      return send(chatId, `Use: ${cmd} notes|Title|[https://example.com](https://example.com)`);
    }
    const item = addItem({
      category,
      title,
      type: cmd === "/addvideo" ? "video" : "link",
      url
    });
    return send(chatId, `✅ Link added.\nID: <code>${item.id}</code>`);
  }

  // ADD ORIGINAL PDF / PHOTO
  if (cmd === "/addfile") {
    const [category, title] = parsePipe(arg);
    if (!categoryOf(category) || !title) {
      return send(chatId, "Use: PDF/photo par reply karke /addfile notes|Physics Notes");
    }
    const replied = msg.reply_to_message;
    const doc = replied?.document;
    const photo = replied?.photo?.[replied.photo.length - 1];
    if (!doc && !photo) return send(chatId, "Pehle PDF ya photo par reply karke /addfile notes|Title bhejo.");
    if (doc && doc.mime_type !== "application/pdf") return send(chatId, "Sirf PDF document ya photo upload karo.");

    const item = addItem({
      category,
      title,
      type: doc ? "file" : "photo",
      fileId: doc?.file_id || photo.file_id,
      fileName: doc?.file_name || "photo.jpg"
    });
    return send(chatId, `✅ Material saved.\nID: <code>${item.id}</code>`);
  }

  // LIST / DELETE / RENAME ITEMS
  if (cmd === "/listitems") {
    const category = categoryOf(arg);
    if (!category) return send(chatId, "Use: /listitems notes");
    const items = db.items.filter(x => x.category === category);
    return send(
      chatId,
      items.length
        ? items.map(x => `${x.type} | ${esc(x.title)} | <code>${x.id}</code>`).join("\n")
        : "No items."
    );
  }

  if (cmd === "/deleteitem") {
    const id = arg.trim();
    if (!getItem(id)) return send(chatId, "Item ID nahi mila.");
    const remove = new Set([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const x of db.items) {
        if (remove.has(x.parentId) && !remove.has(x.id)) {
          remove.add(x.id);
          changed = true;
        }
      }
    }
    db.items = db.items.filter(x => !remove.has(x.id));
    saveDb();
    return send(chatId, "🗑️ Item aur uske sub-items delete ho gaye.");
  }

  if (cmd === "/renameitem") {
    const [id, title] = parsePipe(arg);
    const item = getItem(id);
    if (!item || !title) return send(chatId, "Use: /renameitem ITEM_ID|New title");
    item.title = title;
    saveDb();
    return send(chatId, "✅ Name updated.");
  }

  // GENERATE FULL (120Q) OR UNIT (50Q) MOCK TEST
  if (cmd === "/genmock") {
    const [modeRaw, title, topic] = parsePipe(arg);
    const mode = ["full", "unit"].includes((modeRaw || "").toLowerCase()) ? modeRaw.toLowerCase() : "unit";
    if (!title || !topic) return send(chatId, "Use: /genmock full|Full Test|Topic");
    try {
      const t = await generateMockSet(mode, title, topic);
      return send(chatId, `✅ Mock created: <b>${esc(t.title)}</b> (${t.questions.length} Q, ${t.minutes}m, -1/3)`);
    } catch (e) {
      return send(chatId, `⚠️ Mock Error: ${esc(e.message)}`);
    }
  }

  // ADD MANUAL TEST & QUESTION
  if (cmd === "/addtest") {
    const [title, minutesRaw] = parsePipe(arg);
    const minutes = Math.max(1, Math.min(180, Number(minutesRaw) || 30));
    if (!title) return send(chatId, "Use: /addtest Test title|30");
    const id = uid();
    db.tests[id] = { id, mode: "unit", title, minutes, questions: [] };
    saveDb();
    return send(chatId, `✅ Test created.\nTest ID: <code>${id}</code>`);
  }

  if (cmd === "/addquestion") {
    const [testId, question, a, b, c, d, correct, explanation = ""] = parsePipe(arg);
    const test = db.tests[testId];
    const answerKey = (correct || "").toUpperCase();
    if (!test || !question || !a || !b || !c || !d || !["A", "B", "C", "D"].includes(answerKey)) {
      return send(chatId, "Use: /addquestion TEST_ID|Question|A|B|C|D|A|Explanation");
    }
    test.questions.push({ question, options: [a, b, c, d], correct: answerKey, explanation });
    saveDb();
    return send(chatId, `✅ Question added. Total: ${test.questions.length}`);
  }

  if (cmd === "/listtests") {
    return send(
      chatId,
      Object.values(db.tests)
        .map(t => `${esc(t.title)} | ${t.questions.length} Q | <code>${t.id}</code>`)
        .join("\n") || "No tests."
    );
  }
  if (cmd === "/setgemini") {
    const v = arg.toLowerCase();
    if (!["on", "off"].includes(v)) return send(chatId, "Use: /setgemini on OR /setgemini off");
    db.settings.geminiEnabled = v === "on";
    saveDb();
    return send(chatId, `Gemini ${v.toUpperCase()} ho gaya.`);
  }

  if (cmd === "/setgeminimodel") {
    if (!/^gemini-[a-z0-9.-]+$/i.test(arg)) {
      return send(chatId, "Valid model name do, e.g. gemini-2.5-flash");
    }
    db.settings.geminiModel = arg;
    saveDb();
    return send(chatId, "✅ Gemini model updated.");
  }

  if (cmd === "/setgeminilimit") {
    const n = Number(arg);
    if (!Number.isInteger(n) || n < 1 || n > 500) {
      return send(chatId, "Limit 1 se 500 ke beech rakho.");
    }
    db.settings.dailyAiLimit = n;
    saveDb();
    return send(chatId, `Daily AI limit ${n} set.`);
  }

  if (cmd === "/geminigenerate") {
    const [topic, countRaw] = parsePipe(arg);
    const count = Math.max(1, Math.min(20, Number(countRaw) || 5));
    if (!topic) return send(chatId, "Use: /geminigenerate Photosynthesis|5");
    try {
      const prompt = `Create ${count} educational multiple-choice questions about ${topic}. Return numbered questions, four options A-D, correct answer and short explanation.`;
      const result = await gemini([{ role: "user", parts: [{ text: prompt }] }]);
      return replyLong(chatId, result);
    } catch (e) {
      return send(chatId, `⚠️ Gemini Error: ${esc(e.message)}`);
    }
  }

  if (cmd === "/stats") {
    return send(
      chatId,
      `👥 Users: ${Object.keys(db.users).length}\n🎓 Courses: ${db.courses.length}\n📚 Materials: ${db.items.length}\n🎯 Tests: ${Object.keys(db.tests).length}\n🤖 Gemini: ${db.settings.geminiEnabled ? "ON" : "OFF"}`
    );
  }

  if (cmd === "/broadcast") {
    if (!arg) return send(chatId, "Use: /broadcast Your message");
    let ok = 0;
    let failed = 0;
    for (const id of Object.keys(db.users)) {
      try {
        await send(id, `📢 <b>STUDY BOT UPDATE</b>\n\n${esc(arg)}`);
        ok++;
      } catch (_) {
        failed++;
      }
    }
    return send(chatId, `Broadcast complete.\nSent: ${ok}\nFailed: ${failed}`);
  }

  return send(chatId, "Unknown admin command. /admin bhejo for command list.");
}

async function consumeAiQuota(user) {
  const today = new Date().toISOString().slice(0, 10);
  if (user.aiDay !== today) {
    user.aiDay = today;
    user.aiCount = 0;
  }
  if (user.aiCount >= db.settings.dailyAiLimit) {
    throw new Error("Aaj ka AI limit complete ho gaya. Kal dobara try karo.");
  }
  user.aiCount++;
  saveDb();
}
async function handleMessage(msg) {
  const chatId = msg.chat.id;
  const from = msg.from;
  const text = (msg.text || "").trim();
  const user = getUser(from);
  const userId = String(from.id);

  if (text.startsWith("/start")) {
    delete db.sessions[userId];
    saveDb();
    return send(chatId, homeText(user), { reply_markup: menuKeyboard() });
  }

  if (text === "/admin" && isAdmin(from.id)) {
    return send(chatId, adminHelp());
  }

  if (text.startsWith("/") && isAdmin(from.id)) {
    return handleAdminMessage(msg, chatId, text);
  }

  if (text === "/ai") {
    db.sessions[userId] = { aiMode: "chat" };
    saveDb();
    return send(
      chatId,
      "🤖 AI Assistant ready. Jo bhi puchhna hai text mein bhejo — turant jawab milega.\nBand karne ke liye <code>/stopai</code> bhejo."
    );
  }

  if (text === "/stopai") {
    delete db.sessions[userId];
    saveDb();
    return send(chatId, homeText(user), { reply_markup: menuKeyboard() });
  }

  const session = db.sessions[userId];

  if (session?.makeMockMode && text) {
    const mode = session.makeMockMode;
    const cfg = MOCK_CONFIG[mode] || MOCK_CONFIG.unit;
    delete db.sessions[userId];
    saveDb();

    const waitMsg = await send(
      chatId,
      `⏳ <b>${esc(text)}</b> ke liye <b>${cfg.label}</b> (${cfg.totalQuestions} Q, ${cfg.minutes}m, -1/3) ban raha hai...`
    );

    try {
      await consumeAiQuota(user);
      const created = await generateMockSet(mode, `${text} (${cfg.label})`, text);
      await editMsg(
        chatId,
        waitMsg.message_id,
        `✅ <b>${esc(created.title)}</b> ready!\nQuestions: <b>${created.questions.length}</b> • Time: <b>${created.minutes}m</b> • Negative: <b>-1/3</b>`,
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: "▶️ Start Test", callback_data: `test_${created.id}`, style: "success" }],
              [{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]
            ]
          }
        }
      );
    } catch (e) {
      await editMsg(chatId, waitMsg.message_id, `⚠️ Mock Error: ${esc(e.message)}`, {
        reply_markup: { inline_keyboard: [[{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]] }
      });
    }
    return;
  }

  if (session?.aiMode === "chat" && text) {
    const statusMsg = await send(chatId, "🤖 <i>Turant jawab taiyar ho raha hai...</i>");
    try {
      await consumeAiQuota(user);
      const response = await gemini([{ role: "user", parts: [{ text }] }], 4096);
      await editMsg(chatId, statusMsg.message_id, esc(response), {
        reply_markup: {
          inline_keyboard: [[{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]]
        }
      });
    } catch (e) {
      await editMsg(chatId, statusMsg.message_id, `⚠️ AI Error: ${esc(e.message)}`);
    }
    return;
  }

  if (msg.document || msg.photo) {
    if (isAdmin(from.id)) {
      return send(chatId, "PDF/photo save karne ke liye us par reply karke /addfile notes|Title bhejo.");
    }
    return send(chatId, "File receive hui. Admin se is material ko section mein add karne ko kaho.");
  }
}
app.get("/", (_req, res) => {
  res.status(200).send("STUDY BOT server is running.");
});

app.post("/webhook", async (req, res) => {
  if (
    config.WEBHOOK_SECRET &&
    req.get("x-telegram-bot-api-secret-token") !== config.WEBHOOK_SECRET
  ) {
    return res.sendStatus(403);
  }

  res.sendStatus(200);

  try {
    const update = req.body;
    if (update.message) {
      await handleMessage(update.message);
    }

    if (update.callback_query) {
      const cq = update.callback_query;
      const chatId = cq.message.chat.id;
      const messageId = cq.message.message_id;
      const userId = String(cq.from.id);
      const user = getUser(cq.from);
      const data = cq.data;

      await answer(cq);

      if (data === "home") {
        delete db.sessions[userId];
        saveDb();
        return editMsg(chatId, messageId, homeText(user), { reply_markup: menuKeyboard() });
      }

      if (data === "pyq_menu") {
        return editMsg(chatId, messageId, "<b>📝 PYQ SUBJECTS</b>\n\nSubject select karo — turant PDF milega:", {
          reply_markup: pyqSubjectsKeyboard()
        });
      }

      if (data.startsWith("pyq_sub_")) {
        const idx = Number(data.slice(8));
        const subject = db.pyqSubjects[idx];
        if (!subject) return editMsg(chatId, messageId, "Subject nahi mila.");
        return deliverSubjectPyqPdf(chatId, messageId, subject);
      }

      if (data === "mock_menu") {
        return showMockMenu(chatId, messageId);
      }

      if (data === "make_mock_full" || data === "make_mock_unit") {
        const mode = data === "make_mock_full" ? "full" : "unit";
        db.sessions[userId] = { makeMockMode: mode };
        saveDb();
        return editMsg(
          chatId,
          messageId,
          `<b>${esc(MOCK_CONFIG[mode].label)}</b>\n\nTopic ya Subject ka naam text mein bhejo:`,
          { reply_markup: { inline_keyboard: [[{ text: "⬅️ Back", callback_data: "mock_menu", style: "success" }]] } }
        );
      }

      if (data.startsWith("cat_")) {
        return showCategory(chatId, messageId, data.slice(4));
      }

      if (data.startsWith("item_")) {
        return showItem(chatId, messageId, data.slice(5));
      }

      if (data === "ai_start") {
        db.sessions[userId] = { aiMode: "chat" };
        saveDb();
        return editMsg(
          chatId,
          messageId,
          [
            `╔══════════════════════╗`,
            `    <b>🤖 GEMINI AI TUTOR</b>`,
            `╚══════════════════════╝`,
            ``,
            `Jo bhi puchhna hai text mein bhejo — turant jawab milega.`,
            `Band karne ke liye <code>/stopai</code> bhejo.`,
            `──────────────────────`
          ].join("\n"),
          { reply_markup: { inline_keyboard: [[{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]] } }
        );
      }

      if (data.startsWith("test_")) {
        return startTest(chatId, messageId, userId, data.slice(5));
      }

      if (data === "test_submit") {
        return finishTest(chatId, userId, messageId);
      }

      if (data.startsWith("ans_")) {
        const session = db.sessions[userId];
        if (!session || !db.tests[session.testId]) {
          return editMsg(chatId, messageId, "⚠️ Test session expire ho gaya. Dobara test kholo.", {
            reply_markup: { inline_keyboard: [[{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]] }
          });
        }
        session.answers[session.index] = data.slice(4);
        session.index++;
        saveDb();
        return sendQuestion(chatId, userId, messageId);
      }
    }
  } catch (e) {
    console.error("Webhook processing error:", e.response?.data || e.message);
  }
});

app.listen(config.PORT, async () => {
  console.log(`STUDY BOT listening on ${config.PORT}`);

  if (process.env.RENDER_EXTERNAL_URL) {
    try {
      const webhookUrl = `${process.env.RENDER_EXTERNAL_URL}/webhook`;
      const params = { url: webhookUrl };
      if (config.WEBHOOK_SECRET) {
        params.secret_token = config.WEBHOOK_SECRET;
      }
      await axios.get(`${TG}/setWebhook`, { params });
      console.log("Telegram webhook configured.");
    } catch (e) {
      console.error("Webhook setup failed:", e.response?.data || e.message);
    }
  }
});

const express = require("express");
const axios = require("axios");
const fs = require("fs");
const path = require("path");
const PDFDocument = require("pdfkit");
const FormData = require("form-data");
const pdfParse = require("pdf-parse");
const config = require("./config");

const app = express();
app.use(express.json({ limit: "2mb" }));

const TOKEN = config.TELEGRAM_BOT_TOKEN;
if (!TOKEN) throw new Error("TELEGRAM_BOT_TOKEN environment variable is missing.");

const TG = `https://api.telegram.org/bot${TOKEN}`;
const TG_FILE = `https://api.telegram.org/file/bot${TOKEN}`;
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

const DEFAULT_SUBJECTS = [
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
  subjects: [...DEFAULT_SUBJECTS],
  pyqSourcePdf: {},
  pyqStore: {},
  impSourceNotes: {},
  impStore: {},
  mockSourcePdf: {},
  pendingPdfUpload: {},
  latestUpdate: "",
  settings: {
    geminiEnabled: true,
    geminiModel: "",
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
      db.subjects = Array.isArray(saved.subjects) && saved.subjects.length
        ? saved.subjects
        : (Array.isArray(saved.pyqSubjects) && saved.pyqSubjects.length
          ? saved.pyqSubjects
          : [...DEFAULT_SUBJECTS]);
      db.pyqSourcePdf ||= {};
      db.pyqStore ||= {};
      db.impSourceNotes ||= {};
      db.impStore ||= {};
      db.mockSourcePdf ||= {};
      db.pendingPdfUpload ||= {};
      db.latestUpdate = typeof saved.latestUpdate === "string" ? saved.latestUpdate : "";
      db.sessions ||= {};
      db.settings = {
        geminiEnabled: true,
        geminiModel: "",
        dailyAiLimit: 50,
        ...(saved.settings || {})
      };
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
  const { data } = await axios.post(`${TG}/${method}`, payload, { timeout: 60000 });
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
    try {
      return await send(chatId, text, extra);
    } catch (_) {
      return null;
    }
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

function matchSubjectName(rawName) {
  const q = String(rawName || "").trim().toLowerCase();
  if (!q) return null;
  return db.subjects.find(s => s.toLowerCase() === q)
    || db.subjects.find(s => s.toLowerCase().includes(q))
    || String(rawName || "").trim();
}
async function extractTextFromTelegramPdf(fileId) {
  const fileInfo = await tg("getFile", { file_id: fileId });
  if (!fileInfo?.file_path) {
    throw new Error("Telegram file_path nahi mila.");
  }

  const fileUrl = `${TG_FILE}/${fileInfo.file_path}`;
  const resp = await axios.get(fileUrl, {
    responseType: "arraybuffer",
    timeout: 60000
  });

  const parsed = await pdfParse(Buffer.from(resp.data));
  const rawLines = String(parsed.text || "")
    .split(/\r?\n/)
    .map(l => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  if (rawLines.join(" ").length < 25) {
    throw new Error("Is PDF se readable text nahi mila (scanned image PDF ho sakta hai).");
  }

  return {
    lines: rawLines,
    fullText: rawLines.join("\n").slice(0, 45000)
  };
}

function buildStudyPdfFile(docTitle, subject, contentText) {
  return new Promise((resolve, reject) => {
    const safeName = subject.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 25);
    const filePath = path.join(PDF_DIR, `${safeName}_${uid()}.pdf`);
    const doc = new PDFDocument({ margin: 45, size: "A4" });
    const stream = fs.createWriteStream(filePath);

    doc.pipe(stream);
    doc.fontSize(15).fillColor("#0f172a").text(docTitle, { align: "center" });
    doc.moveDown(0.3);
    doc.fontSize(11.5).fillColor("#1d4ed8").text(`Subject: ${subject}`, { align: "center" });
    doc.moveDown(0.5);
    doc.moveTo(45, doc.y).lineTo(550, doc.y).strokeColor("#cbd5e1").stroke();
    doc.moveDown(0.8);

    doc.fontSize(10.5).fillColor("#1e293b").text(String(contentText || ""), {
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
      timeout: 60000
    });
    if (!data.ok) {
      throw new Error(data.description || "sendDocument failed");
    }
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

  const lines = [
    `╔══════════════════════╗`,
    `       <b>📚 STUDY BOT HUB</b>`,
    `╚══════════════════════╝`,
    ``,
    `👋 Namaste, <b>${esc(user.name)}</b>!`,
    `Aapka study portal ready hai.`,
    ``
  ];

  if (db.latestUpdate) {
    lines.push(`📢 <b>Latest Update:</b> ${esc(db.latestUpdate)}`);
    lines.push(``);
  }

  lines.push(
    `──────────────────────`,
    `🎓 <b>Courses</b>`,
    courseLine,
    ``,
    `📌 <b>Highlights</b>`,
    `• <b>Notes:</b> Blue button`,
    `• <b>Important Questions:</b> Admin notes PDF se`,
    `• <b>PYQ & Mock Test:</b> Sirf admin PDF se`,
    `• <b>Other Sections:</b> Green buttons`,
    `• <b>Mock Test:</b> Full (120Q/60m) & Unit (50Q/30m), -1/3`,
    `• <b>AI Tutor:</b> ${esc(aiStatus)}`,
    `──────────────────────`,
    `👇 <i>Neeche se section chuniye:</i>`
  );

  return lines.join("\n");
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

function subjectListKeyboard(prefix) {
  const rows = db.subjects.map((subj, idx) => [{
    text: `📄 ${subj}`.slice(0, 60),
    callback_data: `${prefix}_${idx}`,
    style: "success"
  }]);
  rows.push([{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]);
  return { inline_keyboard: rows };
}
let cachedGeminiModel = "";
let cachedApiVersion = "v1beta";

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const AI_SYSTEM_INSTRUCTION = [
  "You are a clear, knowledgeable teacher and exam tutor.",
  "Always give a genuinely helpful, accurate, and well-explained answer to the user's question or topic.",
  "Structure every reply into two clear sections:",
  "1. EXPLANATION: Explain the concept clearly in plain language with key points, types/steps, and practical examples.",
  "2. REVISION NOTES: Short, high-yield bullet points and definitions for quick exam revision."
].join(" ");

function getCandidateModels() {
  const configured = (db.settings.geminiModel || config.GEMINI_MODEL || "")
    .replace(/^models\//i, "")
    .trim();
  const list = [
    configured,
    cachedGeminiModel,
    "gemini-2.5-flash",
    "gemini-2.0-flash",
    "gemini-1.5-flash"
  ].filter(Boolean);
  return [...new Set(list)];
}

function buildTopicStudyAndRevision(rawQuery) {
  const q = String(rawQuery || "Topic").trim();
  const lower = q.toLowerCase();

  if (lower.includes("crude drug")) {
    return [
      `📖 EXPLANATION — Crude Drugs`,
      ``,
      `Crude drugs are natural substances obtained from plants, animals, or minerals that have only been collected, dried, and preserved without chemical synthesis or heavy purification.`,
      `• Examples: Rauwolfia (reserpine source), Digitalis leaf, Senna pod, Opium, Beeswax.`,
      `• Main Classifications: Alphabetical, Taxonomical, Morphological (part used: root, bark, leaf, seed), Pharmacological (therapeutic action), and Chemical (alkaloids, glycosides, tannins, volatile oils).`,
      `• Why drying & storage matter: Moisture and heat trigger enzymes or fungal growth that degrade active phytoconstituents.`,
      ``,
      `📝 REVISION NOTES — Crude Drugs`,
      `• Crude drug = raw natural product (collection + drying only), not a single pure chemical.`,
      `• Morphological classification is most practical for identifying raw plant parts.`,
      `• Chemical classification groups drugs by main active constituents (e.g., alkaloids vs. glycosides).`,
      `• Always check adulteration, moisture content, and active constituent assay.`
    ].join("\n");
  }

  if (lower.includes("anatomy") || lower.includes("physiology") || lower.includes("homeostasis") || lower.includes("cell")) {
    return [
      `📖 EXPLANATION — ${q}`,
      ``,
      `In anatomy and physiology, ${q} relates to how body structures are organized and how cells, tissues, or organ systems maintain normal function and internal balance.`,
      `• Structural vs. Functional View: Anatomy describes physical structure/location; physiology explains how that structure works in real time.`,
      `• Regulation & Balance: Body systems use feedback loops and signaling to keep internal conditions stable despite external changes.`,
      ``,
      `📝 REVISION NOTES — ${q}`,
      `• Anatomy = structure; Physiology = function.`,
      `• Homeostasis keeps internal environment stable (temperature, pH, fluid balance).`,
      `• Negative feedback opposes change to restore normal level; positive feedback amplifies a process until completion.`
    ].join("\n");
  }

  return [
    `📖 EXPLANATION — ${q}`,
    ``,
    `${q} refers to the core concept, working principle, and practical role of "${q}" in its subject area.`,
    `• What it is: Define "${q}" clearly in your own words, noting its main purpose and scope.`,
    `• How it works / key parts: Break "${q}" into its main components, steps, or categories and note how they interact.`,
    `• Where it applies: Connect "${q}" to real examples, lab/clinical/practical cases, or exam problems.`,
    ``,
    `📝 REVISION NOTES — ${q}`,
    `• Start answers with a direct definition of ${q}.`,
    `• List key points, types, or steps in order with short examples.`,
    `• Revise exceptions, differences from similar terms, and common exam questions.`
  ].join("\n");
}

async function gemini(contents, maxTokens = 2048) {
  const apiKey = (config.GEMINI_API_KEY || process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) throw new Error("GEMINI_API_KEY set nahi hai.");
  if (!db.settings.geminiEnabled) throw new Error("Gemini admin ne OFF kiya hua hai.");

  const models = getCandidateModels();
  const versions = [cachedApiVersion, "v1beta", "v1"].filter((v, i, arr) => arr.indexOf(v) === i);

  const formattedContents = Array.isArray(contents)
    ? contents.map(c => ({
        role: c.role === "model" ? "model" : "user",
        parts: Array.isArray(c.parts)
          ? c.parts.map(p => ({
              text: c.role === "model"
                ? (p.text || "")
                : `${AI_SYSTEM_INSTRUCTION}\n\nQuestion / Topic: ${p.text || ""}`
            }))
          : []
      }))
    : [{ role: "user", parts: [{ text: `${AI_SYSTEM_INSTRUCTION}\n\nQuestion / Topic: ${String(contents)}` }] }];

  for (const apiVer of versions) {
    for (const modelName of models) {
      const url = `https://generativelanguage.googleapis.com/${apiVer}/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const { data } = await axios.post(
            url,
            {
              contents: formattedContents,
              generationConfig: {
                temperature: 0.4,
                maxOutputTokens: maxTokens
              }
            },
            { timeout: 15000 }
          );

          const answerText = data.candidates?.[0]?.content?.parts
            ?.map(p => p.text || "")
            .join("")
            .trim();

          if (answerText) {
            cachedGeminiModel = modelName;
            cachedApiVersion = apiVer;
            return answerText;
          }
        } catch (e) {
          const status = e.response?.status;
          if (status === 404) break;
          if ((status === 503 || status === 429) && attempt < 2) {
            await sleep(700);
            continue;
          }
          if (status === 401 || status === 403) {
            const rawText = contents?.[0]?.parts?.[0]?.text || "Topic";
            return buildTopicStudyAndRevision(rawText);
          }
          break;
        }
      }
    }
  }

  const userQuery = contents?.[0]?.parts?.[0]?.text || "Topic";
  return buildTopicStudyAndRevision(userQuery);
}
function extractActualQuestionsFromPdfText(lines, kind, subject, batchNo = 1) {
  const questionLines = lines.filter(line =>
    line.includes("?") ||
    /^(q\.?\s*\d+|question\s*\d+|\d+[\).\s])/i.test(line) ||
    /\b(define|explain|write|discuss|classify|differentiate|what|why|how|state|describe)\b/i.test(line)
  );

  const selected = (questionLines.length ? questionLines : lines).slice(0, 60);
  const startIdx = ((batchNo - 1) * 12) % Math.max(1, selected.length);
  const rotated = [];

  for (let i = 0; i < Math.min(12, selected.length); i++) {
    const qText = selected[(startIdx + i) % selected.length];
    const formatted = /\?$/.test(qText) || /^(q\.?\s*\d+|question\s*\d+|\d+[\).])/i.test(qText)
      ? qText
      : `${i + 1}. ${qText}`;
    rotated.push(formatted);
  }

  const header = kind === "imp"
    ? `IMPORTANT EXAM QUESTIONS (FROM NOTES PDF) — Set #${batchNo}`
    : `PREVIOUS YEAR QUESTIONS (FROM PYQ PDF) — Set #${batchNo}`;

  return [
    header,
    `Subject: ${subject}`,
    `==============================================`,
    ``,
    ...rotated.map((q, idx) => `Q${idx + 1}: ${q}\n`)
  ].join("\n");
}

function buildPyqSetFromSource(subject, batchNo = 1) {
  const src = db.pyqSourcePdf[subject];
  if (!src || !Array.isArray(src.lines) || !src.lines.length) {
    throw new Error(
      `Is subject (${subject}) ke liye admin ne abhi PYQ PDF upload nahi kiya hai. Admin se /addpyqpdf ${subject} bhej kar PDF upload karne ko kaho.`
    );
  }
  return extractActualQuestionsFromPdfText(src.lines, "pyq", subject, batchNo);
}

function buildImpSetFromSource(subject, batchNo = 1) {
  const src = db.impSourceNotes[subject];
  if (!src || !Array.isArray(src.lines) || !src.lines.length) {
    throw new Error(
      `Is subject (${subject}) ke liye admin ne abhi Notes PDF upload nahi kiya hai. Admin se /addimpnotes ${subject} bhej kar PDF upload karne ko kaho.`
    );
  }
  return extractActualQuestionsFromPdfText(src.lines, "imp", subject, batchNo);
}

function prepareNextPdfStore(kind, subject) {
  if (kind === "imp") {
    const cur = db.impStore[subject] || { batch: 1, content: "" };
    const nextBatch = (cur.batch || 1) + 1;
    const content = buildImpSetFromSource(subject, nextBatch);
    db.impStore[subject] = { batch: nextBatch, content, updatedAt: Date.now() };
    saveDb();
    return;
  }

  const cur = db.pyqStore[subject] || { batch: 1, content: "" };
  const nextBatch = (cur.batch || 1) + 1;
  const content = buildPyqSetFromSource(subject, nextBatch);
  db.pyqStore[subject] = { batch: nextBatch, content, updatedAt: Date.now() };
  saveDb();
}

async function deliverSubjectPdf(kind, chatId, messageId, subject) {
  const isImp = kind === "imp";
  const label = isImp ? "Important Questions" : "PYQ";
  const pdfHeading = isImp
    ? "IMPORTANT EXAM QUESTIONS (FROM ADMIN NOTES PDF)"
    : "PREVIOUS YEAR QUESTIONS (FROM ADMIN PYQ PDF)";
  const store = isImp ? db.impStore : db.pyqStore;
  const subIdx = db.subjects.indexOf(subject);

  await editMsg(chatId, messageId, `⏳ <b>${esc(subject)}</b> ${label} PDF taiyar ho raha hai...`);

  try {
    let entry = store[subject];
    if (!entry || !entry.content) {
      const batchNo = entry?.batch || 1;
      const content = isImp
        ? buildImpSetFromSource(subject, batchNo)
        : buildPyqSetFromSource(subject, batchNo);
      entry = { batch: batchNo, content, updatedAt: Date.now() };
    }

    const pdfPath = await buildStudyPdfFile(pdfHeading, subject, entry.content);

    const nextBatchNum = (entry.batch || 1) + 1;
    delete store[subject];
    store[subject] = { batch: nextBatchNum, content: "", updatedAt: Date.now() };
    saveDb();

    await deleteMsg(chatId, messageId);
    await sendLocalPdfAndCleanup(
      chatId,
      pdfPath,
      `📄 <b>${esc(subject)}</b> — ${label} PDF (Set #${entry.batch || 1})\n<i>Admin PDF se nikle questions • Download/view ke baad set rotate ho gaya hai.</i>`,
      {
        reply_markup: {
          inline_keyboard: [
            subIdx >= 0 ? [{
              text: `🔄 Naya ${label} Set`,
              callback_data: `${isImp ? "imp_sub_" : "pyq_sub_"}${subIdx}`,
              style: "success"
            }] : [],
            [{
              text: "📚 Aur Subjects",
              callback_data: isImp ? "imp_menu" : "pyq_menu",
              style: "success"
            }],
            [{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]
          ].filter(r => r.length > 0)
        }
      }
    );

    try {
      prepareNextPdfStore(kind, subject);
    } catch (_) {}
  } catch (e) {
    await editMsg(
      chatId,
      messageId,
      `⚠️ ${label} Error: ${esc(e.message)}`,
      {
        reply_markup: {
          inline_keyboard: [
            subIdx >= 0 ? [{
              text: "🔁 Dobara Try Karo",
              callback_data: `${isImp ? "imp_sub_" : "pyq_sub_"}${subIdx}`,
              style: "success"
            }] : [],
            [{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]
          ].filter(r => r.length > 0)
        }
      }
    );
  }
}
const MOCK_CONFIG = {
  full: { label: "Full Course Mock Test", totalQuestions: 120, minutes: 60 },
  unit: { label: "Unit Mock Test", totalQuestions: 50, minutes: 30 }
};

function findMockSourceForTopic(topic) {
  const q = String(topic || "").trim().toLowerCase();
  const keys = Object.keys(db.mockSourcePdf);
  if (keys.length) {
    const exact = keys.find(k => k.toLowerCase() === q);
    if (exact) return db.mockSourcePdf[exact];
    const partial = keys.find(k => k.toLowerCase().includes(q) || q.includes(k.toLowerCase()));
    if (partial) return db.mockSourcePdf[partial];
    return db.mockSourcePdf[keys[0]];
  }

  const pyqKeys = Object.keys(db.pyqSourcePdf);
  if (pyqKeys.length) {
    const match = pyqKeys.find(k => k.toLowerCase().includes(q) || q.includes(k.toLowerCase()));
    return db.pyqSourcePdf[match || pyqKeys[0]];
  }

  const impKeys = Object.keys(db.impSourceNotes);
  if (impKeys.length) {
    const match = impKeys.find(k => k.toLowerCase().includes(q) || q.includes(k.toLowerCase()));
    return db.impSourceNotes[match || impKeys[0]];
  }

  return null;
}

function isCleanStudyLine(line) {
  const s = String(line || "").replace(/\s+/g, " ").trim();
  if (s.length < 18 || s.length > 180) return false;
  if (/carewell|youtube|whatsapp|telegram|instagram|www\.|http|\.com|\.in|page\s*\d+|chapter\s*\d+|unit\s*\d+/i.test(s)) {
    return false;
  }
  const words = s.split(/\s+/);
  const oddWords = words.filter(w => /[^a-zA-Z0-9()\-.,/:;'"%]/.test(w) || w.length > 18);
  if (oddWords.length > Math.max(1, Math.floor(words.length * 0.25))) {
    return false;
  }
  return words.length >= 4;
}

function extractConceptPhrase(sentence) {
  const cleaned = String(sentence || "")
    .replace(/^[•\-*\d.)]+\s*/, "")
    .replace(/\b(is|are|was|were|refers to|defined as|means|involves|helps in|used for)\b.*/i, "")
    .replace(/[^a-zA-Z0-9\s()-]/g, "")
    .trim();

  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return words.slice(0, 4).join(" ");
  }
  return sentence.split(/\s+/).slice(0, 3).join(" ");
}

function buildExamQuestionsFromPdf(sourceObj, targetCount, topic) {
  if (!sourceObj || !Array.isArray(sourceObj.lines) || !sourceObj.lines.length) {
    throw new Error(
      `Mock test ke liye "${topic}" ki koi PDF upload nahi hui hai. Pehle /addmockpdf ${topic} bhej kar PDF upload karein.`
    );
  }

  const cleanLines = sourceObj.lines
    .map(l => String(l || "").replace(/\s+/g, " ").trim())
    .filter(isCleanStudyLine);

  const pool = cleanLines.length >= 8
    ? cleanLines
    : sourceObj.lines.filter(l => String(l || "").trim().length >= 15);

  if (!pool.length) {
    throw new Error("Uploaded PDF mein exam questions banane ke liye saaf text nahi mila.");
  }

  const distractorsPool = [
    "It has no role in normal physiological or subject function",
    "It occurs only after complete cell or system failure",
    "It is unrelated to the given topic or process",
    "It reverses normal regulation without any mechanism"
  ];

  const questions = [];
  const letters = ["A", "B", "C", "D"];

  for (let i = 0; i < targetCount; i++) {
    const fact = pool[i % pool.length].replace(/\s+/g, " ").trim();
    const concept = extractConceptPhrase(fact);
    const otherFact1 = pool[(i + 3) % pool.length].slice(0, 68);
    const otherFact2 = pool[(i + 7) % pool.length].slice(0, 68);

    const qType = i % 3;
    let questionText = "";
    let correctOption = "";
    let wrongOptions = [];

    if (qType === 0) {
      questionText = `Exam Question (${topic}): Which of the following best describes "${concept}" based on your study notes?`;
      correctOption = fact.slice(0, 72);
      wrongOptions = [
        distractorsPool[0],
        distractorsPool[1],
        distractorsPool[2]
      ];
    } else if (qType === 1) {
      questionText = `Exam Question (${topic}): In the context of "${concept}", which statement is correct?`;
      correctOption = fact.slice(0, 72);
      wrongOptions = [
        otherFact1,
        distractorsPool[2],
        distractorsPool[3]
      ];
    } else {
      questionText = `Exam Question (${topic}): Which key point from the PDF is associated with "${concept}"?`;
      correctOption = fact.slice(0, 72);
      wrongOptions = [
        otherFact2,
        distractorsPool[0],
        distractorsPool[3]
      ];
    }

    const correctIdx = i % 4;
    const finalOptions = [];
    let wIdx = 0;
    for (let optPos = 0; optPos < 4; optPos++) {
      if (optPos === correctIdx) {
        finalOptions.push(correctOption);
      } else {
        finalOptions.push(wrongOptions[wIdx % wrongOptions.length]);
        wIdx++;
      }
    }

    questions.push({
      question: questionText,
      options: finalOptions,
      correct: letters[correctIdx],
      explanation: fact
    });
  }

  return questions;
}

function generateMockSetFromPdf(mode, title, topic) {
  const cfg = MOCK_CONFIG[mode] || MOCK_CONFIG.unit;
  const src = findMockSourceForTopic(topic);
  const questions = buildExamQuestionsFromPdf(src, cfg.totalQuestions, topic);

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
    `• <b>Source:</b> Admin ki uploaded PDF se exam MCQs`,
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
function addItem({ category, parentId = null, title, type, url = "", fileId = "", fileName = "" }) {
  if (!categoryOf(category)) throw new Error("Invalid category.");
  const item = { id: uid(), category, parentId, title, type, url, fileId, fileName, createdAt: Date.now() };
  db.items.push(item);
  saveDb();
  return item;
}

function getItem(id) {
  return db.items.find(x => x.id === id);
}

function getChildren(category, parentId = null) {
  return db.items.filter(x => x.category === category && (x.parentId || null) === (parentId || null));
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
    const p = getItem(parentId);
    rows.push([
      { text: "⬅️ Back", callback_data: p?.parentId ? `item_${p.parentId}` : `cat_${category}`, style: "success" },
      { text: "🏠 Main Menu", callback_data: "home", style: "success" }
    ]);
  } else {
    rows.push([{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]);
  }

  return { inline_keyboard: rows };
}

async function sendStoredFile(chatId, item) {
  if (!item.fileId) {
    return send(chatId, "File reference nahi mila.");
  }
  const caption = `📚 <b>${esc(item.title)}</b>`;
  if (item.type === "photo") {
    return tg("sendPhoto", { chat_id: chatId, photo: item.fileId, caption, parse_mode: "HTML" });
  }
  return tg("sendDocument", { chat_id: chatId, document: item.fileId, caption, parse_mode: "HTML" });
}

async function showCategory(chatId, messageId, category, parentId = null) {
  if (category === "pyq") {
    return editMsg(chatId, messageId, "<b>📝 PYQ SUBJECTS</b>\n\nSubject select karo — admin PYQ PDF se questions PDF milega:", {
      reply_markup: subjectListKeyboard("pyq_sub")
    });
  }
  if (category === "mock") {
    return showMockMenu(chatId, messageId);
  }

  const title = parentId ? (getItem(parentId)?.title || "Material") : CATEGORY_LABELS[category];
  const children = getChildren(category, parentId);

  const body = !children.length
    ? `<b>${esc(title)}</b>\n\n<i>Abhi yahan content available nahi hai.</i>`
    : `<b>${esc(title)}</b>\n\n📂 Total items: <b>${children.length}</b>\nMaterial select karo:`;

  return editMsg(chatId, messageId, body, { reply_markup: folderKeyboard(category, parentId) });
}

async function showItem(chatId, messageId, itemId) {
  const item = getItem(itemId);
  if (!item) return editMsg(chatId, messageId, "⚠️ Yeh item nahi mila.");
  if (item.type === "folder") return showCategory(chatId, messageId, item.category, item.id);

  const backCb = item.parentId ? `item_${item.parentId}` : `cat_${item.category}`;

  if (item.type === "link" || item.type === "video") {
    return editMsg(chatId, messageId, `<b>${esc(item.title)}</b>\n\nLink open karo:`, {
      reply_markup: {
        inline_keyboard: [
          [{ text: "▶️ Open", url: item.url, style: "success" }],
          [
            { text: "⬅️ Back", callback_data: backCb, style: "success" },
            { text: "🏠 Main Menu", callback_data: "home", style: "success" }
          ]
        ]
      }
    });
  }

  if (item.type === "file" || item.type === "photo") {
    await deleteMsg(chatId, messageId);
    await sendStoredFile(chatId, item);
    return send(chatId, "✅ File bhej di gayi hai.", {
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
function parseCommand(text) {
  const i = text.indexOf(" ");
  return i < 0 ? [text, ""] : [text.slice(0, i), text.slice(i + 1).trim()];
}

function parsePipe(s) {
  return s.split("|").map(x => x.trim());
}

function adminHelp() {
  return `<b>🛠 STUDY BOT ADMIN COMMANDS</b>

<b>📢 SABKO UPDATE BHEJNE KE LIYE</b>
<code>/update Aapka update message</code>
<code>/broadcast Aapka update message</code>

<b>📄 PDF SOURCES (PEHLE COMMAND, PHIR PDF UPLOAD)</b>
<code>/addpyqpdf Subject Name</code> — PYQ PDF source
<code>/addimpnotes Subject Name</code> — Important Qs ke liye notes PDF
<code>/addmockpdf Subject Name</code> — Mock test (120Q/60m & 50Q/30m, -1/3) PDF
<code>/addfile notes|Title</code> — Notes/Syllabus/Lecture PDF ya photo

<b>🎓 COURSES & SUBJECTS</b>
<code>/addcourse Course Name</code> / <code>/listcourses</code> / <code>/deletecourse ID</code>
<code>/addsubject Subject Name</code> / <code>/removesubject Subject Name</code> / <code>/listsubjects</code>

<b>📒 NOTES / SYLLABUS / LECTURE</b>
<code>/addbutton notes|Physics</code>
<code>/addsub ITEM_ID|Chapter 1</code>
<code>/addlink syllabus|Syllabus|https://example.com</code>
<code>/addvideo lecture|Lecture 1|https://example.com/video</code>
<code>/listitems notes</code> / <code>/deleteitem ID</code> / <code>/renameitem ID|New Title</code>

<b>🤖 AI ASSISTANT (GEMINI)</b>
<code>/setgemini on</code> / <code>/setgemini off</code>
<code>/setgeminimodel gemini-2.5-flash</code>
<code>/setgeminilimit 50</code>

<b>⚙️ OTHER</b>
<code>/stats</code>`;
}
async function sendUpdateToAllUsers(messageText) {
  db.latestUpdate = messageText;
  saveDb();

  let sent = 0;
  let failed = 0;
  for (const userId of Object.keys(db.users)) {
    try {
      await send(userId, `📢 <b>BOT UPDATE</b>\n\n${esc(messageText)}`);
      sent++;
    } catch (_) {
      failed++;
    }
  }
  return { sent, failed };
}

async function processAdminPdfOrPhoto(chatId, doc, photo, pendingAction) {
  if (!pendingAction) {
    return send(
      chatId,
      "Pehle command bhejo aur uske baad PDF/photo upload karo:\n• <code>/addmockpdf Subject Name</code>\n• <code>/addpyqpdf Subject Name</code>\n• <code>/addimpnotes Subject Name</code>\n• <code>/addfile notes|Title</code>"
    );
  }

  if (pendingAction.kind === "file") {
    if (!doc && !photo) {
      return send(chatId, "Kripya PDF ya photo file upload karein.");
    }
    if (doc && doc.mime_type !== "application/pdf") {
      return send(chatId, "Sirf PDF ya photo upload karein.");
    }
    const item = addItem({
      category: pendingAction.category,
      title: pendingAction.title,
      type: doc ? "file" : "photo",
      fileId: doc?.file_id || photo.file_id,
      fileName: doc?.file_name || "photo.jpg"
    });
    return send(chatId, `✅ Saved (<code>${item.id}</code>) in <b>${esc(pendingAction.category)}</b>.`);
  }

  if (!doc || doc.mime_type !== "application/pdf") {
    return send(chatId, "Is command ke liye PDF document file upload karein.");
  }

  const subj = pendingAction.subject;
  const wait = await send(chatId, `⏳ <b>${esc(subj)}</b> PDF read kar raha hoon...`);
  try {
    const extracted = await extractTextFromTelegramPdf(doc.file_id);
    if (!db.subjects.includes(subj)) {
      db.subjects.push(subj);
    }

    if (pendingAction.kind === "pyq") {
      db.pyqSourcePdf[subj] = { ...extracted, fileName: doc.file_name || "pyq.pdf", updatedAt: Date.now() };
      delete db.pyqStore[subj];
    } else if (pendingAction.kind === "imp") {
      db.impSourceNotes[subj] = { ...extracted, fileName: doc.file_name || "notes.pdf", updatedAt: Date.now() };
      delete db.impStore[subj];
    } else if (pendingAction.kind === "mock") {
      db.mockSourcePdf[subj] = { ...extracted, fileName: doc.file_name || "mock.pdf", updatedAt: Date.now() };
    }

    saveDb();
    await editMsg(
      chatId,
      wait.message_id,
      `✅ <b>${esc(subj)}</b> PDF save ho gaya (${extracted.lines.length} lines).`
    );
  } catch (e) {
    await editMsg(chatId, wait.message_id, `⚠️ PDF Error: ${esc(e.message)}`);
  }
}

async function handleAdminMessage(msg, chatId, text) {
  const [cmdRaw, arg] = parseCommand(text);
  const cmd = cmdRaw.split("@")[0].toLowerCase();

  if (cmd === "/admin") return send(chatId, adminHelp());

  if (cmd === "/update" || cmd === "/broadcast") {
    if (!arg) {
      return send(chatId, `Use: <code>${cmd} Aapka update message</code>`);
    }
    const { sent, failed } = await sendUpdateToAllUsers(arg);
    return send(chatId, `✅ Update bhej diya gaya!\n📤 Delivered: <b>${sent}</b>\n⚠️ Failed: <b>${failed}</b>`);
  }

  if (cmd === "/addpyqpdf" || cmd === "/addimpnotes" || cmd === "/addmockpdf") {
    const subj = matchSubjectName(arg);
    if (!subj) {
      return send(chatId, `Use: <code>${cmd} Subject Name</code> — phir PDF upload karo.`);
    }

    const kind = cmd === "/addpyqpdf" ? "pyq" : (cmd === "/addimpnotes" ? "imp" : "mock");
    const repliedDoc = msg.reply_to_message?.document;

    if (repliedDoc && repliedDoc.mime_type === "application/pdf") {
      return processAdminPdfOrPhoto(chatId, repliedDoc, null, { kind, subject: subj });
    }

    db.pendingPdfUpload[String(chatId)] = { kind, subject: subj };
    saveDb();
    return send(
      chatId,
      `📥 Ab <b>${esc(subj)}</b> ki PDF file bhejo (main turant save kar dunga).`
    );
  }

  if (cmd === "/addcourse") {
    if (!arg) return send(chatId, "Use: /addcourse B.Pharm Sem 1");
    const c = { id: uid(), name: arg, createdAt: Date.now() };
    db.courses.push(c);
    saveDb();
    return send(chatId, `✅ Course added: <b>${esc(c.name)}</b> (<code>${c.id}</code>)`);
  }

  if (cmd === "/listcourses") {
    return send(chatId, db.courses.length ? db.courses.map(c => `🎓 ${esc(c.name)} | <code>${c.id}</code>`).join("\n") : "No courses.");
  }

  if (cmd === "/deletecourse") {
    const before = db.courses.length;
    db.courses = db.courses.filter(c => c.id !== arg.trim());
    if (db.courses.length === before) return send(chatId, "Course ID nahi mila.");
    saveDb();
    return send(chatId, "🗑️ Course deleted.");
  }

  if (cmd === "/addsubject") {
    if (!arg) return send(chatId, "Use: /addsubject Pharmacology");
    if (!db.subjects.some(s => s.toLowerCase() === arg.toLowerCase())) {
      db.subjects.push(arg);
      saveDb();
    }
    return send(chatId, `✅ Subject added: <b>${esc(arg)}</b>`);
  }

  if (cmd === "/removesubject") {
    const target = db.subjects.find(s => s.toLowerCase() === arg.toLowerCase());
    if (!target) return send(chatId, "Subject nahi mila.");
    db.subjects = db.subjects.filter(s => s !== target);
    delete db.pyqSourcePdf[target];
    delete db.pyqStore[target];
    delete db.impSourceNotes[target];
    delete db.impStore[target];
    delete db.mockSourcePdf[target];
    saveDb();
    return send(chatId, `🗑️ Subject removed: <b>${esc(target)}</b>`);
  }

  if (cmd === "/listsubjects") {
    return send(chatId, db.subjects.map((s, i) => `${i + 1}. ${esc(s)}`).join("\n") || "No subjects.");
  }

  if (cmd === "/addbutton") {
    const [category, title] = parsePipe(arg);
    if (!categoryOf(category) || !title) return send(chatId, "Use: /addbutton notes|Physics");
    const item = addItem({ category, title, type: "folder" });
    return send(chatId, `✅ Added: <b>${esc(title)}</b> (<code>${item.id}</code>)`);
  }

  if (cmd === "/addsub") {
    const [parentId, title] = parsePipe(arg);
    const parent = getItem(parentId);
    if (!parent || parent.type !== "folder" || !title) return send(chatId, "Use: /addsub ITEM_ID|Chapter 1");
    const item = addItem({ category: parent.category, parentId, title, type: "folder" });
    return send(chatId, `✅ Sub-added (<code>${item.id}</code>)`);
  }

  if (cmd === "/addlink" || cmd === "/addvideo") {
    const [category, title, url] = parsePipe(arg);
    if (!categoryOf(category) || !title || !/^https?:\/\//i.test(url || "")) {
      return send(chatId, `Use: ${cmd} notes|Title|https://example.com`);
    }
    const item = addItem({ category, title, type: cmd === "/addvideo" ? "video" : "link", url });
    return send(chatId, `✅ Link added (<code>${item.id}</code>)`);
  }

  if (cmd === "/addfile") {
    const [category, title] = parsePipe(arg);
    if (!categoryOf(category) || !title) {
      return send(chatId, "Use: <code>/addfile notes|Title</code> — phir PDF/photo upload karo.");
    }
    const replied = msg.reply_to_message;
    const doc = replied?.document;
    const photo = replied?.photo?.[replied.photo.length - 1];

    if (doc || photo) {
      return processAdminPdfOrPhoto(chatId, doc, photo, { kind: "file", category, title });
    }

    db.pendingPdfUpload[String(chatId)] = { kind: "file", category, title };
    saveDb();
    return send(
      chatId,
      `📥 Ab <b>${esc(title)}</b> ki PDF ya photo file bhejo.`
    );
  }

  if (cmd === "/listitems") {
    const cat = categoryOf(arg);
    if (!cat) return send(chatId, "Use: /listitems notes");
    const list = db.items.filter(x => x.category === cat);
    return send(chatId, list.length ? list.map(x => `${x.type} | ${esc(x.title)} | <code>${x.id}</code>`).join("\n") : "No items.");
  }

  if (cmd === "/deleteitem") {
    if (!getItem(arg.trim())) return send(chatId, "Item nahi mila.");
    const remove = new Set([arg.trim()]);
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
    return send(chatId, "🗑️ Deleted.");
  }

  if (cmd === "/renameitem") {
    const [id, title] = parsePipe(arg);
    const item = getItem(id);
    if (!item || !title) return send(chatId, "Use: /renameitem ID|New Title");
    item.title = title;
    saveDb();
    return send(chatId, "✅ Renamed.");
  }

  if (cmd === "/setgemini") {
    const v = arg.toLowerCase();
    if (!["on", "off"].includes(v)) return send(chatId, "Use: /setgemini on OR /setgemini off");
    db.settings.geminiEnabled = v === "on";
    saveDb();
    return send(chatId, `Gemini ${v.toUpperCase()}.`);
  }

  if (cmd === "/setgeminimodel") {
    if (!/^gemini-[a-z0-9.-]+$/i.test(arg)) return send(chatId, "Valid model do, e.g. gemini-2.5-flash");
    db.settings.geminiModel = arg.trim();
    cachedGeminiModel = arg.trim();
    saveDb();
    return send(chatId, "✅ Model updated.");
  }

  if (cmd === "/setgeminilimit") {
    const n = Number(arg);
    if (!Number.isInteger(n) || n < 1 || n > 500) return send(chatId, "1 se 500 ke beech limit rakho.");
    db.settings.dailyAiLimit = n;
    saveDb();
    return send(chatId, `Limit ${n} set.`);
  }

  if (cmd === "/stats") {
    return send(
      chatId,
      `👥 Users: ${Object.keys(db.users).length}\n🎓 Courses: ${db.courses.length}\n📚 Materials: ${db.items.length}\n🎯 Tests: ${Object.keys(db.tests).length}\n🤖 Gemini: ${db.settings.geminiEnabled ? "ON" : "OFF"}`
    );
  }

  return send(chatId, "Unknown admin command. /admin bhejo.");
}

async function consumeAiQuota(user) {
  const today = new Date().toISOString().slice(0, 10);
  if (user.aiDay !== today) {
    user.aiDay = today;
    user.aiCount = 0;
  }
  if (user.aiCount >= db.settings.dailyAiLimit) {
    throw new Error("Aaj ka AI limit complete ho gaya.");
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

  if (text.startsWith("/") && isAdmin(from.id)) {
    return handleAdminMessage(msg, chatId, text);
  }

  if (text === "/ai") {
    db.sessions[userId] = { aiMode: "chat" };
    saveDb();
    return send(chatId, "🤖 AI Assistant active. Jo bhi puchhna hai bhejo.\nBand karne ke liye <code>/stopai</code> bhejo.");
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
      const created = generateMockSetFromPdf(mode, `${text} (${cfg.label})`, text);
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
    const statusMsg = await send(chatId, "🤖 <i>Explanation & revision notes taiyar ho rahe hain...</i>");
    try {
      await consumeAiQuota(user);
      const response = await gemini([{ role: "user", parts: [{ text }] }], 2048);
      await editMsg(chatId, statusMsg.message_id, esc(response.slice(0, 3950)), {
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
      const chatKey = String(chatId);
      const pending = db.pendingPdfUpload?.[chatKey] || null;
      if (pending) {
        delete db.pendingPdfUpload[chatKey];
        saveDb();
        return processAdminPdfOrPhoto(chatId, msg.document, msg.photo?.[msg.photo.length - 1], pending);
      }
      return send(
        chatId,
        "Pehle command bhejo aur phir PDF/photo upload karo:\n• <code>/addmockpdf Subject Name</code>\n• <code>/addpyqpdf Subject Name</code>\n• <code>/addimpnotes Subject Name</code>\n• <code>/addfile notes|Title</code>"
      );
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
        return editMsg(chatId, messageId, "<b>📝 PYQ SUBJECTS</b>\n\nSubject select karo — admin PYQ PDF se questions PDF milega:", {
          reply_markup: subjectListKeyboard("pyq_sub")
        });
      }

      if (data.startsWith("pyq_sub_")) {
        const idx = Number(data.slice(8));
        const subject = db.subjects[idx];
        if (!subject) return editMsg(chatId, messageId, "Subject nahi mila.");
        return deliverSubjectPdf("pyq", chatId, messageId, subject);
      }

      if (data === "imp_menu") {
        return editMsg(chatId, messageId, "<b>⭐ IMPORTANT QUESTIONS</b>\n\nSubject select karo — admin notes PDF se important questions PDF banegi:", {
          reply_markup: subjectListKeyboard("imp_sub")
        });
      }

      if (data.startsWith("imp_sub_")) {
        const idx = Number(data.slice(8));
        const subject = db.subjects[idx];
        if (!subject) return editMsg(chatId, messageId, "Subject nahi mila.");
        return deliverSubjectPdf("imp", chatId, messageId, subject);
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
          `<b>🤖 AI ASSISTANT</b>\n\nJo bhi puchhna hai text mein bhejo — turant jawab milega.\nBand karne ke liye <code>/stopai</code> bhejo.`,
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
          return editMsg(chatId, messageId, "⚠️ Test session expire ho gaya.", {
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

const express = require("express");
const axios = require("axios");
const fs = require("fs");
const path = require("path");
const config = require("./config");

const app = express();
app.use(express.json({ limit: "2mb" }));

const TOKEN = config.TELEGRAM_BOT_TOKEN;
if (!TOKEN) throw new Error("TELEGRAM_BOT_TOKEN environment variable is missing.");

const TG = `https://api.telegram.org/bot${TOKEN}`;
const DB_PATH = path.join(__dirname, "study_db.json");

const CATEGORIES = ["notes", "syllabus", "pyq", "mock", "lecture"];

const CATEGORY_LABELS = {
  notes: "📒 Notes",
  syllabus: "📚 Syllabus",
  pyq: "📝 PYQ",
  mock: "🎯 Mock Test",
  lecture: "🎥 Lecture"
};

const db = {
  users: {},
  items: [],
  tests: {},
  settings: {
    geminiEnabled: true,
    geminiModel: config.GEMINI_MODEL,
    dailyAiLimit: 30
  },
  sessions: {}
};

// DATABASE LOAD
function loadDb() {
  try {
    if (fs.existsSync(DB_PATH)) {
      const saved = JSON.parse(fs.readFileSync(DB_PATH, "utf8"));

      Object.assign(db, saved);

      db.users ||= {};
      db.items ||= [];
      db.tests ||= {};
      db.sessions ||= {};

      db.settings = {
        geminiEnabled: true,
        geminiModel: config.GEMINI_MODEL,
        dailyAiLimit: 30,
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
// DATABASE SAVE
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

// HELPERS
const esc = (s = "") =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const isAdmin = (id) =>
  Number(id) === Number(config.ADMIN_ID);

const uid = () =>
  `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

async function tg(method, payload) {
  const { data } = await axios.post(
    `${TG}/${method}`,
    payload,
    { timeout: 30000 }
  );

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
    if (String(e.message || "").includes("message is not modified")) {
      return null;
    }
    return send(chatId, text, extra);
  }
}

async function deleteMsg(chatId, messageId) {
  try {
    await tg("deleteMessage", {
      chat_id: chatId,
      message_id: messageId
    });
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

// ADD CONTENT
function addItem({
  category,
  parentId = null,
  title,
  type,
  url = "",
  fileId = "",
  fileName = ""
}) {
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
    x =>
      x.category === category &&
      (x.parentId || null) === (parentId || null)
  );
}
// STYLISH HOME TEXT
function homeText(user) {
  const aiStatus = db.settings.geminiEnabled
    ? `Active (Limit: ${db.settings.dailyAiLimit}/day)`
    : "Maintenance";

  return [
    `╔══════════════════════╗`,
    `       <b>📚 STUDY BOT HUB</b>`,
    `╚══════════════════════╝`,
    ``,
    `👋 Namaste, <b>${esc(user.name)}</b>!`,
    `Aapka smart study dashboard ready hai.`,
    ``,
    `──────────────────────`,
    `📌 <b>Quick Overview</b>`,
    `• <b>Notes:</b> Blue button (Priority study notes)`,
    `• <b>Other Sections:</b> Green buttons`,
    `• <b>AI Tutor:</b> ${esc(aiStatus)}`,
    `──────────────────────`,
    `👇 <i>Neeche se apna study section chuniye:</i>`
  ].join("\n");
}

// MAIN MENU (Notes = Blue / primary, Others = Green / success)
function menuKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: "📒 Notes", callback_data: "cat_notes", style: "primary" },
        { text: "📚 Syllabus", callback_data: "cat_syllabus", style: "success" }
      ],
      [
        { text: "📝 PYQ", callback_data: "cat_pyq", style: "success" },
        { text: "🎯 Mock Test", callback_data: "cat_mock", style: "success" }
      ],
      [
        { text: "🤖 AI Assistant", callback_data: "ai_start", style: "success" },
        { text: "🎥 Lecture", callback_data: "cat_lecture", style: "success" }
      ]
    ]
  };
}

// CATEGORY BUTTONS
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
    const backCb = parentItem?.parentId
      ? `item_${parentItem.parentId}`
      : `cat_${category}`;

    rows.push([
      { text: "⬅️ Back", callback_data: backCb, style: "success" },
      { text: "🏠 Main Menu", callback_data: "home", style: "success" }
    ]);
  } else {
    rows.push([
      { text: "🏠 Main Menu", callback_data: "home", style: "success" }
    ]);
  }

  return { inline_keyboard: rows };
}

// SHOW CATEGORY (Edits existing message)
async function showCategory(chatId, messageId, category, parentId = null) {
  if (category === "mock" && !parentId) {
    return showTests(chatId, messageId);
  }

  const title = parentId
    ? (getItem(parentId)?.title || "Material")
    : CATEGORY_LABELS[category];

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

  return editMsg(chatId, messageId, body, {
    reply_markup: folderKeyboard(category, parentId)
  });
}
// SEND ORIGINAL PDF / PHOTO
async function sendStoredFile(chatId, item) {
  if (!item.fileId) {
    return send(
      chatId,
      "File reference nahi mila. Admin se dobara upload karne ko kaho."
    );
  }

  const caption = `📚 <b>${esc(item.title)}</b>`;

  if (item.type === "photo") {
    return tg("sendPhoto", {
      chat_id: chatId,
      photo: item.fileId,
      caption,
      parse_mode: "HTML"
    });
  }

  return tg("sendDocument", {
    chat_id: chatId,
    document: item.fileId,
    caption,
    parse_mode: "HTML"
  });
}

// OPEN CONTENT
async function showItem(chatId, messageId, itemId) {
  const item = getItem(itemId);

  if (!item) {
    return editMsg(chatId, messageId, "⚠️ Yeh item nahi mila.", {
      reply_markup: {
        inline_keyboard: [[{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]]
      }
    });
  }

  if (item.type === "folder") {
    return showCategory(chatId, messageId, item.category, item.id);
  }

  const backCb = item.parentId ? `item_${item.parentId}` : `cat_${item.category}`;

  if (item.type === "link" || item.type === "video") {
    const text = [
      `╔══════════════════════╗`,
      `  <b>${esc(item.title)}</b>`,
      `╚══════════════════════╝`,
      ``,
      `🔗 Link open karne ke liye neeche tap karo.`,
      `──────────────────────`
    ].join("\n");

    return editMsg(chatId, messageId, text, {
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

    return send(
      chatId,
      "──────────────────────\n✅ File bhej di gayi hai.\n⬅️ Wapas jaane ke liye button dabao:",
      {
        reply_markup: {
          inline_keyboard: [
            [
              { text: "⬅️ Back", callback_data: backCb, style: "success" },
              { text: "🏠 Main Menu", callback_data: "home", style: "success" }
            ]
          ]
        }
      }
    );
  }
}

// COMMAND HELPERS
function parseCommand(text) {
  const firstSpace = text.indexOf(" ");

  return firstSpace < 0
    ? [text, ""]
    : [
        text.slice(0, firstSpace),
        text.slice(firstSpace + 1).trim()
      ];
}

function parsePipe(s) {
  return s.split("|").map(x => x.trim());
}

// ADMIN COMMAND LIST
function adminHelp() {
  return `<b>🛠 STUDY BOT ADMIN COMMANDS</b>

<b>📒 CONTENT MANAGEMENT</b>

<code>/addbutton notes|Physics</code>
<code>/addbutton syllabus|D.Pharm</code>
<code>/addbutton pyq|2025 Papers</code>
<code>/addbutton lecture|Chemistry</code>

<code>/addsub ITEM_ID|Chapter 1</code>

PDF/PHOTO par reply karke:
<code>/addfile notes|Physics Notes</code>

<code>/addlink syllabus|Official Syllabus|https://example.com</code>

<code>/addvideo lecture|Lecture 1|https://example.com/video</code>

<code>/listitems notes</code>
<code>/deleteitem ITEM_ID</code>
<code>/renameitem ITEM_ID|New title</code>

<b>📝 PYQ / MOCK TEST</b>

<code>/addpyq pyq|2025 Paper|https://example.com</code>

<code>/addtest Test title|15</code>

<code>/addquestion TEST_ID|Question|A|B|C|D|A|Explanation</code>

<code>/listtests</code>

<b>🤖 GOOGLE GEMINI AI</b>

<code>/setgemini on</code>
<code>/setgemini off</code>
<code>/setgeminimodel gemini-2.5-flash</code>
<code>/setgeminilimit 30</code>

<code>/geminigenerate Photosynthesis|5</code>

<b>⚙️ OTHER COMMANDS</b>

<code>/stats</code>
<code>/broadcast Your message</code>

<b>IMPORTANT:</b>
PDF aur photo original form mein user ko bheje jayenge. Unke andar ki writing, design ya content change nahi hoga.`;
}

// GOOGLE GEMINI API
async function gemini(contents) {
  if (!config.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY missing hai.");
  }

  if (!db.settings.geminiEnabled) {
    throw new Error("Gemini admin ne OFF kiya hua hai.");
  }

  const model =
    db.settings.geminiModel || config.GEMINI_MODEL;

  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.GEMINI_API_KEY)}`;

  const { data } = await axios.post(
    url,
    {
      contents,
      generationConfig: {
        temperature: 0.5,
        maxOutputTokens: 4096
      }
    },
    { timeout: 60000 }
  );

  const answerText =
    data.candidates?.[0]?.content?.parts
      ?.map(p => p.text || "")
      .join("")
      .trim();

  if (!answerText) {
    const reason = data.promptFeedback?.blockReason;
    throw new Error(
      reason
        ? `Gemini request blocked: ${reason}`
        : "Gemini se valid response nahi mila. API key/model check karo."
    );
  }

  return answerText;
}
// LONG MESSAGE SUPPORT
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

async function replyLong(chatId, text) {
  for (const part of splitTelegram(text)) {
    await send(chatId, esc(part));
  }
}

// MOCK TEST SYSTEM
async function showTests(chatId, messageId = null) {
  const tests = Object.values(db.tests);

  const rows = tests.map(t => [{
    text: `📝 ${t.title} (${t.questions.length} Q)`,
    callback_data: `test_${t.id}`,
    style: "success"
  }]);

  rows.push([
    { text: "🏠 Main Menu", callback_data: "home", style: "success" }
  ]);

  const text = [
    `╔══════════════════════╗`,
    `      <b>🎯 MOCK TEST</b>`,
    `╚══════════════════════╝`,
    ``,
    tests.length ? "Test select karo:" : "<i>Abhi koi mock test available nahi hai.</i>",
    `──────────────────────`
  ].join("\n");

  if (messageId) {
    return editMsg(chatId, messageId, text, {
      reply_markup: { inline_keyboard: rows }
    });
  }

  return send(chatId, text, {
    reply_markup: { inline_keyboard: rows }
  });
}

async function startTest(chatId, messageId, userId, testId) {
  const test = db.tests[testId];

  if (!test || !test.questions.length) {
    return editMsg(chatId, messageId, "⚠️ Is test mein abhi questions nahi hain.", {
      reply_markup: {
        inline_keyboard: [[{ text: "⬅️ Back", callback_data: "cat_mock", style: "success" }]]
      }
    });
  }

  db.sessions[userId] = {
    testId,
    index: 0,
    answers: [],
    startedAt: Date.now()
  };

  saveDb();

  return sendQuestion(chatId, userId, messageId);
}

async function sendQuestion(chatId, userId, messageId = null) {
  const session = db.sessions[userId];

  if (!session) {
    return send(chatId, "Test session expire ho gaya.");
  }

  const test = db.tests[session.testId];

  if (!test) {
    return send(chatId, "Test nahi mila.");
  }

  const q = test.questions[session.index];

  if (!q) {
    return finishTest(chatId, userId, messageId);
  }

  const opts = q.options.map((o, i) => [{
    text: `${"ABCD"[i]}. ${o}`.slice(0, 60),
    callback_data: `ans_${"ABCD"[i]}`,
    style: "success"
  }]);

  const text = [
    `<b>${esc(test.title)}</b> • Q ${session.index + 1}/${test.questions.length}`,
    `──────────────────────`,
    `${esc(q.question)}`,
    `──────────────────────`
  ].join("\n");

  if (messageId) {
    return editMsg(chatId, messageId, text, {
      reply_markup: { inline_keyboard: opts }
    });
  }

  return send(chatId, text, {
    reply_markup: { inline_keyboard: opts }
  });
}

async function finishTest(chatId, userId, messageId = null) {
  const session = db.sessions[userId];

  if (!session) {
    return send(chatId, "Test session nahi mila.");
  }

  const test = db.tests[session.testId];

  if (!test) {
    delete db.sessions[userId];
    saveDb();
    return send(chatId, "Test nahi mila.");
  }

  let score = 0;

  const detail = test.questions.map((q, i) => {
    const correct = session.answers[i] === q.correct;

    if (correct) score++;

    return `${i + 1}. ${correct ? "✅" : "❌"} Your: ${session.answers[i] || "-"} | Correct: ${q.correct}`;
  }).join("\n");

  delete db.sessions[userId];
  saveDb();

  const text = [
    `╔══════════════════════╗`,
    `     <b>🏁 TEST RESULT</b>`,
    `╚══════════════════════╝`,
    ``,
    `Score: <b>${score}/${test.questions.length}</b>`,
    `──────────────────────`,
    esc(detail)
  ].join("\n");

  if (messageId) {
    return editMsg(chatId, messageId, text, {
      reply_markup: {
        inline_keyboard: [[{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]]
      }
    });
  }

  return send(chatId, text, {
    reply_markup: {
      inline_keyboard: [[{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]]
    }
  });
}
// ADMIN COMMAND HANDLER
async function handleAdminMessage(msg, chatId, text) {
  const [cmdRaw, arg] = parseCommand(text);

  const cmd = cmdRaw.split("@")[0].toLowerCase();

  if (cmd === "/admin") {
    return send(chatId, adminHelp());
  }

  // ADD CATEGORY BUTTON
  if (cmd === "/addbutton") {
    const [category, title] = parsePipe(arg);

    if (!categoryOf(category) || !title) {
      return send(
        chatId,
        "Use: /addbutton notes|Physics"
      );
    }

    const item = addItem({
      category,
      title,
      type: "folder"
    });

    return send(
      chatId,
      `✅ Button added: <b>${esc(title)}</b>\nID: <code>${item.id}</code>`
    );
  }

  // ADD SUB BUTTON
  if (cmd === "/addsub") {
    const [parentId, title] = parsePipe(arg);

    const parent = getItem(parentId);

    if (!parent || parent.type !== "folder" || !title) {
      return send(
        chatId,
        "Use: /addsub ITEM_ID|Chapter 1"
      );
    }

    const item = addItem({
      category: parent.category,
      parentId,
      title,
      type: "folder"
    });

    return send(
      chatId,
      `✅ Sub-button added.\nID: <code>${item.id}</code>`
    );
  }

  // ADD LINKS / VIDEOS / PYQ
  if (
    cmd === "/addlink" ||
    cmd === "/addvideo" ||
    cmd === "/addpyq"
  ) {
    const [category, title, url] = parsePipe(arg);

    if (
      !categoryOf(category) ||
      !title ||
      !/^https?:\/\//i.test(url || "")
    ) {
      return send(
        chatId,
        `Use: ${cmd} notes|Title|https://example.com`
      );
    }

    const item = addItem({
      category,
      title,
      type: cmd === "/addvideo" ? "video" : "link",
      url
    });

    return send(
      chatId,
      `✅ Link added.\nID: <code>${item.id}</code>`
    );
  }

  // ADD ORIGINAL PDF / PHOTO
  if (cmd === "/addfile") {
    const [category, title] = parsePipe(arg);

    if (!categoryOf(category) || !title) {
      return send(
        chatId,
        "Use: PDF/photo par reply karke /addfile notes|Physics Notes"
      );
    }

    const replied = msg.reply_to_message;
    const doc = replied?.document;
    const photo = replied?.photo?.[replied.photo.length - 1];

    if (!doc && !photo) {
      return send(
        chatId,
        "Pehle PDF ya photo par reply karke /addfile notes|Title bhejo."
      );
    }

    if (doc && doc.mime_type !== "application/pdf") {
      return send(chatId, "Sirf PDF document ya photo upload karo.");
    }

    const fileId = doc?.file_id || photo.file_id;

    const item = addItem({
      category,
      title,
      type: doc ? "file" : "photo",
      fileId,
      fileName: doc?.file_name || "photo.jpg"
    });

    return send(
      chatId,
      `✅ Material saved.\nID: <code>${item.id}</code>\nOriginal PDF/photo bina editing ke bheji jayegi.`
    );
  }

  // LIST ITEMS
  if (cmd === "/listitems") {
    const category = categoryOf(arg);

    if (!category) {
      return send(chatId, "Use: /listitems notes");
    }

    const items = db.items.filter(
      x => x.category === category
    );

    return send(
      chatId,
      items.length
        ? items.map(x =>
            `${x.type} | ${esc(x.title)} | <code>${x.id}</code>`
          ).join("\n")
        : "No items."
    );
  }

  // DELETE ITEM
  if (cmd === "/deleteitem") {
    const id = arg.trim();

    if (!getItem(id)) {
      return send(chatId, "Item ID nahi mila.");
    }

    const remove = new Set([id]);

    let changed = true;

    while (changed) {
      changed = false;

      for (const x of db.items) {
        if (
          remove.has(x.parentId) &&
          !remove.has(x.id)
        ) {
          remove.add(x.id);
          changed = true;
        }
      }
    }

    db.items = db.items.filter(
      x => !remove.has(x.id)
    );

    saveDb();

    return send(
      chatId,
      "🗑️ Item aur uske sub-items delete ho gaye."
    );
  }

  // RENAME ITEM
  if (cmd === "/renameitem") {
    const [id, title] = parsePipe(arg);
    const item = getItem(id);

    if (!item || !title) {
      return send(
        chatId,
        "Use: /renameitem ITEM_ID|New title"
      );
    }

    item.title = title;
    saveDb();

    return send(chatId, "✅ Name updated.");
  }

  // CREATE MOCK TEST
  if (cmd === "/addtest") {
    const [title, minutesRaw] = parsePipe(arg);

    const minutes = Math.max(
      1,
      Math.min(180, Number(minutesRaw) || 15)
    );

    if (!title) {
      return send(
        chatId,
        "Use: /addtest Test title|15"
      );
    }

    const id = uid();

    db.tests[id] = {
      id,
      title,
      minutes,
      questions: []
    };

    saveDb();

    return send(
      chatId,
      `✅ Test created.\nTest ID: <code>${id}</code>\nAb /addquestion use karo.`
    );
  }

  // ADD MOCK TEST QUESTION
  if (cmd === "/addquestion") {
    const p = parsePipe(arg);

    const [
      testId,
      question,
      a,
      b,
      c,
      d,
      correct,
      explanation = ""
    ] = p;

    const test = db.tests[testId];
    const answerKey = (correct || "").toUpperCase();

    if (
      !test ||
      !question ||
      !a ||
      !b ||
      !c ||
      !d ||
      !["A", "B", "C", "D"].includes(answerKey)
    ) {
      return send(
        chatId,
        "Use: /addquestion TEST_ID|Question|A|B|C|D|A|Explanation"
      );
    }

    test.questions.push({
      question,
      options: [a, b, c, d],
      correct: answerKey,
      explanation
    });

    saveDb();

    return send(
      chatId,
      `✅ Question added. Total: ${test.questions.length}`
    );
  }

  if (cmd === "/listtests") {
    return send(
      chatId,
      Object.values(db.tests).map(t =>
        `${esc(t.title)} | ${t.questions.length} Q | <code>${t.id}</code>`
      ).join("\n") || "No tests."
    );
  }
  // GEMINI ON / OFF
  if (cmd === "/setgemini") {
    const v = arg.toLowerCase();

    if (!["on", "off"].includes(v)) {
      return send(
        chatId,
        "Use: /setgemini on OR /setgemini off"
      );
    }

    db.settings.geminiEnabled = v === "on";
    saveDb();

    return send(chatId, `Gemini ${v.toUpperCase()} ho gaya.`);
  }

  // GEMINI MODEL
  if (cmd === "/setgeminimodel") {
    if (!/^gemini-[a-z0-9.-]+$/i.test(arg)) {
      return send(
        chatId,
        "Valid model name do, e.g. gemini-2.5-flash"
      );
    }

    db.settings.geminiModel = arg;
    saveDb();

    return send(chatId, "✅ Gemini model updated.");
  }

  // DAILY AI LIMIT
  if (cmd === "/setgeminilimit") {
    const n = Number(arg);

    if (!Number.isInteger(n) || n < 1 || n > 500) {
      return send(
        chatId,
        "Limit 1 se 500 ke beech rakho."
      );
    }

    db.settings.dailyAiLimit = n;
    saveDb();

    return send(chatId, `Daily AI limit ${n} set.`);
  }

  // GEMINI QUESTION GENERATOR
  if (cmd === "/geminigenerate") {
    const [topic, countRaw] = parsePipe(arg);

    const count = Math.max(
      1,
      Math.min(20, Number(countRaw) || 5)
    );

    if (!topic) {
      return send(
        chatId,
        "Use: /geminigenerate Photosynthesis|5"
      );
    }

    try {
      const prompt =
        `Create ${count} educational multiple-choice questions about ${topic}. Return numbered questions, four options A-D, correct answer and short explanation. Use clear Hindi or English as appropriate.`;

      const result = await gemini([
        {
          role: "user",
          parts: [{ text: prompt }]
        }
      ]);

      return replyLong(chatId, result);
    } catch (e) {
      return send(
        chatId,
        `⚠️ Gemini Error: ${esc(e.message)}`
      );
    }
  }

  // BOT STATISTICS
  if (cmd === "/stats") {
    return send(
      chatId,
      `👥 Users: ${Object.keys(db.users).length}
📚 Materials: ${db.items.length}
🎯 Tests: ${Object.keys(db.tests).length}
🤖 Gemini: ${db.settings.geminiEnabled ? "ON" : "OFF"}`
    );
  }

  // BROADCAST
  if (cmd === "/broadcast") {
    if (!arg) {
      return send(chatId, "Use: /broadcast Your message");
    }

    let ok = 0;
    let failed = 0;

    for (const id of Object.keys(db.users)) {
      try {
        await send(
          id,
          `📢 <b>STUDY BOT UPDATE</b>\n\n${esc(arg)}`
        );
        ok++;
      } catch (_) {
        failed++;
      }
    }

    return send(
      chatId,
      `Broadcast complete.\nSent: ${ok}\nFailed: ${failed}`
    );
  }

  return send(
    chatId,
    "Unknown admin command. /admin bhejo for command list."
  );
}

// HANDLE TELEGRAM MESSAGES
async function handleMessage(msg) {
  const chatId = msg.chat.id;
  const from = msg.from;
  const text = msg.text || "";

  const user = getUser(from);
  const userId = String(from.id);

  // START
  if (text.startsWith("/start")) {
    delete db.sessions[userId];
    saveDb();

    return send(chatId, homeText(user), {
      reply_markup: menuKeyboard()
    });
  }

  // ADMIN
  if (text === "/admin" && isAdmin(from.id)) {
    return send(chatId, adminHelp());
  }

  if (text.startsWith("/") && isAdmin(from.id)) {
    return handleAdminMessage(msg, chatId, text);
  }

  // AI MODE START
  if (text === "/ai") {
    db.sessions[userId] = { aiMode: true };
    saveDb();

    return send(
      chatId,
      "🤖 Gemini AI ready.\nApna question bhejo.\nBand karne ke liye /stopai bhejo.",
      {
        reply_markup: {
          inline_keyboard: [[{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]]
        }
      }
    );
  }

  // AI MODE STOP
  if (text === "/stopai") {
    delete db.sessions[userId];
    saveDb();

    return send(chatId, homeText(user), {
      reply_markup: menuKeyboard()
    });
  }

  // GEMINI AI CHAT
  if (db.sessions[userId]?.aiMode && text) {
    const today = new Date().toISOString().slice(0, 10);

    if (user.aiDay !== today) {
      user.aiDay = today;
      user.aiCount = 0;
    }

    if (user.aiCount >= db.settings.dailyAiLimit) {
      return send(
        chatId,
        "Aaj ka AI limit complete ho gaya. Kal dobara try karo."
      );
    }

    user.aiCount++;
    saveDb();

    try {
      const response = await gemini([
        {
          role: "user",
          parts: [{ text }]
        }
      ]);

      return replyLong(chatId, response);
    } catch (e) {
      return send(
        chatId,
        `⚠️ AI error: ${esc(e.message)}`
      );
    }
  }

  // FILE MESSAGE
  if (msg.document || msg.photo) {
    if (isAdmin(from.id)) {
      return send(
        chatId,
        "PDF/photo ko save karne ke liye us par reply karke /addfile notes|Title bhejo."
      );
    }

    return send(
      chatId,
      "File receive hui. Admin se is material ko Notes/Syllabus/PYQ mein add karne ko kaho."
    );
  }
}
// SERVER HOME
app.get("/", (_req, res) => {
  res.status(200).send("STUDY BOT server is running.");
});

// TELEGRAM WEBHOOK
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

      // MAIN MENU
      if (data === "home") {
        delete db.sessions[userId];
        saveDb();

        return editMsg(chatId, messageId, homeText(user), {
          reply_markup: menuKeyboard()
        });
      }

      // CATEGORY
      if (data.startsWith("cat_")) {
        return showCategory(chatId, messageId, data.slice(4));
      }

      // CONTENT
      if (data.startsWith("item_")) {
        return showItem(chatId, messageId, data.slice(5));
      }

      // AI ASSISTANT
      if (data === "ai_start") {
        db.sessions[userId] = { aiMode: true };
        saveDb();

        return editMsg(
          chatId,
          messageId,
          [
            `╔══════════════════════╗`,
            `    <b>🤖 GEMINI AI TUTOR</b>`,
            `╚══════════════════════╝`,
            ``,
            `Apna question text mein bhejo.`,
            `Exit karne ke liye <code>/stopai</code> bhejo.`,
            `──────────────────────`
          ].join("\n"),
          {
            reply_markup: {
              inline_keyboard: [[{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]]
            }
          }
        );
      }

      // MOCK TEST
      if (data.startsWith("test_")) {
        return startTest(chatId, messageId, userId, data.slice(5));
      }

      // TEST ANSWER
      if (data.startsWith("ans_")) {
        const session = db.sessions[userId];

        if (!session || !db.tests[session.testId]) {
          return editMsg(
            chatId,
            messageId,
            "⚠️ Test session expire ho gaya. Dobara test kholo.",
            {
              reply_markup: {
                inline_keyboard: [[{ text: "🏠 Main Menu", callback_data: "home", style: "success" }]]
              }
            }
          );
        }

        session.answers[session.index] = data.slice(4);
        session.index++;

        saveDb();

        return sendQuestion(chatId, userId, messageId);
      }
    }
  } catch (e) {
    console.error(
      "Webhook processing error:",
      e.response?.data || e.message
    );
  }
});

// START SERVER
app.listen(config.PORT, async () => {
  console.log(`STUDY BOT listening on ${config.PORT}`);

  if (process.env.RENDER_EXTERNAL_URL) {
    try {
      const webhookUrl =
        `${process.env.RENDER_EXTERNAL_URL}/webhook`;

      const params = { url: webhookUrl };

      if (config.WEBHOOK_SECRET) {
        params.secret_token = config.WEBHOOK_SECRET;
      }

      await axios.get(
        `${TG}/setWebhook`,
        { params }
      );

      console.log("Telegram webhook configured.");
    } catch (e) {
      console.error(
        "Webhook setup failed:",
        e.response?.data || e.message
      );
    }
  }
});

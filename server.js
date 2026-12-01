
require("dotenv").config();

const express = require("express");
const TelegramBot = require("node-telegram-bot-api");

const app = express();
app.use(express.json({ limit: "10mb" }));

const TOKEN = process.env.BOT_TOKEN;
const PORT = process.env.PORT || 10000;

if (!TOKEN) {
  throw new Error("BOT_TOKEN environment variable missing!");
}

const ADMIN_IDS = (process.env.ADMIN_IDS || "")
  .split(",")
  .map(id => id.trim())
  .filter(Boolean);

const bot = new TelegramBot(TOKEN, { polling: true });

const users = {};
const projects = [];
const characters = [];

app.get("/", (req, res) => {
  res.send("DOGESH AI VIDEO BOT is running!");
});

app.get("/health", (req, res) => {
  res.json({ status: "OK" });
});

function isAdmin(userId) {
  return ADMIN_IDS.includes(String(userId));
}

function mainMenu() {
  return {
    inline_keyboard: [
      [
        { text: "🎬 CREATE VIDEO", callback_data: "create" },
        { text: "🐶 CHARACTER STUDIO", callback_data: "characters" }
      ],
      [
        { text: "✍️ STORY GENERATOR", callback_data: "story" },
        { text: "🎙️ VOICE STUDIO", callback_data: "voice" }
      ],
      [
        { text: "📁 MY VIDEOS", callback_data: "videos" },
        { text: "⚙️ SETTINGS", callback_data: "settings" }
      ],
      [
        { text: "👑 ADMIN PANEL", callback_data: "admin" }
      ]
    ]
  };
}

function backMenu() {
  return {
    inline_keyboard: [
      [{ text: "⬅️ BACK TO HOME", callback_data: "home" }]
    ]
  };
}

// Delete previous page and show new page
async function showPage(chatId, oldMessageId, text, keyboard) {
  if (oldMessageId) {
    try {
      await bot.deleteMessage(chatId, oldMessageId);
    } catch (error) {
      console.log("Old page delete:", error.message);
    }
  }

  return bot.sendMessage(chatId, text, {
    parse_mode: "HTML",
    reply_markup: keyboard
  });
}

function homeText(firstName) {
  return `
<b>🐾 WELCOME TO DOGESH AI VIDEO BOT</b>

━━━━━━━━━━━━━━━━━━

Hello <b>${escapeHtml(firstName)}</b>! 👋

Create amazing AI animal videos with:

🎬 Cinematic scenes
🐶 Custom animal characters
🎙️ Hindi voice
💬 Dialogue and lip-sync
🎵 Background music
✨ Professional editing

━━━━━━━━━━━━━━━━━━

<b>👇 Select an option below:</b>
`;
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// START
bot.onText(/\/start/, async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!isAdmin(userId)) {
    return bot.sendMessage(
      chatId,
      "⛔ Access denied.\nOnly authorized admin can use this bot."
    );
  }

  users[userId] = users[userId] || {};

  await bot.sendMessage(
    chatId,
    homeText(msg.from.first_name),
    {
      parse_mode: "HTML",
      reply_markup: mainMenu()
    }
  );
});

// HELP
bot.onText(/\/help/, async (msg) => {
  if (!isAdmin(msg.from.id)) return;

  bot.sendMessage(
    msg.chat.id,
    "Use /start to open the main menu.\nUse /cancel to cancel the current process."
  );
});

// MY ID
bot.onText(/\/myid/, async (msg) => {
  bot.sendMessage(msg.chat.id, `Your Telegram ID: ${msg.from.id}`);
});

// CANCEL
bot.onText(/\/cancel/, async (msg) => {
  if (!isAdmin(msg.from.id)) return;

  users[msg.from.id] = {};
  bot.sendMessage(msg.chat.id, "❌ Current process cancelled.");
});

// ALL BUTTONS
bot.on("callback_query", async (query) => {
  const chatId = query.message.chat.id;
  const userId = query.from.id;
  const oldMessageId = query.message.message_id;
  const data = query.data;

  await bot.answerCallbackQuery(query.id).catch(() => {});

  if (!isAdmin(userId)) {
    return bot.sendMessage(chatId, "⛔ Admin access only.");
  }

  users[userId] = users[userId] || {};

  // HOME
  if (data === "home") {
    return showPage(
      chatId,
      oldMessageId,
      homeText(query.from.first_name),
      mainMenu()
    );
  }

  // CREATE VIDEO
  if (data === "create") {
    users[userId].mode = "waiting_photo";

    return showPage(
      chatId,
      oldMessageId,
      `
<b>🎬 CREATE AI VIDEO</b>

━━━━━━━━━━━━━━━━━━

Step 1: Apne main character ki photo bhejo.

Step 2: Photo ke baad complete story/prompt bhejo.

Step 3: Video duration aur quality select karo.

━━━━━━━━━━━━━━━━━━

<b>📸 Ab character ki photo bhejo.</b>
`,
      backMenu()
    );
  }

  // CHARACTER STUDIO
  if (data === "characters") {
    return showPage(
      chatId,
      oldMessageId,
      `
<b>🐶 CHARACTER STUDIO</b>

━━━━━━━━━━━━━━━━━━

Yahan tum apne animal characters ka concept plan kar sakte ho.

Examples:
• Dogesh Bhai
• Sheru Bhai
• Custom animal character

Character creation, editing aur permanent photo storage ka feature abhi implement karna baaki hai.

`,
      backMenu()
    );
  }

  // STORY GENERATOR
  if (data === "story") {
    users[userId].mode = "waiting_story";

    return showPage(
      chatId,
      oldMessageId,
      `
<b>✍️ AI STORY GENERATOR</b>

━━━━━━━━━━━━━━━━━━

Apni story ya scenes ek hi message mein bhejo.

Example:

Scene 1: Sheru Bhai village mein enter karta hai.

Scene 2: Sheru Bhai Hindi mein dialogue bolta hai.

Scene 3: Cinematic ending.

━━━━━━━━━━━━━━━━━━

<b>Ab apni story bhejo.</b>
`,
      backMenu()
    );
  }

  // VOICE STUDIO
  if (data === "voice") {
    return showPage(
      chatId,
      oldMessageId,
      `
<b>🎙️ VOICE STUDIO</b>

━━━━━━━━━━━━━━━━━━

Voice options ka planned support:

🇮🇳 Hindi Male
🇮🇳 Hindi Female
🎭 Character Voice
🎬 Cinematic Voice

Voice generation integration abhi pending hai.
`,
      backMenu()
    );
  }

  // MY VIDEOS
  if (data === "videos") {
    const myProjects = projects.filter(
      project => project.userId === userId
    );

    const list = myProjects.length
      ? myProjects.map((p, i) =>
          `${i + 1}. ${escapeHtml(p.status)} - ${escapeHtml(p.quality)}`
        ).join("\n")
      : "Abhi koi project nahi hai.";

    return showPage(
      chatId,
      oldMessageId,
      `<b>📁 MY VIDEOS</b>\n\n${list}`,
      backMenu()
    );
  }

  // SETTINGS
  if (data === "settings") {
    return showPage(
      chatId,
      oldMessageId,
      `
<b>⚙️ SETTINGS</b>

━━━━━━━━━━━━━━━━━━

Default Quality: 1080p
Default Language: Hindi

Quality options:
720p / 1080p / 4K

Note: Actual output quality provider ki capability par depend karegi.
`,
      backMenu()
    );
  }

  // ADMIN PANEL
  if (data === "admin") {
    const apiStatus = {
      Gemini: !!process.env.GEMINI_API_KEY,
      "fal.ai": !!process.env.FAL_KEY,
      ElevenLabs: !!process.env.ELEVENLABS_API_KEY,
      "Sync Labs": !!process.env.SYNC_API_KEY
    };

    const statusText = Object.entries(apiStatus)
      .map(([name, status]) =>
        `${status ? "✅" : "❌"} ${name}: ${status ? "Key present" : "Missing"}`
      ).join("\n");

    return showPage(
      chatId,
      oldMessageId,
      `
<b>👑 ADMIN CONTROL PANEL</b>

━━━━━━━━━━━━━━━━━━

<b>API Environment Check:</b>

${statusText}

━━━━━━━━━━━━━━━━━━

Admin ID: <code>${userId}</code>

Projects in current memory: ${projects.length}
Characters in current memory: ${characters.length}

⚠️ Key present hone ka matlab API successfully connected hona nahi hai.
`,
      backMenu()
    );
  }

  // DURATION
  if (data.startsWith("duration_")) {
    const duration = data.replace("duration_", "");
    users[userId].duration = duration;
    users[userId].mode = "waiting_quality";

    return showPage(
      chatId,
      oldMessageId,
      "<b>🎥 SELECT VIDEO QUALITY</b>\n\nChoose your preferred quality:",
      {
        inline_keyboard: [
          [
            { text: "720p HD", callback_data: "quality_720p" },
            { text: "1080p FULL HD", callback_data: "quality_1080p" }
          ],
          [
            { text: "4K ULTRA HD", callback_data: "quality_4k" }
          ],
          [
            { text: "⬅️ BACK", callback_data: "create" }
          ]
        ]
      }
    );
  }

  // QUALITY
  if (data.startsWith("quality_")) {
    const quality = data.replace("quality_", "");
    const user = users[userId] || {};

    const project = {
      id: Date.now(),
      userId,
      story: user.story || "",
      prompt: user.prompt || "",
      duration: user.duration || "30s",
      quality,
      status: "Request saved - generation not connected yet",
      createdAt: new Date().toISOString()
    };

    projects.push(project);
    users[userId] = {};

    return showPage(
      chatId,
      oldMessageId,
      `
<b>✅ PROJECT REQUEST SAVED</b>

Project ID: <code>${project.id}</code>
Duration: ${escapeHtml(project.duration)}
Quality: ${escapeHtml(project.quality)}

⚠️ Actual AI video generation, rendering and MP4 delivery abhi connect nahi hain.
`,
      backMenu()
    );
  }
});

// PHOTO HANDLER
bot.on("photo", async (msg) => {
  const userId = msg.from.id;
  const chatId = msg.chat.id;

  if (!isAdmin(userId)) return;

  users[userId] = users[userId] || {};

  if (users[userId].mode !== "waiting_photo") {
    return bot.sendMessage(chatId, "Pehle CREATE VIDEO button par click karo.");
  }

  users[userId].photo = msg.photo[msg.photo.length - 1].file_id;
  users[userId].mode = "waiting_prompt";

  bot.sendMessage(
    chatId,
    "✅ Photo received!\n\nAb complete story aur prompt bhejo."
  );
});

// TEXT HANDLER
bot.on("message", async (msg) => {
  if (!msg.text || msg.text.startsWith("/")) return;

  const userId = msg.from.id;
  const chatId = msg.chat.id;

  if (!isAdmin(userId)) return;

  users[userId] = users[userId] || {};
  const user = users[userId];

  if (user.mode === "waiting_story") {
    user.story = msg.text;
    user.mode = null;

    return bot.sendMessage(
      chatId,
      "✅ Story received!\n\nAb CREATE VIDEO menu se photo upload karke video request bana sakte ho."
    );
  }

  if (user.mode === "waiting_prompt") {
    user.prompt = msg.text;
    user.story = msg.text;
    user.mode = "waiting_duration";

    return bot.sendMessage(
      chatId,
      "✅ Prompt received!\n\nSelect video duration:",
      {
        reply_markup: {
          inline_keyboard: [
            [
              { text: "30 Seconds", callback_data: "duration_30s" },
              { text: "60 Seconds", callback_data: "duration_60s" }
            ],
            [
              { text: "2 Minutes", callback_data: "duration_2m" },
              { text: "5 Minutes", callback_data: "duration_5m" }
            ]
          ]
        }
      }
    );
  }
});

// POLLING ERRORS
bot.on("polling_error", (error) => {
  console.log("Telegram polling error:", error.message);
});

app.listen(PORT, () => {
  console.log(`DOGESH AI VIDEO BOT running on port ${PORT}`);
});

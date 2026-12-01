
require("dotenv").config();

const express = require("express");
const TelegramBot = require("node-telegram-bot-api");

const app = express();
app.use(express.json({ limit: "10mb" }));

const TOKEN = process.env.BOT_TOKEN;
const PORT = process.env.PORT || 10000;

const ADMIN_IDS = (process.env.ADMIN_IDS || "")
  .split(",")
  .map(id => id.trim())
  .filter(Boolean);

if (!TOKEN) {
  throw new Error("BOT_TOKEN environment variable missing!");
}

if (ADMIN_IDS.length === 0) {
  throw new Error("ADMIN_IDS environment variable missing!");
}

const bot = new TelegramBot(TOKEN, { polling: true });

const users = new Map();
const projects = [];
const characters = [];

function isAdmin(id) {
  return ADMIN_IDS.includes(String(id));
}

function getUser(id) {
  if (!users.has(id)) {
    users.set(id, {
      mode: null,
      photo: null,
      prompt: null,
      duration: 60,
      quality: "1080p",
      character: null
    });
  }
  return users.get(id);
}

function homeKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: "🎬 CREATE VIDEO", callback_data: "create" }
      ],
      [
        { text: "🐶 CHARACTER STUDIO", callback_data: "characters" },
        { text: "📖 STORY GENERATOR", callback_data: "story" }
      ],
      [
        { text: "🎙️ VOICE STUDIO", callback_data: "voice" },
        { text: "🎥 MY VIDEOS", callback_data: "videos" }
      ],
      [
        { text: "⚙️ SETTINGS", callback_data: "settings" },
        { text: "👑 ADMIN PANEL", callback_data: "admin" }
      ]
    ]
  };
}

function backKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "⬅️ BACK TO HOME", callback_data: "home" }]
    ]
  };
}

function cancelKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "❌ CANCEL", callback_data: "cancel" }]
    ]
  };
}

async function showHome(chatId) {
  await bot.sendMessage(
    chatId,
    "━━━━━━━━━━━━━━━━━━━━\n" +
    "🐶  DOGESH AI VIDEO BOT\n" +
    "━━━━━━━━━━━━━━━━━━━━\n\n" +
    "✨ Welcome to your AI Animal Video Studio!\n\n" +
    "🎬 Create cinematic animal stories\n" +
    "🐾 Create Dogesh, Sheru & new characters\n" +
    "💬 Automatic Hindi dialogues\n" +
    "🎭 Character actions & expressions\n" +
    "👕 Custom dresses and accessories\n" +
    "🎞️ Scene-by-scene animation\n" +
    "🎵 Background music & sound effects\n" +
    "📥 Final MP4 video export\n\n" +
    "━━━━━━━━━━━━━━━━━━━━\n" +
    "👇 Select an option below:",
    {
      reply_markup: homeKeyboard()
    }
  );
}

async function showMessage(chatId, text, keyboard = backKeyboard()) {
  await bot.sendMessage(chatId, text, {
    reply_markup: keyboard
  });
}

// START COMMAND

bot.onText(/^\/start$/, async (msg) => {
  const chatId = msg.chat.id;

  if (!isAdmin(msg.from.id)) {
    return bot.sendMessage(
      chatId,
      "⛔ This bot is currently in Admin-only mode."
    );
  }

  getUser(msg.from.id);
  await showHome(chatId);
});

// HELP COMMAND

bot.onText(/^\/help$/, async (msg) => {
  if (!isAdmin(msg.from.id)) return;

  await showMessage(
    msg.chat.id,
    "📚 DOGESH AI VIDEO BOT HELP\n\n" +
    "/start - Open main menu\n" +
    "/cancel - Cancel current process\n" +
    "/myid - Show your Telegram ID\n\n" +
    "Video generation APIs will be connected in the next stage."
  );
});

// MY ID

bot.onText(/^\/myid$/, async (msg) => {
  await bot.sendMessage(
    msg.chat.id,
    "Your Telegram ID: " + msg.from.id
  );
});

// CANCEL

bot.onText(/^\/cancel$/, async (msg) => {
  if (!isAdmin(msg.from.id)) return;

  const user = getUser(msg.from.id);

  user.mode = null;
  user.photo = null;
  user.prompt = null;

  await showHome(msg.chat.id);
});

// INLINE BUTTON HANDLER

bot.on("callback_query", async (query) => {
  const chatId = query.message.chat.id;
  const userId = query.from.id;
  const data = query.data;

  await bot.answerCallbackQuery(query.id);

  if (!isAdmin(userId)) {
    return bot.sendMessage(chatId, "⛔ Admin access only.");
  }

  const user = getUser(userId);

  try {
    if (data === "home") {
      user.mode = null;
      return showHome(chatId);
    }

    if (data === "cancel") {
      user.mode = null;
      user.photo = null;
      user.prompt = null;
      return showHome(chatId);
    }

    if (data === "create") {
      user.mode = "waiting_photo";
      user.photo = null;
      user.prompt = null;

      return showMessage(
        chatId,
        "🎬 CREATE NEW AI VIDEO\n\n" +
        "STEP 1: Apne main character ki photo upload karo.\n\n" +
        "Example: Dogesh Bhai ya Sheru Bhai ki clear photo.\n\n" +
        "Photo ke baad tum poori story aur saare scenes ek message mein bhej sakte ho.",
        cancelKeyboard()
      );
    }

    if (data === "characters") {
      return showMessage(
        chatId,
        "🐶 CHARACTER STUDIO\n\n" +
        "Yahan se apne animal characters manage kar sakte ho.\n\n" +
        "/addcharacter - Character add karne ka command\n\n" +
        "Character photo aur appearance ko next development stage mein permanent storage se connect karenge."
      );
    }

    if (data === "story") {
      user.mode = "waiting_story";
      user.photo = null;

      return showMessage(
        chatId,
        "📖 AI STORY GENERATOR\n\n" +
        "Apni complete story ya multiple scenes ek hi message mein likho.\n\n" +
        "Example:\n" +
        "Scene 1: Dogesh Bhai black suit mein car se utarta hai.\n" +
        "Scene 2: Camera ki taraf dekhkar dialogue bolta hai.\n" +
        "Scene 3: Sheru Bhai bike se entry karta hai.",
        cancelKeyboard()
      );
    }

    if (data === "voice") {
      return showMessage(
        chatId,
        "🎙️ VOICE STUDIO\n\n" +
        "Planned features:\n" +
        "• Hindi male and female voices\n" +
        "• Character-specific voice\n" +
        "• Dialogue generation\n" +
        "• Voice regeneration\n" +
        "• Lip-sync integration\n\n" +
        "ElevenLabs API integration next stage mein hogi."
      );
    }

    if (data === "videos") {
      if (projects.length === 0) {
        return showMessage(
          chatId,
          "🎥 MY VIDEOS\n\nAbhi koi project saved nahi hai."
        );
      }

      let output = "🎥 YOUR VIDEO PROJECTS\n\n";

      projects.slice(-10).reverse().forEach((p, i) => {
        output +=
          (i + 1) + ". " + p.id + "\n" +
          "Duration: " + p.duration + " seconds\n" +
          "Quality: " + p.quality + "\n" +
          "Status: " + p.status + "\n\n";
      });

      return showMessage(chatId, output);
    }

    if (data === "settings") {
      return showMessage(
        chatId,
        "⚙️ BOT SETTINGS\n\n" +
        "Language: Hindi\n" +
        "Video Format: 9:16\n" +
        "Default Quality: 1080p\n" +
        "Character Consistency: Planned\n" +
        "Automatic Editing: Planned"
      );
    }

    if (data === "admin") {
      return showMessage(
        chatId,
        "👑 ADMIN CONTROL PANEL\n\n" +
        "Admin ID: " + userId + "\n" +
        "Characters: " + characters.length + "\n" +
        "Projects: " + projects.length + "\n\n" +
        "AI API connection status:\n" +
        "Gemini: " + (process.env.GEMINI_API_KEY ? "Key present" : "Missing") + "\n" +
        "fal.ai: " + (process.env.FAL_KEY ? "Key present" : "Missing") + "\n" +
        "ElevenLabs: " + (process.env.ELEVENLABS_API_KEY ? "Key present" : "Missing") + "\n" +
        "Sync Labs: " + (process.env.SYNC_API_KEY ? "Key present" : "Missing") +
        "\n\nAPI keys ki presence check hoti hai; actual AI generation abhi connected nahi hai."
      );
    }

    if (data.startsWith("duration_")) {
      const seconds = Number(data.replace("duration_", ""));

      if (![30, 60, 120, 300].includes(seconds)) return;

      user.duration = seconds;
      user.mode = "waiting_quality";

      return showMessage(
        chatId,
        "🎥 SELECT VIDEO QUALITY\n\nDuration: " + seconds + " seconds",
        {
          inline_keyboard: [
            [{ text: "720p HD", callback_data: "quality_720p" }],
            [{ text: "1080p FULL HD", callback_data: "quality_1080p" }],
            [{ text: "4K ULTRA HD", callback_data: "quality_4k" }],
            [{ text: "❌ CANCEL", callback_data: "cancel" }]
          ]
        }
      );
    }

    if (data.startsWith("quality_")) {
      const quality = data.replace("quality_", "");

      if (!["720p", "1080p", "4k"].includes(quality)) return;

      user.quality = quality;

      const project = {
        id: "DOG-" + Date.now(),
        adminId: String(userId),
        photo: user.photo,
        prompt: user.prompt,
        duration: user.duration,
        quality: quality,
        status: "saved_waiting_for_ai_integration",
        createdAt: new Date().toISOString()
      };

      projects.push(project);

      user.mode = null;

      return showMessage(
        chatId,
        "✅ VIDEO PROJECT SAVED\n\n" +
        "Project ID: " + project.id +
        "\nDuration: " + project.duration + " seconds" +
        "\nQuality: " + project.quality +
        "\nScenes: " + (project.prompt.match(/Scene\s*\d+/gi) || []).length +
        "\n\n⚠️ Actual video rendering abhi connect nahi hai. AI engine integration ke baad video generate hoga."
      );
    }

  } catch (error) {
    console.error("Button error:", error.message);
    await bot.sendMessage(chatId, "Something went wrong. Try again.");
  }
});

// TEXT MESSAGE HANDLER

bot.on("message", async (msg) => {
  if (!msg.text || msg.text.startsWith("/")) return;

  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const text = msg.text.trim();

  if (!isAdmin(userId)) return;

  const user = getUser(userId);

  try {
    if (user.mode === "waiting_story") {
      user.prompt = text;
      user.mode = "waiting_duration";

      return showMessage(
        chatId,
        "✅ STORY RECEIVED!\n\n" +
        "Tumhari complete story save karne ke liye duration select karo.",
        {
          inline_keyboard: [
            [{ text: "30 Seconds", callback_data: "duration_30" }],
            [{ text: "60 Seconds", callback_data: "duration_60" }],
            [{ text: "2 Minutes", callback_data: "duration_120" }],
            [{ text: "5 Minutes", callback_data: "duration_300" }],
            [{ text: "❌ CANCEL", callback_data: "cancel" }]
          ]
        }
      );
    }

    if (user.mode === "waiting_prompt") {
      user.prompt = text;
      user.mode = "waiting_duration";

      return showMessage(
        chatId,
        "✅ PROMPT RECEIVED!\n\nAb video duration select karo.",
        {
          inline_keyboard: [
            [{ text: "30 Seconds", callback_data: "duration_30" }],
            [{ text: "60 Seconds", callback_data: "duration_60" }],
            [{ text: "2 Minutes", callback_data: "duration_120" }],
            [{ text: "5 Minutes", callback_data: "duration_300" }],
            [{ text: "❌ CANCEL", callback_data: "cancel" }]
          ]
        }
      );
    }

  } catch (error) {
    console.error("Text error:", error.message);
    bot.sendMessage(chatId, "Error occurred. Please try again.");
  }
});

// PHOTO HANDLER

bot.on("photo", async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!isAdmin(userId)) return;

  const user = getUser(userId);

  if (user.mode !== "waiting_photo") {
    return bot.sendMessage(
      chatId,
      "Pehle Create Video button dabao, phir photo upload karo."
    );
  }

  const photos = msg.photo;
  user.photo = photos[photos.length - 1].file_id;
  user.mode = "waiting_prompt";

  await showMessage(
    chatId,
    "✅ CHARACTER PHOTO RECEIVED!\n\n" +
    "STEP 2: Ab poori story ya saare scenes ek hi message mein bhejo.\n\n" +
    "Dress, dialogue, action, location, camera angle aur expressions detail mein likho.\n\n" +
    "Example:\n" +
    "Scene 1: Dogesh Bhai black suit pehenkar car se utarta hai.\n" +
    "Scene 2: Dogesh Bhai camera ki taraf dekhkar bolta hai: Bhai apna time aa gaya.\n" +
    "Scene 3: Sheru Bhai bike par entry karta hai.",
    cancelKeyboard()
  );
});

// ERROR HANDLING

bot.on("polling_error", (error) => {
  console.error("Telegram polling error:", error.message);
});

app.get("/", (req, res) => {
  res.send("🐶 DOGESH AI VIDEO BOT is running!");
});

app.get("/health", (req, res) => {
  res.json({
    status: "online",
    bot: "DOGESH AI VIDEO BOT",
    adminConfigured: ADMIN_IDS.length > 0,
    aiKeys: {
      gemini: !!process.env.GEMINI_API_KEY,
      fal: !!process.env.FAL_KEY,
      elevenlabs: !!process.env.ELEVENLABS_API_KEY,
      sync: !!process.env.SYNC_API_KEY
    }
  });
});

app.listen(PORT, () => {
  console.log("DOGESH AI VIDEO BOT running on port " + PORT);
});

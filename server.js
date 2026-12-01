
require("dotenv").config();

const TelegramBot = require("node-telegram-bot-api");
const express = require("express");
const fs = require("fs");
const path = require("path");

const TOKEN = process.env.BOT_TOKEN;
const ADMIN_IDS = (process.env.ADMIN_IDS || "")
  .split(",")
  .map(x => x.trim())
  .filter(Boolean);

if (!TOKEN) {
  throw new Error("BOT_TOKEN missing in environment variables");
}

const app = express();
app.use(express.json());

const bot = new TelegramBot(TOKEN, { polling: true });
const PORT = process.env.PORT || 10000;

const DATA_FILE = path.join(__dirname, "data.json");
const states = new Map();

function loadData() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  } catch {
    return {
      characters: [],
      projects: [],
      settings: {
        defaultQuality: "1080p",
        defaultLanguage: "Hindi"
      }
    };
  }
}

let db = loadData();

function saveData() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
}

function isAdmin(id) {
  return ADMIN_IDS.includes(String(id));
}

function setState(id, state) {
  states.set(String(id), state);
}

function getState(id) {
  return states.get(String(id));
}

function clearState(id) {
  states.delete(String(id));
}

function mainKeyboard() {
  return {
    keyboard: [
      [{ text: "🎬 Create Video" }],
      [{ text: "🐾 Character Studio" }],
      [{ text: "📁 My Projects" }],
      [{ text: "⚙️ Admin Settings" }]
    ],
    resize_keyboard: true
  };
}

function adminOnly(chatId, userId) {
  if (!isAdmin(userId)) {
    bot.sendMessage(
      chatId,
      "⛔ Ye bot sirf Admin control kar sakta hai."
    );
    return false;
  }
  return true;
}

function makeId() {
  return "DOG-" + Date.now().toString(36).toUpperCase();
}

bot.onText(/\/start/, (msg) => {
  const id = msg.from.id;

  if (!isAdmin(id)) {
    return bot.sendMessage(
      msg.chat.id,
      "Welcome to DOGESH AI VIDEO BOT.\n\nCurrently this bot is in Admin-only mode."
    );
  }

  bot.sendMessage(
    msg.chat.id,
    "🐾 WELCOME TO DOGESH AI VIDEO BOT\n\n" +
    "Admin Control Panel ready hai.\n\n" +
    "Yahan se characters add karo aur AI video projects banao.",
    { reply_markup: mainKeyboard() }
  );
});

bot.onText(/\/myid/, (msg) => {
  bot.sendMessage(
    msg.chat.id,
    "Your Telegram ID: " + msg.from.id +
    "\nIs ID ko Render ke ADMIN_IDS variable mein add karna."
  );
});

bot.onText(/\/cancel/, (msg) => {
  clearState(msg.from.id);
  bot.sendMessage(msg.chat.id, "❌ Current process cancel kar diya.");
});

bot.on("message", async (msg) => {
  if (!msg.text) return;
  if (msg.text.startsWith("/")) return;

  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const text = msg.text.trim();

  if (!adminOnly(chatId, userId)) return;

  const state = getState(userId);
  if (!state) {
    if (text === "🎬 Create Video") {
      if (db.characters.length === 0) {
        return bot.sendMessage(
          chatId,
          "Pehle Character Studio se kam se kam ek character add karo."
        );
      }

      const keyboard = db.characters
        .filter(c => c.active)
        .map(c => [{ text: c.name }]);

      keyboard.push([{ text: "❌ Cancel" }]);

      setState(userId, { step: "choose_character" });

      return bot.sendMessage(
        chatId,
        "🎭 Video ke liye character select karo:",
        {
          reply_markup: {
            keyboard,
            resize_keyboard: true,
            one_time_keyboard: true
          }
        }
      );
    }

    if (text === "🐾 Character Studio") {
      return bot.sendMessage(
        chatId,
        "🐾 CHARACTER STUDIO\n\n" +
        "/addcharacter - Naya character add karo\n" +
        "/characters - Characters dekho\n" +
        "/deletecharacter - Character delete karo\n" +
        "/cancel - Process cancel karo"
      );
    }

    if (text === "📁 My Projects") {
      if (db.projects.length === 0) {
        return bot.sendMessage(chatId, "Abhi koi project nahi bana.");
      }

      const recent = db.projects.slice(-10).reverse();
      let output = "📁 YOUR PROJECTS\n\n";

      for (const p of recent) {
        output +=
          "ID: " + p.id + "\n" +
          "Character: " + p.character + "\n" +
          "Status: " + p.status + "\n" +
          "Quality: " + p.quality + "\n\n";
      }

      return bot.sendMessage(chatId, output);
    }

    if (text === "⚙️ Admin Settings") {
      return bot.sendMessage(
        chatId,
        "⚙️ ADMIN SETTINGS\n\n" +
        "Default quality: " + db.settings.defaultQuality +
        "\nDefault language: " + db.settings.defaultLanguage +
        "\n\n/changequality - Default quality change\n" +
        "/characters - Character list"
      );
    }

    return;
  }

  if (state.step === "character_name") {
    state.name = text;
    state.step = "character_photo";
    return bot.sendMessage(
      chatId,
      "Ab " + text + " ki reference photo upload karo."
    );
  }

  if (state.step === "character_description") {
    const character = {
      id: makeId(),
      name: state.name,
      photo: state.photo,
      description: text,
      active: true,
      createdAt: new Date().toISOString()
    };

    db.characters.push(character);
    saveData();
    clearState(userId);

    return bot.sendMessage(
      chatId,
      "✅ Character successfully add ho gaya!\n\n" +
      "Name: " + character.name +
      "\nCharacter ID: " + character.id,
      { reply_markup: mainKeyboard() }
    );
  }

  if (state.step === "choose_character") {
    const character = db.characters.find(
      c => c.name.toLowerCase() === text.toLowerCase() && c.active
    );

    if (!character) {
      return bot.sendMessage(chatId, "Character nahi mila. Dobara select karo.");
    }

    state.character = character.name;
    state.characterId = character.id;
    state.step = "video_photo";

    return bot.sendMessage(
      chatId,
      "Selected: " + character.name +
      "\n\nAb is video ke liye character ki photo upload karo.\n" +
      "Clear front-facing photo use karna behtar rahega."
    );
  }

  if (state.step === "video_prompt") {
    state.prompt = text;
    state.step = "video_quality";

    return bot.sendMessage(
      chatId,
      "🎥 Video quality select karo:",
      {
        reply_markup: {
          keyboard: [
            [{ text: "720p HD" }],
            [{ text: "1080p Full HD" }],
            [{ text: "4K Ultra HD" }],
            [{ text: "❌ Cancel" }]
          ],
          resize_keyboard: true,
          one_time_keyboard: true
        }
      }
    );
  }

  if (state.step === "video_quality") {
    const qualities = {
      "720p HD": "720p",
      "1080p Full HD": "1080p",
      "4K Ultra HD": "4K"
    };

    if (text === "❌ Cancel") {
      clearState(userId);
      return bot.sendMessage(chatId, "Process cancel ho gaya.");
    }

    if (!qualities[text]) {
      return bot.sendMessage(chatId, "Quality select karne ke liye button dabao.");
    }

    const project = {
      id: makeId(),
      adminId: String(userId),
      character: state.character,
      characterId: state.characterId,
      photo: state.videoPhoto,
      prompt: state.prompt,
      quality: qualities[text],
      status: "waiting_for_ai_setup",
      createdAt: new Date().toISOString(),
      scenes: state.prompt
        .split(/\n(?=Scene\s*\d+\s*:)/i)
        .map(s => s.trim())
        .filter(Boolean)
    };

    db.projects.push(project);
    saveData();
    clearState(userId);

    return bot.sendMessage(
      chatId,
      "✅ PROJECT CREATED\n\n" +
      "Project ID: " + project.id +
      "\nCharacter: " + project.character +
      "\nScenes detected: " + project.scenes.length +
      "\nQuality: " + project.quality +
      "\nStatus: AI integration pending\n\n" +
      "Project save ho gaya hai. Next stage mein AI generation, Hindi voice, lip-sync aur automatic editing connect karenge.",
      { reply_markup: mainKeyboard() }
    );
  }
});

bot.on("photo", async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!adminOnly(chatId, userId)) return;

  const state = getState(userId);
  if (!state) {
    return bot.sendMessage(chatId, "Pehle bot menu se koi action select karo.");
  }

  const photos = msg.photo;
  const photo = photos[photos.length - 1];

  if (state.step === "character_photo") {
    state.photo = photo.file_id;
    state.step = "character_description";

    return bot.sendMessage(
      chatId,
      "Ab character ki personality aur appearance likho.\n\n" +
      "Example: Brown dog, confident personality, deep male Hindi voice, black sunglasses."
    );
  }

  if (state.step === "video_photo") {
    state.videoPhoto = photo.file_id;
    state.step = "video_prompt";

    return bot.sendMessage(
      chatId,
      "📝 Ab poori story ya saare scenes ek hi message mein bhejo.\n\n" +
      "Example:\n" +
      "Scene 1: Dogesh Bhai black suit mein car se utarta hai.\n" +
      "Scene 2: Camera ki taraf dekhkar bolta hai: Bhai apna time aa gaya.\n" +
      "Scene 3: Dogesh Bhai market ki taraf chalta hai.\n\n" +
      "Dress, dialogue, action, location, camera angle aur scene order jitna detail mein likhoge, utna achha."
    );
  }
});

bot.onText(/\/addcharacter/, (msg) => {
  if (!adminOnly(msg.chat.id, msg.from.id)) return;

  setState(msg.from.id, { step: "character_name" });

  bot.sendMessage(
    msg.chat.id,
    "Naye character ka naam likho.\nExample: Dogesh Bhai"
  );
});

bot.onText(/\/characters/, (msg) => {
  if (!adminOnly(msg.chat.id, msg.from.id)) return;

  if (!db.characters.length) {
    return bot.sendMessage(msg.chat.id, "Abhi koi character add nahi hai.");
  }

  let output = "🐾 CHARACTER LIST\n\n";

  db.characters.forEach(c => {
    output +=
      "Name: " + c.name +
      "\nID: " + c.id +
      "\nStatus: " + (c.active ? "Active" : "Inactive") +
      "\n\n";
  });

  bot.sendMessage(msg.chat.id, output);
});

bot.onText(/\/deletecharacter/, (msg) => {
  if (!adminOnly(msg.chat.id, msg.from.id)) return;

  setState(msg.from.id, { step: "delete_character" });

  bot.sendMessage(
    msg.chat.id,
    "Delete karne wale character ka exact naam bhejo."
  );
});

bot.on("message", (msg) => {
  if (!msg.text) return;
  if (!isAdmin(msg.from.id)) return;

  const state = getState(msg.from.id);
  if (!state || state.step !== "delete_character") return;

  const name = msg.text.trim();
  const index = db.characters.findIndex(
    c => c.name.toLowerCase() === name.toLowerCase()
  );

  if (index === -1) {
    return bot.sendMessage(msg.chat.id, "Character nahi mila.");
  }

  const removed = db.characters.splice(index, 1)[0];
  saveData();
  clearState(msg.from.id);

  bot.sendMessage(
    msg.chat.id,
    "🗑️ Character deleted: " + removed.name,
    { reply_markup: mainKeyboard() }
  );
});

app.get("/", (req, res) => {
  res.send("DOGESH AI VIDEO BOT is running.");
});

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

bot.on("polling_error", (error) => {
  console.log("Telegram polling error:", error.message);
});

app.listen(PORT, () => {
  console.log("DOGESH AI VIDEO BOT running on port " + PORT);
});

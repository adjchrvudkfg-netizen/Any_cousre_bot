
require("dotenv").config();

module.exports = {
  TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN || "",

  ADMIN_ID: Number(process.env.ADMIN_ID || 8805135936),

  GEMINI_API_KEY: process.env.GEMINI_API_KEY || "",

  GEMINI_MODEL:
    process.env.GEMINI_MODEL || "gemini-2.5-flash",

  WEBHOOK_SECRET: process.env.WEBHOOK_SECRET || "",

  PORT: Number(process.env.PORT || 3000)
};

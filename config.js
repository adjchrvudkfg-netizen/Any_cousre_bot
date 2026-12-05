module.exports = {
  PORT: Number(process.env.PORT) || 3000,
  TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN || "",
  ADMIN_ID: Number(process.env.ADMIN_ID) || 0,
  WEBHOOK_SECRET: process.env.WEBHOOK_SECRET || ""
};

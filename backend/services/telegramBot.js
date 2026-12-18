const BOT_NAME = "One Ultra Bet";
const TelegramBinding = require("../models/TelegramBinding");
const User = require("../models/User");
const { sendOtp } = require("./phoneOtp");

function telegramApi(botToken, method) {
  return `https://api.telegram.org/bot${botToken}/${method}`;
}

async function callTelegram(botToken, method, body) {
  const response = await fetch(telegramApi(botToken, method), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const result = await response.json();
  if (!response.ok || !result.ok) {
    throw new Error(result.description || `Telegram ${method} request failed`);
  }
  return result.result;
}

function getMenuKeyboard() {
  const keyboard = [];
  const websiteUrl = String(process.env.TELEGRAM_WEBSITE_URL || "http://localhost:5173").trim();
  const supportUrl = String(process.env.TELEGRAM_SUPPORT_URL || "").trim();

  keyboard.push([{
    text: "Open One Ultra Bet",
    url: websiteUrl,
  }]);

  if (supportUrl) {
    keyboard.push([{
      text: "Customer Support",
      url: supportUrl,
    }]);
  } else {
    keyboard.push([{
      text: "Customer Support",
      callback_data: "support",
    }]);
  }

  keyboard.push([
    { text: "How OTP Works", callback_data: "otp_help" },
  ]);

  return {
    inline_keyboard: keyboard,
  };
}

async function sendMenu(botToken, chatId) {
  await callTelegram(botToken, "sendMessage", {
    chat_id: chatId,
    text: [
      `Welcome to ${BOT_NAME}`,
      "",
      "Your secure account and OTP verification hub.",
      "Choose an option below:",
    ].join("\n"),
    reply_markup: getMenuKeyboard(),
  });
}

async function configureBot(botToken) {
  await callTelegram(botToken, "deleteWebhook", { drop_pending_updates: true });
  await callTelegram(botToken, "setMyCommands", {
    commands: [
      { command: "start", description: "Open the main menu" },
      { command: "help", description: "How OTP verification works" },
      { command: "support", description: "Contact customer support" },
    ],
  });
}

async function handleUpdate(botToken, update) {
  if (update.callback_query) {
    const callback = update.callback_query;
    const chatId = callback.message?.chat?.id;
    await callTelegram(botToken, "answerCallbackQuery", {
      callback_query_id: callback.id,
    });

    if (chatId && callback.data === "otp_help") {
      await callTelegram(botToken, "sendMessage", {
        chat_id: chatId,
        text: [
          "OTP Verification",
          "",
          "1. Connect your Telegram account during signup.",
          "2. A 6-digit code is sent securely to Telegram.",
          "3. Enter the code within 10 minutes.",
          "4. The code is removed after successful verification.",
        ].join("\n"),
        reply_markup: getMenuKeyboard(),
      });
    } else if (chatId && callback.data === "support") {
      await callTelegram(botToken, "sendMessage", {
        chat_id: chatId,
        text: "Customer support is currently unavailable here. Configure TELEGRAM_SUPPORT_URL in the backend environment.",
        reply_markup: getMenuKeyboard(),
      });
    }
    return;
  }

  const message = update.message;
  if (!message?.chat?.id) return;

  const chatId = message.chat.id;
  const text = String(message.text || "").trim();

  if (text === "/start" || text.startsWith("/start ")) {
    const startPayload = text.startsWith("/start ") ? text.slice(7).trim() : "";
    if (startPayload.startsWith("signup_")) {
      const token = startPayload.slice("signup_".length);
      const binding = await TelegramBinding.findOneAndUpdate(
        { token, expiresAt: { $gt: new Date() } },
        { $set: { chatId: String(chatId) } },
        { new: true },
      );
      if (binding) {
        const userUpdate = await User.updateOne(
          { phone: binding.phone, role: "player", phoneVerified: false },
          { $set: { telegramChatId: String(chatId) } },
        );

        try {
          if (userUpdate.matchedCount !== 1) {
            throw new Error("Signup request is no longer available. Please start signup again.");
          }
          await sendOtp(binding.phone, binding.purpose, String(chatId));
          binding.otpSent = true;
          binding.errorMessage = "";
          await binding.save();
          const websiteUrl = String(process.env.TELEGRAM_WEBSITE_URL || "").trim();
          await callTelegram(botToken, "sendMessage", {
            chat_id: chatId,
            text: "Your One Ultra Bet verification code has been sent here. Return to the website and enter it to finish signup.",
            reply_markup: websiteUrl
              ? { inline_keyboard: [[{ text: "Return to One Ultra Bet", url: websiteUrl }]] }
              : undefined,
          });
        } catch (error) {
          binding.otpSent = false;
          binding.errorMessage = "Unable to send the Telegram code. Please request it again from the website.";
          await binding.save();
          console.error("SIGNUP_TELEGRAM_ERROR:", error.message);
          await callTelegram(botToken, "sendMessage", {
            chat_id: chatId,
            text: binding.errorMessage,
          });
        }
      }
    }
    await sendMenu(botToken, chatId);
  } else if (text === "/help" || text.startsWith("/help ")) {
    await callTelegram(botToken, "sendMessage", {
      chat_id: chatId,
      text: "Send /start to open the main menu. OTP codes expire after 10 minutes and can be requested again after 60 seconds.",
      reply_markup: getMenuKeyboard(),
    });
  } else if (text === "/support" || text.startsWith("/support ")) {
    const supportUrl = String(process.env.TELEGRAM_SUPPORT_URL || "").trim();
    await callTelegram(botToken, "sendMessage", {
      chat_id: chatId,
      text: supportUrl
        ? "Open our Telegram customer support:"
        : "Customer support is not configured yet.",
      reply_markup: supportUrl
        ? { inline_keyboard: [[{ text: "Customer Support", url: supportUrl }]] }
        : getMenuKeyboard(),
    });
  }
}

async function startTelegramBot() {
  const botToken = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!botToken || String(process.env.TELEGRAM_BOT_ENABLED || "true").toLowerCase() === "false") {
    return;
  }

  await configureBot(botToken);
  let offset = 0;

  console.log("Telegram bot menu is running.");

  const poll = async () => {
    try {
      const updates = await callTelegram(botToken, "getUpdates", {
        offset,
        timeout: 25,
        allowed_updates: ["message", "callback_query"],
      });

      for (const update of updates) {
        offset = Math.max(offset, Number(update.update_id) + 1);
        await handleUpdate(botToken, update);
      }
    } catch (error) {
      console.error("TELEGRAM_BOT_POLL_ERROR:", error.message);
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }

    poll();
  };

  poll();
}

module.exports = { startTelegramBot };

const BOT_NAME = "One Ultra Bet";
const TelegramBinding = require("../models/TelegramBinding");
const User = require("../models/User");
const { sendOtp, toE164 } = require("./phoneOtp");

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
          "1. Request an OTP from the signup page.",
          "2. Start this bot and share your own Telegram phone contact.",
          "3. We send a 6-digit code when the contact matches your signup number.",
          "4. Enter the code within 10 minutes.",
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

  if (message.contact) {
    const contact = message.contact;
    const binding = await TelegramBinding.findOne({
      pendingChatId: String(chatId),
      chatId: "",
      expiresAt: { $gt: new Date() },
    });

    if (!binding) {
      await callTelegram(botToken, "sendMessage", {
        chat_id: chatId,
        text: "There is no active signup request. Return to One Ultra Bet and request a new code.",
        reply_markup: { remove_keyboard: true },
      });
      return;
    }

    if (!contact.user_id || String(contact.user_id) !== String(message.from.id)) {
      await callTelegram(botToken, "sendMessage", {
        chat_id: chatId,
        text: "Please use the button to share your own Telegram phone number.",
      });
      return;
    }

    let matchesSignupPhone = false;
    try {
      matchesSignupPhone = toE164(contact.phone_number) === toE164(binding.phone);
    } catch {
      matchesSignupPhone = false;
    }

    if (!matchesSignupPhone) {
      await callTelegram(botToken, "sendMessage", {
        chat_id: chatId,
        text: "This Telegram phone number does not match your signup number. Use the Telegram account for the number you entered, then share its contact.",
      });
      return;
    }

    const userUpdate = await User.updateOne(
      { phone: binding.phone, role: "player", phoneVerified: false },
      { $set: { telegramChatId: String(chatId) } },
    );
    if (userUpdate.matchedCount !== 1) {
      binding.pendingChatId = "";
      binding.errorMessage = "Signup request is no longer available. Please start signup again.";
      await binding.save();
      await callTelegram(botToken, "sendMessage", {
        chat_id: chatId,
        text: binding.errorMessage,
        reply_markup: { remove_keyboard: true },
      });
      return;
    }

    binding.chatId = String(chatId);
    binding.pendingChatId = "";
    await binding.save();

    try {
      await sendOtp(binding.phone, binding.purpose, String(chatId));
      binding.otpSent = true;
      binding.errorMessage = "";
      await binding.save();
      const websiteUrl = String(process.env.TELEGRAM_WEBSITE_URL || "").trim();
      await callTelegram(botToken, "sendMessage", {
        chat_id: chatId,
        text: "Your One Ultra Bet verification code has been sent here. Return to the website and enter it to finish signup.",
        reply_markup: websiteUrl
          ? {
              inline_keyboard: [[{
                text: "Return to One Ultra Bet",
                url: websiteUrl,
              }]],
            }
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

    return;
  }

  if (text === "/start" || text.startsWith("/start ")) {
    const startPayload = text.startsWith("/start ") ? text.slice(7).trim() : "";
    if (startPayload.startsWith("signup_")) {
      const token = startPayload.slice("signup_".length);
      const binding = await TelegramBinding.findOneAndUpdate(
        { token, expiresAt: { $gt: new Date() } },
        { $set: { pendingChatId: String(chatId), errorMessage: "" } },
        { new: true },
      );
      if (binding) {
        await callTelegram(botToken, "sendMessage", {
          chat_id: chatId,
          text: [
            `Welcome to ${BOT_NAME}.`,
            "",
            "To protect your account, share your own Telegram phone number. We’ll send the signup OTP only if it matches the number you entered on the website.",
          ].join("\n"),
          reply_markup: {
            keyboard: [[{
              text: "Share my Telegram phone",
              request_contact: true,
            }]],
            resize_keyboard: true,
            one_time_keyboard: true,
          },
        });
      } else {
        await callTelegram(botToken, "sendMessage", {
          chat_id: chatId,
          text: "This signup link has expired. Return to One Ultra Bet and request a new code.",
        });
      }
      return;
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

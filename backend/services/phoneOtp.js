const crypto = require("crypto");
const PhoneOtp = require("../models/PhoneOtp");

const OTP_LIFETIME_MS = 10 * 60 * 1000;
const RESEND_DELAY_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;

function toE164(phone) {
  const raw = String(phone || "").trim();
  const digits = raw.replace(/\D/g, "");
  let normalized;

  if (raw.startsWith("+")) {
    normalized = `+${digits}`;
  } else if (digits.startsWith("251") && digits.length === 12) {
    normalized = `+${digits}`;
  } else if (/^0[79]\d{8}$/.test(digits)) {
    normalized = `+251${digits.slice(1)}`;
  } else if (/^[79]\d{8}$/.test(digits)) {
    normalized = `+251${digits}`;
  } else {
    throw new Error("Use an Ethiopian mobile number or an international number beginning with +");
  }

  if (!/^\+[1-9]\d{7,14}$/.test(normalized)) {
    throw new Error("Enter a valid phone number in international format");
  }
  return normalized;
}

function getTelegramConfig() {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    const error = new Error("Telegram is not configured. Add TELEGRAM_BOT_TOKEN to the backend environment.");
    error.code = "TELEGRAM_NOT_CONFIGURED";
    throw error;
  }
  return { botToken };
}

function hashCode(phone, purpose, code, authToken) {
  return crypto
    .createHmac("sha256", authToken)
    .update(`${phone}:${purpose}:${code}`)
    .digest("hex");
}

async function sendOtp(phone, purpose, telegramChatId) {
  const config = getTelegramConfig();
  const destination = toE164(phone);
  const chatId = String(telegramChatId || process.env.TELEGRAM_CHAT_ID || "").trim();
  if (!chatId || !/^[-]?\d+$/.test(chatId)) {
    const error = new Error("Telegram chat ID is missing or invalid.");
    error.code = "TELEGRAM_CHAT_ID_NOT_CONFIGURED";
    throw error;
  }
  const now = new Date();
  const existing = await PhoneOtp.findOne({ phone, purpose });

  if (existing && existing.expiresAt > now && now - existing.lastSentAt < RESEND_DELAY_MS) {
    const error = new Error("Please wait before requesting another verification code");
    error.status = 429;
    throw error;
  }

  const code = String(crypto.randomInt(100000, 1000000));
  const otp = await PhoneOtp.findOneAndUpdate(
    { phone, purpose },
    {
      $set: {
        codeHash: hashCode(phone, purpose, code, config.botToken),
        attempts: 0,
        expiresAt: new Date(now.getTime() + OTP_LIFETIME_MS),
        lastSentAt: now,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );

  try {
    const response = await fetch(
      `https://api.telegram.org/bot${config.botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: `Your One Ultra Bet verification code is ${code}. It expires in 10 minutes.\nPhone: ${destination}`,
        }),
      },
    );
    const result = await response.json();
    if (!response.ok || !result.ok) {
      const error = new Error(result.description || "Unable to send the Telegram verification code.");
      error.statusCode = response.status;
      throw error;
    }
  } catch (error) {
    await PhoneOtp.deleteOne({ _id: otp._id });
    throw error;
  }
}

async function verifyOtp(phone, purpose, submittedCode) {
  const authToken = process.env.TELEGRAM_BOT_TOKEN || "";
  const otp = await PhoneOtp.findOne({
    phone,
    purpose,
    expiresAt: { $gt: new Date() },
    attempts: { $lt: MAX_ATTEMPTS },
  });
  if (!otp) return false;

  const expected = Buffer.from(otp.codeHash, "hex");
  const actual = Buffer.from(hashCode(phone, purpose, String(submittedCode), authToken), "hex");
  const isMatch = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);

  if (!isMatch) {
    await PhoneOtp.updateOne(
      { _id: otp._id, attempts: { $lt: MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
    );
    return false;
  }

  const consumed = await PhoneOtp.deleteOne({
    _id: otp._id,
    codeHash: otp.codeHash,
    expiresAt: { $gt: new Date() },
  });
  return consumed.deletedCount === 1;
}

module.exports = { sendOtp, toE164, verifyOtp };

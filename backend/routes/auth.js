const express = require("express");
const router = express.Router();

const jwt = require("jsonwebtoken");
const User = require("../models/User");
const TelegramBinding = require("../models/TelegramBinding");
const crypto = require("crypto");
const { sendOtp, verifyOtp } = require("../services/phoneOtp");

const JWT_SECRET = require("../config/jwt");
const { requireAuth } = require("../middleware/auth");
const WELCOME_BONUS_AMOUNT = 50;

function createToken(user) {
  return jwt.sign(
    { id: user._id, role: user.role },
    JWT_SECRET,
    { expiresIn: "7d" },
  );
}

function publicUser(user) {
  return {
    id: user._id,
    firstName: user.firstName || "",
    lastName: user.lastName || "",
    phone: user.phone || "",
    username: user.username || "",
    email: user.email || "",
    role: user.role,
    phoneVerified: Boolean(user.phoneVerified),
    referralCode: user.referralCode || "",
    balance: user.balance || 0,
    bonusBalance: user.bonusBalance || 0,
    welcomeBonusAccepted: Boolean(user.welcomeBonusAcceptedAt),
    status: user.status,
  };
}

function normalizePhone(phone) {
  return String(phone || "").replace(/[^\d+]/g, "").trim();
}

function generateReferralCode() {
  return `UB${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

router.post("/telegram/binding", async (req, res) => {
  try {
    const phone = normalizePhone(req.body.phone);
    if (!phone || phone.length < 8 || phone.length > 16) {
      return res.status(400).json({ success: false, message: "Enter a valid phone number" });
    }

    const user = await User.findOne({ phone, role: "player" });
    if (!user) {
      return res.status(404).json({ success: false, message: "Complete signup before requesting a Telegram code" });
    }
    if (user.phoneVerified) {
      return res.status(400).json({ success: false, message: "This phone number is already verified" });
    }

    const botUsername = String(process.env.TELEGRAM_BOT_USERNAME || "").trim().replace(/^@/, "");
    if (!user.telegramChatId && !botUsername) {
      return res.status(503).json({ success: false, message: "Telegram bot username is not configured" });
    }

    const token = crypto.randomBytes(24).toString("hex");
    const binding = await TelegramBinding.create({
      token,
      chatId: user.telegramChatId || "",
      phone,
      purpose: "signup",
      otpSent: false,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });

    if (user.telegramChatId) {
      try {
        await sendOtp(phone, "signup", user.telegramChatId);
        binding.otpSent = true;
        await binding.save();
      } catch (error) {
        binding.errorMessage = "Unable to send the Telegram code. Please try again.";
        await binding.save();
        console.error("SIGNUP_TELEGRAM_ERROR:", error.message);
      }
    }

    return res.status(201).json({
      success: true,
      token,
      botUrl: user.telegramChatId ? "" : `https://t.me/${botUsername}?start=signup_${token}`,
      connected: Boolean(binding.chatId),
      otpSent: binding.otpSent,
      message: binding.errorMessage,
    });
  } catch (error) {
    console.error("TELEGRAM_BINDING_ERROR:", error);
    return res.status(500).json({ success: false, message: "Unable to prepare Telegram verification" });
  }
});

router.get("/telegram/binding/:token", async (req, res) => {
  try {
    const binding = await TelegramBinding.findOne({
      token: req.params.token,
      expiresAt: { $gt: new Date() },
    });
    if (!binding) {
      return res.status(404).json({
        success: false,
        message: "Telegram request expired. Please request a new code.",
      });
    }
    return res.status(200).json({
      success: true,
      connected: Boolean(binding.chatId),
      otpSent: Boolean(binding.otpSent),
      message: binding.errorMessage || "",
    });
  } catch (error) {
    console.error("TELEGRAM_BINDING_STATUS_ERROR:", error);
    return res.status(500).json({ success: false, message: "Unable to check Telegram verification" });
  }
});

router.post("/signup", async (req, res) => {
  try {
    const firstName = String(req.body.firstName || "").trim();
    const lastName = String(req.body.lastName || "").trim();
    const phone = normalizePhone(req.body.phone);
    const password = String(req.body.password || "");
    const confirmPassword = String(req.body.confirmPassword || "");
    const referralCode = String(req.body.referralCode || "").trim().toUpperCase();

    if (!firstName || !lastName || !phone || !password || !confirmPassword) {
      return res.status(400).json({ success: false, message: "All required fields must be completed" });
    }
    if (phone.length < 8 || phone.length > 16) {
      return res.status(400).json({ success: false, message: "Enter a valid phone number" });
    }
    if (password.length < 6) {
      return res.status(400).json({ success: false, message: "Password must be at least 6 characters" });
    }
    if (password !== confirmPassword) {
      return res.status(400).json({ success: false, message: "Passwords do not match" });
    }

    const existing = await User.findOne({ phone });
    if (existing) {
      return res.status(409).json({ success: false, message: "This phone number is already registered" });
    }

    let referrer = null;
    if (referralCode) {
      referrer = await User.findOne({ referralCode });
      if (!referrer) {
        return res.status(400).json({ success: false, message: "Referral code is invalid" });
      }
    }

    let ownReferralCode;
    do {
      ownReferralCode = generateReferralCode();
    } while (await User.exists({ referralCode: ownReferralCode }));

    const user = await User.create({
      // Older deployments have a unique username index that is not sparse.
      username: phone,
      firstName,
      lastName,
      phone,
      telegramChatId: "",
      password,
      role: "player",
      phoneVerified: false,
      referralCode: ownReferralCode,
      referredBy: referrer ? referrer._id : null,
      lastLoginAt: new Date(),
    });

    return res.status(201).json({
      success: true,
      message: "Your details are saved. Request a Telegram code to verify your account.",
      otpSent: false,
      token: createToken(user),
      user: publicUser(user),
    });
  } catch (error) {
    if (error.code === 11000) {
      const field = Object.keys(error.keyPattern || {})[0];
      const message = field === "phone" || field === "username"
        ? "This phone number is already registered"
        : "Unable to create the account because a unique value is already in use";
      return res.status(409).json({ success: false, message });
    }
    console.error("SIGNUP_ERROR:", error);
    return res.status(500).json({ success: false, message: "Unable to create account" });
  }
});

router.post("/welcome-bonus/accept", requireAuth, async (req, res) => {
  try {
    if (req.auth.role !== "player") {
      return res.status(403).json({ success: false, message: "Welcome bonus is available to player accounts only" });
    }

    const user = await User.findOneAndUpdate(
      {
        _id: req.auth.id,
        role: "player",
        status: "active",
        welcomeBonusAcceptedAt: null,
      },
      {
        $inc: { bonusBalance: WELCOME_BONUS_AMOUNT },
        $set: { welcomeBonusAcceptedAt: new Date() },
      },
      { new: true },
    );

    if (!user) {
      const existingUser = await User.findById(req.auth.id);
      if (!existingUser) {
        return res.status(404).json({ success: false, message: "Account not found" });
      }
      if (existingUser.status !== "active") {
        return res.status(403).json({ success: false, message: "Your account has been disabled" });
      }
      if (existingUser.role !== "player") {
        return res.status(403).json({ success: false, message: "Welcome bonus is available to player accounts only" });
      }
      return res.status(200).json({
        success: true,
        alreadyAccepted: true,
        message: "Your welcome bonus was already accepted",
        user: publicUser(existingUser),
      });
    }

    return res.status(200).json({
      success: true,
      alreadyAccepted: false,
      message: "50 ETB welcome bonus added to your bonus account",
      user: publicUser(user),
    });
  } catch (error) {
    console.error("WELCOME_BONUS_ERROR:", error);
    return res.status(500).json({ success: false, message: "Unable to add the welcome bonus" });
  }
});

router.post("/player/verify-phone", async (req, res) => {
  try {
    const phone = normalizePhone(req.body.phone);
    const code = String(req.body.code || "").trim();
    if (!phone || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ success: false, message: "Enter the 6-digit code sent to your phone" });
    }
    const user = await User.findOne({ phone, role: "player" });
    if (!user) {
      return res.status(400).json({ success: false, message: "We couldn't verify this phone number. Please try signing up again." });
    }
    if (user.phoneVerified) {
      return res.status(200).json({ success: true, message: "Phone number already verified", user: publicUser(user) });
    }
    if (!(await verifyOtp(phone, "signup", code))) {
      return res.status(400).json({ success: false, message: "That code is invalid or expired. Request a new code and try again." });
    }

    user.phoneVerified = true;
    await user.save();
    return res.status(200).json({
      success: true,
      message: "Phone number verified",
      token: createToken(user),
      user: publicUser(user),
    });
  } catch (error) {
    console.error("PHONE_VERIFICATION_ERROR:", error.message);
    if (error.code === "TELEGRAM_NOT_CONFIGURED" || error.code === "TELEGRAM_CHAT_ID_NOT_CONFIGURED") {
      return res.status(503).json({ success: false, message: error.message });
    }
    return res.status(500).json({ success: false, message: "Unable to verify phone number" });
  }
});

router.post("/player/resend-verification", async (req, res) => {
  try {
    const phone = normalizePhone(req.body.phone);
    const user = await User.findOne({ phone, role: "player" });
    if (!user) {
      return res.status(404).json({ success: false, message: "Account not found" });
    }
    if (user.phoneVerified) {
      return res.status(400).json({ success: false, message: "This phone number is already verified" });
    }
    await sendOtp(phone, "signup", user.telegramChatId);
    return res.status(200).json({ success: true, message: "A new verification code was sent" });
  } catch (error) {
    if (error.status === 429) {
      return res.status(429).json({ success: false, message: error.message });
    }
    if (error.code === "TELEGRAM_NOT_CONFIGURED" || error.code === "TELEGRAM_CHAT_ID_NOT_CONFIGURED") {
      return res.status(503).json({ success: false, message: error.message });
    }
    if (error.statusCode) console.error("RESEND_VERIFICATION_TELEGRAM_ERROR:", error.message);
    return res.status(500).json({ success: false, message: "Unable to send a new verification code" });
  }
});

router.post("/player/forgot-password", async (req, res) => {
  try {
    const phone = normalizePhone(req.body.phone);
    if (!phone || phone.length < 8 || phone.length > 16) {
      return res.status(400).json({ success: false, message: "Enter a valid phone number" });
    }
    const user = await User.findOne({ phone, role: "player" });
    if (user) {
      await sendOtp(phone, "password-reset", user.telegramChatId);
    }
    return res.status(200).json({
      success: true,
      message: "If an account exists for that number, a password reset code has been sent.",
    });
  } catch (error) {
    if (error.status === 429) {
      return res.status(429).json({ success: false, message: error.message });
    }
    if (error.code === "TELEGRAM_NOT_CONFIGURED" || error.code === "TELEGRAM_CHAT_ID_NOT_CONFIGURED") {
      return res.status(503).json({ success: false, message: error.message });
    }
    if (error.statusCode) console.error("PASSWORD_RESET_TELEGRAM_ERROR:", error.message);
    return res.status(502).json({ success: false, message: "Unable to send a reset code. Check the number and try again." });
  }
});

router.post("/player/reset-password", async (req, res) => {
  try {
    const phone = normalizePhone(req.body.phone);
    const code = String(req.body.code || "").trim();
    const password = String(req.body.password || "");
    const confirmPassword = String(req.body.confirmPassword || "");

    if (!phone || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ success: false, message: "Enter the 6-digit code sent to your phone" });
    }
    if (password.length < 6) {
      return res.status(400).json({ success: false, message: "Password must be at least 6 characters" });
    }
    if (password !== confirmPassword) {
      return res.status(400).json({ success: false, message: "Passwords do not match" });
    }
    const user = await User.findOne({ phone, role: "player" });
    if (!user || !(await verifyOtp(phone, "password-reset", code))) {
      return res.status(400).json({ success: false, message: "That code is invalid or expired. Request a new code and try again." });
    }

    user.password = password;
    await user.save();
    return res.status(200).json({ success: true, message: "Password reset successfully. You can now log in." });
  } catch (error) {
    console.error("PASSWORD_RESET_ERROR:", error.message);
    if (error.code === "TELEGRAM_NOT_CONFIGURED" || error.code === "TELEGRAM_CHAT_ID_NOT_CONFIGURED") {
      return res.status(503).json({ success: false, message: error.message });
    }
    return res.status(500).json({ success: false, message: "Unable to reset password" });
  }
});

router.post("/player/login", async (req, res) => {
  try {
    const phone = normalizePhone(req.body.phone);
    const password = String(req.body.password || "");

    if (!phone || !password) {
      return res.status(400).json({ success: false, message: "Phone number and password are required" });
    }

    const user = await User.findOne({ phone });
    if (!user || user.role !== "player") {
      return res.status(401).json({ success: false, message: "Invalid phone number or password" });
    }
    if (user.status === "disabled") {
      return res.status(403).json({ success: false, message: "Your account has been disabled" });
    }
    if (!(await user.comparePassword(password))) {
      return res.status(401).json({ success: false, message: "Invalid phone number or password" });
    }

    user.lastLoginAt = new Date();
    await user.save();

    return res.status(200).json({
      success: true,
      message: "Login successful",
      token: createToken(user),
      user: publicUser(user),
    });
  } catch (error) {
    console.error("PLAYER_LOGIN_ERROR:", error);
    return res.status(500).json({ success: false, message: "Unable to log in" });
  }
});

router.post("/logout", (req, res) => {
  return res.status(200).json({ success: true, message: "Logged out successfully" });
});

router.get("/me", requireAuth, async (req, res) => {
  try {
    const user = await User.findById(req.auth.id);
    if (!user) {
      return res.status(404).json({ success: false, message: "Account not found" });
    }
    return res.status(200).json({ success: true, user: publicUser(user) });
  } catch (error) {
    console.error("ME_ERROR:", error);
    return res.status(500).json({ success: false, message: "Unable to load account" });
  }
});

router.patch("/profile", requireAuth, async (req, res) => {
  try {
    const user = await User.findById(req.auth.id);
    if (!user) {
      return res.status(404).json({ success: false, message: "Account not found" });
    }

    const firstName = String(req.body.firstName || "").trim();
    const lastName = String(req.body.lastName || "").trim();
    if (!firstName || !lastName) {
      return res.status(400).json({ success: false, message: "First and last name are required" });
    }

    user.firstName = firstName;
    user.lastName = lastName;

    await user.save();
    return res.status(200).json({
      success: true,
      message: "Profile updated",
      user: publicUser(user),
    });
  } catch (error) {
    console.error("PROFILE_UPDATE_ERROR:", error);
    return res.status(500).json({ success: false, message: "Unable to update profile" });
  }
});

router.patch("/password", requireAuth, async (req, res) => {
  try {
    const currentPassword = String(req.body.currentPassword || "");
    const newPassword = String(req.body.newPassword || "");
    const confirmPassword = String(req.body.confirmPassword || "");

    if (!currentPassword || !newPassword || !confirmPassword) {
      return res.status(400).json({ success: false, message: "Complete all password fields" });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ success: false, message: "New password must be at least 6 characters" });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ success: false, message: "New passwords do not match" });
    }

    const user = await User.findById(req.auth.id);
    if (!user) {
      return res.status(404).json({ success: false, message: "Account not found" });
    }
    if (!(await user.comparePassword(currentPassword))) {
      return res.status(400).json({ success: false, message: "Current password is incorrect" });
    }

    user.password = newPassword;
    await user.save();
    return res.status(200).json({ success: true, message: "Password changed successfully" });
  } catch (error) {
    console.error("PASSWORD_CHANGE_ERROR:", error);
    return res.status(500).json({ success: false, message: "Unable to change password" });
  }
});

router.get("/referrals", requireAuth, async (req, res) => {
  try {
    const count = await User.countDocuments({ referredBy: req.auth.id });
    return res.status(200).json({ success: true, referrals: count });
  } catch (error) {
    console.error("REFERRALS_ERROR:", error);
    return res.status(500).json({ success: false, message: "Unable to load referrals" });
  }
});

/* =========================
   TEST ROUTE
========================= */
router.get("/test", (req, res) => {
  res.status(200).json({
    success: true,
    message: "✅ AUTH ROUTE WORKING",
  });
});

/* =========================
   REGISTER ADMIN
========================= */
router.post("/register", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim().toLowerCase();
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    const adminKey = String(req.body.adminKey || "");

    if (!username || !email || !password || !adminKey) {
      return res.status(400).json({ success: false, message: "Username, email, password, and admin secret are required" });
    }
    if (!process.env.ADMIN_SECRET_KEY) {
      return res.status(503).json({ success: false, message: "Admin registration is not configured on the server" });
    }
    if (adminKey !== process.env.ADMIN_SECRET_KEY) {
      return res.status(403).json({ success: false, message: "Admin secret code is incorrect" });
    }
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) {
      return res.status(400).json({ success: false, message: "Username must be 3–30 characters using letters, numbers, dots, underscores, or hyphens" });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: "Enter a valid email address" });
    }
    if (password.length < 8) {
      return res.status(400).json({ success: false, message: "Admin password must be at least 8 characters" });
    }

    const exists = await User.findOne({ $or: [{ username }, { email }] });
    if (exists) {
      return res.status(409).json({ success: false, message: "That username or email is already in use" });
    }

    const newUser = await User.create({
      username,
      email,
      password,
      role: "admin",
    });

    const token = jwt.sign(
      { id: newUser._id, role: newUser.role },
      JWT_SECRET,
      { expiresIn: "1d" },
    );

    return res.status(201).json({
      success: true,
      message: "Admin created successfully",
      token,
      user: {
        id: newUser._id,
        username: newUser.username,
        email: newUser.email,
        role: newUser.role,
      },
    });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ success: false, message: "That username or email is already in use" });
    }
    console.error("ADMIN_REGISTER_ERROR:", err);

    return res.status(500).json({ success: false, message: "Unable to register admin account" });
  }
});

/* =========================
   LOGIN ADMIN
========================= */
router.post("/login", async (req, res) => {
  try {
    const identity = String(req.body.username || req.body.email || req.body.identity || "").trim().toLowerCase();
    const password = String(req.body.password || "");

    if (!identity || !password) {
      return res.status(400).json({ success: false, message: "Username or email and password are required" });
    }

    const user = await User.findOne({
      role: "admin",
      $or: [{ username: identity }, { email: identity }],
    });

    if (!user || !(await user.comparePassword(password))) {
      return res.status(401).json({ success: false, message: "Invalid username/email or password" });
    }
    if (user.status === "disabled") {
      return res.status(403).json({ success: false, message: "This admin account has been disabled" });
    }

    const token = jwt.sign(
      { id: user._id, role: user.role },
      JWT_SECRET,
      { expiresIn: "1d" },
    );

    return res.status(200).json({
      success: true,
      message: "Login successful",
      token,
      user: {
        id: user._id,
        username: user.username,
        email: user.email || "",
        role: user.role,
      },
    });
  } catch (err) {
    console.error("ADMIN_LOGIN_ERROR:", err);

    return res.status(500).json({ success: false, message: "Unable to log in" });
  }
});

module.exports = router;

const mongoose = require("mongoose");

const TelegramBindingSchema = new mongoose.Schema({
  token: { type: String, required: true, unique: true, trim: true },
  chatId: { type: String, default: "", trim: true },
  pendingChatId: { type: String, default: "", trim: true },
  phone: { type: String, required: true, trim: true },
  purpose: { type: String, enum: ["signup"], default: "signup" },
  otpSent: { type: Boolean, default: false },
  errorMessage: { type: String, default: "" },
  expiresAt: { type: Date, required: true },
}, {
  timestamps: true,
});

TelegramBindingSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("TelegramBinding", TelegramBindingSchema);

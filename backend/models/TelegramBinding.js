const mongoose = require("mongoose");

const TelegramBindingSchema = new mongoose.Schema({
  token: { type: String, required: true, unique: true, trim: true },
  chatId: { type: String, default: "", trim: true },
  expiresAt: { type: Date, required: true },
}, {
  timestamps: true,
});

TelegramBindingSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("TelegramBinding", TelegramBindingSchema);

import mongoose from "mongoose";

const schema = new mongoose.Schema({
  // Account ID is the primary key: MongoDB enforces uniqueness even on first use.
  _id: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  contextKey: String,
  day: String,
  message: { type: mongoose.Schema.Types.Mixed, default: null },
  leaseToken: String,
  leaseUntil: { type: Date, default: () => new Date(0) },
}, { timestamps: true });

export default mongoose.model("SavingAssistant", schema);

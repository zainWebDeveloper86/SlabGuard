// backend/models/applianceProfile.model.js
import mongoose from "mongoose";
import { APPLIANCE_OPTIONS } from "../utils/applianceProfile.js";

const applianceProfileSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
    },
    acQty: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    acType: {
      type: String,
      enum: APPLIANCE_OPTIONS.acType,
      default: "Inverter",
    },
    acTonnage: { type: Number, default: 1.5, validate: (value) => Number.isFinite(value) && value > 0 },
    // Optional details for ONE AC, regardless of the home's acQty. Never
    // infer these from tonnage or multiply them across unlike appliances.
    acInputWatts: { type: Number, default: null,
      validate: (value) => value === null || (Number.isFinite(value) && value > 0) },
    acDailyHours: { type: Number, default: null,
      validate: (value) => value === null || (Number.isFinite(value) && value >= 0 && value <= 24) },
    fridgeQty: { type: Number, default: 1, min: 0, validate: Number.isSafeInteger },
    ovenType: { type: String, enum: APPLIANCE_OPTIONS.ovenType, default: "None" },
    waterPumpHours: { type: String, enum: APPLIANCE_OPTIONS.waterPumpHours, default: "1-2 Hours" },
    geyserType: { type: String, enum: APPLIANCE_OPTIONS.geyserType, default: "Gas" },
    washingMachineFreq: { type: String, enum: APPLIANCE_OPTIONS.washingMachineFreq, default: "2-3 times a week" },
    occupancy: {
      type: String,
      enum: APPLIANCE_OPTIONS.occupancy,
      default: "Occupied",
    },
    consentToAlerts: { type: Boolean, default: false },
  },
  { timestamps: true },
);

export default mongoose.model("ApplianceProfile", applianceProfileSchema);

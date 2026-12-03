import ErrorHandler from "./ErrorHandler.js";

export const APPLIANCE_OPTIONS = {
  acType: ["Inverter", "Non-Inverter"],
  ovenType: ["None", "Microwave", "Electric Oven (OTG)", "Both"],
  waterPumpHours: ["None", "Less than 1 Hour", "1-2 Hours", "More than 2 Hours"],
  geyserType: ["None", "Gas", "Electric", "Solar"],
  washingMachineFreq: ["None", "1 time a week", "2-3 times a week", "4-5 times a week", "Daily"],
  occupancy: ["Empty", "Occupied"],
};

export function normalizeApplianceUpdate(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length) {
    throw new ErrorHandler("Provide appliance profile fields to save", 400);
  }
  const allowed = new Set([...Object.keys(APPLIANCE_OPTIONS), "acQty", "fridgeQty", "acTonnage", "acInputWatts", "acDailyHours", "consentToAlerts"]);
  const update = {};
  for (const [field, original] of Object.entries(body)) {
    if (!allowed.has(field)) throw new ErrorHandler(`Unsupported appliance field: ${field}`, 400);
    // Older frontend drafts used this label, which was absent from the dropdown.
    const value = field === "washingMachineFreq" && original === "3 times a week"
      ? "2-3 times a week" : original;
    if (field === "acQty" || field === "fridgeQty") {
      if (!Number.isSafeInteger(value) || value < 0) {
        throw new ErrorHandler(`${field === "acQty" ? "AC" : "Refrigerator"} quantity must be a non-negative whole number`, 400);
      }
    } else if (field === "acTonnage") {
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
        throw new ErrorHandler("AC tonnage must be a positive number", 400);
      }
    } else if (field === "acInputWatts") {
      if (value !== null && (typeof value !== "number" || !Number.isFinite(value) || value <= 0)) {
        throw new ErrorHandler("AC input power must be a positive number in watts, or null to clear", 400);
      }
    } else if (field === "acDailyHours") {
      if (value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 24)) {
        throw new ErrorHandler("AC daily use must be between 0 and 24 hours, or null to clear", 400);
      }
    } else if (field === "consentToAlerts") {
      if (typeof value !== "boolean") throw new ErrorHandler("Saving-alert consent must be true or false", 400);
    } else if (!APPLIANCE_OPTIONS[field].includes(value)) {
      throw new ErrorHandler(`Select a valid value for ${field}`, 400);
    }
    update[field] = value;
  }
  return update;
}

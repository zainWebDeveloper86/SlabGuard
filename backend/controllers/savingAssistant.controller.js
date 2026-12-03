import catchAsyncErrors from "../middleware/catchAsyncErrors.js";
import ErrorHandler from "../utils/ErrorHandler.js";
import { getSavedSavingAssistantMessage } from "../services/savedSavingAssistant.service.js";

export function createSavingAssistantController(getMessage = getSavedSavingAssistantMessage) {
  return catchAsyncErrors(async (req, res, next) => {
    if (!req.user?._id) return next(new ErrorHandler("Please login to continue", 401));
    const suggestion = await getMessage(req.user._id);
    // Personalized responses must not enter shared browser/proxy caches.
    res.set("Cache-Control", "no-store");
    res.status(200).json({ success: true, suggestion });
  });
}

export const getMySavingSuggestion = createSavingAssistantController();

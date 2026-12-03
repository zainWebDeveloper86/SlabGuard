import express from "express";
import { isAuthenticated } from "../middleware/auth.middleware.js";
import { getMySavingSuggestion } from "../controllers/savingAssistant.controller.js";

const router = express.Router();
router.get("/message", isAuthenticated, getMySavingSuggestion);
export default router;

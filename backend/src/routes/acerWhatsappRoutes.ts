import { Router } from "express";
import {
  dismissAcerWhatsappController,
  getAcerWhatsappController,
} from "../controllers/acerWhatsappController.js";
import { requireAuthenticatedUser } from "../middlewares/authMiddleware.js";
import { requireRole } from "../middlewares/roleMiddleware.js";

/** Acer calls from the WhatsApp group, on the Acer tab's "From WhatsApp" button. SUPER_ADMIN only. */
export const acerWhatsappRouter = Router();

acerWhatsappRouter.use(requireAuthenticatedUser, requireRole(["SUPER_ADMIN"]));

acerWhatsappRouter.get("/", getAcerWhatsappController);
acerWhatsappRouter.post("/dismiss", dismissAcerWhatsappController);

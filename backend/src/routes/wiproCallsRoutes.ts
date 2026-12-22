import { Router } from "express";
import {
  countWiproCallsController,
  getWiproCallController,
  listWiproCallsController,
  requestLinkCodeController,
  updateWiproCallController,
} from "../controllers/wiproCallsController.js";
import { requireAuthenticatedUser } from "../middlewares/authMiddleware.js";
import { requireRole } from "../middlewares/roleMiddleware.js";

/** The Wipro tab of the Open Call Report. SUPER_ADMIN only. */
export const wiproCallsRouter = Router();

wiproCallsRouter.use(requireAuthenticatedUser, requireRole(["SUPER_ADMIN"]));

wiproCallsRouter.get("/", listWiproCallsController);
wiproCallsRouter.get("/counts", countWiproCallsController);
wiproCallsRouter.post("/link-code", requestLinkCodeController);
wiproCallsRouter.get("/:id", getWiproCallController);
wiproCallsRouter.patch("/:id", updateWiproCallController);

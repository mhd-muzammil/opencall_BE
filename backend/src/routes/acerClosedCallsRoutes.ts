import { Router } from "express";
import { getAcerClosedCallsController } from "../controllers/acerClosedCallsController.js";
import { requireAuthenticatedUser } from "../middlewares/authMiddleware.js";
import { requireRole } from "../middlewares/roleMiddleware.js";

/**
 * The Acer tab of the Closed Calls page. The same logins as the Acer tab's "All calls" list
 * (see brandCallRoutes): a SUPER_ADMIN, and a REGION_ADMIN for their own regions' calls.
 */
export const acerClosedCallsRouter = Router();

acerClosedCallsRouter.get(
  "/",
  requireAuthenticatedUser,
  requireRole(["SUPER_ADMIN", "REGION_ADMIN"]),
  getAcerClosedCallsController,
);

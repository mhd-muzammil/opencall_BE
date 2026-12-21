import { Router } from "express";
import {
  getCustomerCheckCallController,
  getCustomerCheckHistoryController,
  searchCustomerCheckController,
} from "../controllers/customerCheckController.js";
import { requireAuthenticatedUser } from "../middlewares/authMiddleware.js";
import { requireRole } from "../middlewares/roleMiddleware.js";

/**
 * Customer Check Status: look a call up and see its full status. Office staff only
 * (SUPER_ADMIN + REGION_ADMIN); the service limits a REGION_ADMIN to their own regions.
 * Read only: there is nothing here but GETs.
 */
export const customerCheckRouter = Router();

customerCheckRouter.use(requireAuthenticatedUser, requireRole(["SUPER_ADMIN", "REGION_ADMIN"]));

customerCheckRouter.get("/search", searchCustomerCheckController);
customerCheckRouter.get("/call", getCustomerCheckCallController);
// Apart from /call because it is the slower read: the page shows the call without waiting.
customerCheckRouter.get("/history", getCustomerCheckHistoryController);

import { Router } from "express";
import {
  getRenderwaysTicketCountsController,
  getRenderwaysTicketsController,
} from "../controllers/renderwaysTicketsController.js";
import { requireAuthenticatedUser } from "../middlewares/authMiddleware.js";
import { requireRole } from "../middlewares/roleMiddleware.js";

/**
 * The Renderways Ticket tab of the Open Call Report. SUPER_ADMIN only, like the Ticketing
 * System section, which also serves the details of one ticket (see renderwaysTicketingRoutes).
 */
export const renderwaysTicketsRouter = Router();

renderwaysTicketsRouter.use(requireAuthenticatedUser, requireRole(["SUPER_ADMIN"]));

renderwaysTicketsRouter.get("/", getRenderwaysTicketsController);
renderwaysTicketsRouter.get("/counts", getRenderwaysTicketCountsController);

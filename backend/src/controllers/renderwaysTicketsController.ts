import type { RequestHandler } from "express";
import {
  countRenderwaysTickets,
  getRenderwaysTickets,
} from "../services/renderwaysTickets/renderwaysTickets.js";
import { asyncHandler } from "../utils/asyncHandler.js";

/** GET /renderways-tickets?view=open|closed|all&search=&page= */
export const getRenderwaysTicketsController: RequestHandler = asyncHandler(
  async (request, response) => {
    response.json({ data: await getRenderwaysTickets(request.query) });
  },
);

/** GET /renderways-tickets/counts */
export const getRenderwaysTicketCountsController: RequestHandler = asyncHandler(
  async (_request, response) => {
    response.json({ data: await countRenderwaysTickets() });
  },
);

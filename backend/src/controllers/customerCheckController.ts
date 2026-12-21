import type { RequestHandler } from "express";
import {
  getCustomerCheckCall,
  getCustomerCheckHistory,
  searchCustomerCheck,
} from "../services/customerCheck/customerCheckService.js";
import { requireCurrentUser } from "../services/rbac/regionAccessService.js";
import { asyncHandler } from "../utils/asyncHandler.js";

/** GET /customer-check/search?q=<WO, Case ID, phone, name, e-mail or serial> */
export const searchCustomerCheckController: RequestHandler = asyncHandler(
  async (request, response) => {
    const user = requireCurrentUser(request.currentUser);
    response.json({ data: await searchCustomerCheck(user, request.query.q) });
  },
);

/** GET /customer-check/call?ticketId=<WO> */
export const getCustomerCheckCallController: RequestHandler = asyncHandler(
  async (request, response) => {
    const user = requireCurrentUser(request.currentUser);
    response.json({ data: await getCustomerCheckCall(user, request.query.ticketId) });
  },
);

/** GET /customer-check/history?ticketId=<WO> */
export const getCustomerCheckHistoryController: RequestHandler = asyncHandler(
  async (request, response) => {
    const user = requireCurrentUser(request.currentUser);
    response.json({ data: await getCustomerCheckHistory(user, request.query.ticketId) });
  },
);

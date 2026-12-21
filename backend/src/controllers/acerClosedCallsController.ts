import type { RequestHandler } from "express";
import { getAcerClosedCalls } from "../services/acerClosedCalls/acerClosedCallsService.js";
import { requireCurrentUser } from "../services/rbac/regionAccessService.js";
import { asyncHandler } from "../utils/asyncHandler.js";

/** GET /acer-closed-calls?from=YYYY-MM-DD&to=YYYY-MM-DD (either one may be left out) */
export const getAcerClosedCallsController: RequestHandler = asyncHandler(
  async (request, response) => {
    const user = requireCurrentUser(request.currentUser);
    const { from, to } = request.query;
    response.json({ data: await getAcerClosedCalls(user, { from, to }) });
  },
);

import type { RequestHandler } from "express";
import { requireCurrentUser } from "../services/rbac/regionAccessService.js";
import {
  countWiproCalls,
  getWiproCall,
  listWiproCalls,
  requestLinkCode,
  updateWiproCall,
} from "../services/wiproCalls/wiproCallService.js";
import { asyncHandler } from "../utils/asyncHandler.js";

/** GET /wipro-calls?view=open|closed|all|messages&search=&page= */
export const listWiproCallsController: RequestHandler = asyncHandler(async (request, response) => {
  response.json({ data: await listWiproCalls(request.query) });
});

/** GET /wipro-calls/counts */
export const countWiproCallsController: RequestHandler = asyncHandler(
  async (_request, response) => {
    response.json({ data: await countWiproCalls() });
  },
);

/** GET /wipro-calls/:id */
export const getWiproCallController: RequestHandler = asyncHandler(async (request, response) => {
  response.json({ data: await getWiproCall(request.params.id) });
});

/** PATCH /wipro-calls/:id { engineer?, status?, remarks?, closed? } */
export const updateWiproCallController: RequestHandler = asyncHandler(async (request, response) => {
  const { username, email, id } = requireCurrentUser(request.currentUser);
  response.json({
    data: await updateWiproCall(request.params.id, request.body, username ?? email ?? id),
  });
});

/** POST /wipro-calls/link-code { phone } — the code shows up in the list's `reader`. */
export const requestLinkCodeController: RequestHandler = asyncHandler(async (request, response) => {
  response.status(202).json({ data: await requestLinkCode(request.body) });
});

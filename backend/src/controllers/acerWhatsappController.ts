import type { RequestHandler } from "express";
import {
  dismissAcerWhatsappCase,
  getAcerWhatsappOverview,
} from "../services/acerWhatsapp/acerWhatsappService.js";
import { requireCurrentUser } from "../services/rbac/regionAccessService.js";
import { asyncHandler } from "../utils/asyncHandler.js";

/** GET /acer-whatsapp — the cases to check, those added today, and the reader. */
export const getAcerWhatsappController: RequestHandler = asyncHandler(async (_request, response) => {
  response.json({ data: await getAcerWhatsappOverview() });
});

/** POST /acer-whatsapp/dismiss { caseId } — leave a case that was to be checked. */
export const dismissAcerWhatsappController: RequestHandler = asyncHandler(
  async (request, response) => {
    const { username, email, id } = requireCurrentUser(request.currentUser);
    const caseId = (request.body as { caseId?: unknown } | undefined)?.caseId;
    response.json({ data: await dismissAcerWhatsappCase(caseId, username ?? email ?? id) });
  },
);

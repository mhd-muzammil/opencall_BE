import { Router } from "express";
import { adminRouter } from "./adminRoutes.js";
import { authRouter } from "./authRoutes.js";
import { healthRouter } from "./healthRoutes.js";
import { historyRouter } from "./historyRoutes.js";
import { matchRouter } from "./matchRoutes.js";
import { meRouter } from "./meRoutes.js";
import { recordLayoutRouter } from "./recordLayoutRoutes.js";
import { reportRouter } from "./reportRoutes.js";
import { reportRowRouter } from "./reportRowRoutes.js";
import { uploadRouter } from "./uploadRoutes.js";
import { closureDateRouter } from "./closureDateRoutes.js";
import { flexRawDataRouter } from "./flexRawDataRoutes.js";
import { regionEodRouter } from "./eodRoutes.js";
import { customerFeedbackRouter } from "./customerFeedbackRoutes.js";
import { partsCatalogRouter } from "./partsCatalogRoutes.js";
import { quotationRouter } from "./quotationRoutes.js";
import { deliveryChallanRouter } from "./deliveryChallanRoutes.js";
import { specialAccessSessionRouter } from "./specialAccessSessionRoutes.js";
import { vendorAccessSessionRouter } from "./vendorAccessSessionRoutes.js";
import { warrantyRouter } from "./warrantyRoutes.js";
import { engineerTargetRouter } from "./engineerTargetRoutes.js";
import { inboundEmailRouter } from "./inboundEmailRoutes.js";
import { renewalRouter } from "./renewalRoutes.js";
import { payrollTrackingRouter } from "./payrollTrackingRoutes.js";
import { fieldezSlaRouter } from "./fieldezSlaRoutes.js";
import { renderwaysTicketingRouter } from "./renderwaysTicketingRoutes.js";
import { brandCallRouter } from "./brandCallRoutes.js";
import { customerCheckRouter } from "./customerCheckRoutes.js";
import { acerClosedCallsRouter } from "./acerClosedCallsRoutes.js";
import { renderwaysTicketsRouter } from "./renderwaysTicketsRoutes.js";
import { wiproCallsRouter } from "./wiproCallsRoutes.js";
import { acerWhatsappRouter } from "./acerWhatsappRoutes.js";

export const apiRouter = Router();

apiRouter.use("/auth", authRouter);
apiRouter.use("/health", healthRouter);
apiRouter.use("/matches", matchRouter);
apiRouter.use("/reports", reportRouter);
apiRouter.use("/report-rows", reportRowRouter);
// Acer (and later non-HP brands): calls a SUPER_ADMIN pastes in. See brandCallRoutes.
apiRouter.use("/brand-calls", brandCallRouter);
apiRouter.use("/uploads", uploadRouter);
apiRouter.use("/closure-dates", closureDateRouter);
apiRouter.use("/flex-raw", flexRawDataRouter);
apiRouter.use("/regions", regionEodRouter);
apiRouter.use("/customer-feedback", customerFeedbackRouter);
apiRouter.use("/parts-catalog", partsCatalogRouter);
apiRouter.use("/quotations", quotationRouter);
apiRouter.use("/delivery-challans", deliveryChallanRouter);
apiRouter.use("/report-history", historyRouter);
apiRouter.use("/admin", adminRouter);
apiRouter.use("/me", meRouter);
apiRouter.use("/record-layout", recordLayoutRouter);
apiRouter.use("/special-access", specialAccessSessionRouter);
apiRouter.use("/vendor-access", vendorAccessSessionRouter);
apiRouter.use("/warranty", warrantyRouter);
apiRouter.use("/engineer-target", engineerTargetRouter);
apiRouter.use("/customer-emails", inboundEmailRouter);
apiRouter.use("/renewal", renewalRouter);
apiRouter.use("/payroll-tracking", payrollTrackingRouter);
// What FieldEZ promised about each open call. Written by the FieldEZ worker — the only
// process holding a FieldEZ session — and read by every screen that shows an SLA.
apiRouter.use("/fieldez-sla", fieldezSlaRouter);
// Ticketing System: Renderways (RTPL customer app) customers and tickets, read live. SUPER_ADMIN only.
apiRouter.use("/ticketing", renderwaysTicketingRouter);
// Customer Check Status: look a call up and see everything known about it. Read only.
apiRouter.use("/customer-check", customerCheckRouter);
// The Acer tab of the Closed Calls page. Read only.
apiRouter.use("/acer-closed-calls", acerClosedCallsRouter);
// The Renderways Ticket tab of the Open Call Report. Read only. SUPER_ADMIN only.
apiRouter.use("/renderways-tickets", renderwaysTicketsRouter);
// The Wipro tab of the Open Call Report: calls from two WhatsApp groups. SUPER_ADMIN only.
apiRouter.use("/wipro-calls", wiproCallsRouter);
// Acer calls from the WhatsApp group "Renderways- Acer": what is left to check. SUPER_ADMIN only.
apiRouter.use("/acer-whatsapp", acerWhatsappRouter);

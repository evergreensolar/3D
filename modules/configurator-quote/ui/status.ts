import type { Quote3DStatus } from "@prisma/client";

export const QUOTE_STATUS_LABEL: Record<Quote3DStatus, string> = {
  DRAFT: "Draft", SHARED: "Shared", CUSTOMER_EDITED: "Customer edited", SUBMITTED: "Sent by customer · to approve", FINALIZED: "Approved",
  CONVERTED_TO_PROJECT: "Converted", EXPIRED: "Expired", CANCELLED: "Cancelled",
};

export const QUOTE_STATUS_STYLE: Record<Quote3DStatus, string> = {
  DRAFT: "bg-slate-50 text-slate-600 ring-slate-200",
  SHARED: "bg-energy-50 text-energy-600 ring-energy-500/20",
  CUSTOMER_EDITED: "bg-sun-50 text-sun-600 ring-sun-100",
  SUBMITTED: "bg-brand-50 text-brand-600 ring-brand-500/30",
  FINALIZED: "bg-money-50 text-money-600 ring-money-500/20",
  CONVERTED_TO_PROJECT: "bg-brand-50 text-brand-600 ring-brand-200",
  EXPIRED: "bg-slate-100 text-slate-500 ring-slate-200",
  CANCELLED: "bg-alert-50 text-alert-600 ring-alert-500/20",
};

export const EVENT_LABEL: Record<string, string> = {
  CREATED: "Quote created", ERP_CREATED: "Created from PVERP", SAVED: "New version saved", SHARED: "Customer link created",
  LINK_REGENERATED: "Link regenerated (old link stopped)", LINK_REVOKED: "Link revoked", SENT: "Link sent", OPENED: "Customer opened the link",
  OTP_SENT: "Code sent to customer", OTP_VERIFIED: "Customer verified", OTP_FAILED: "Wrong code entered", OTP_LOCKED: "Sign-in locked (too many wrong codes)",
  ACCESS_CODE_CREATED: "Access code created", ACCESS_CODE_VERIFIED: "Customer signed in with access code", ACCESS_CODE_FAILED: "Wrong access code",
  FINALIZED: "Approved by sales (final)", SUBMITTED: "Customer sent it to sales for approval", SELF_CREATED: "Customer started this quotation", SELF_REOPENED: "Customer reopened it from the self-quote page",
  DISCOUNT_REQUESTED: "Discount asked — waiting for admin approval", DISCOUNT_APPROVED: "Discount approved by admin", DISCOUNT_REJECTED: "Discount rejected by admin", PDF_GENERATED: "PDF downloaded", CONVERTED: "Converted to project", CANCELLED: "Cancelled", EXPIRED: "Expired", SITE_INFO: "Site info updated",
};

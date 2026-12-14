// Request validation (zod). The selection schema deliberately has NO price fields: anything else the
// browser sends (total, basePrice, lines …) is stripped before pricing.
import { z } from "zod";
import { ROOF_TYPES } from "../engine/types";

const key = z.string().trim().regex(/^[A-Za-z0-9_.\-]{1,64}$/);
const answerValue = z.union([z.string().max(200), z.number().finite(), z.boolean(), z.null()]);

export const selectionSchema = z.object({
  requestedKw: z.coerce.number().finite().min(0).max(1000),
  panelCount: z.coerce.number().int().min(0).max(500).nullable().optional(),
  floors: z.coerce.number().int().min(0).max(20).nullable().optional(),
  extraCableM: z.coerce.number().min(0).max(500).nullable().optional(),
  roofType: z.enum(ROOF_TYPES as [string, ...string[]]).nullable().optional(),
  phase: z.union([z.literal(1), z.literal(3)]).nullable().optional(),
  roofAreaM2: z.coerce.number().min(0).max(100000).nullable().optional(),
  choices: z.record(key, key).default({}),
  inverterMode: z.enum(["AUTO", "MANUAL"]).optional(),
  packageKey: key.nullable().optional(),
  structureTiers: z.coerce.number().int().min(1).max(6).nullable().optional(),
  answers: z.record(key, answerValue).optional(),
  // Staff only (the server keeps the staff value when a customer saves).
  laExtensionM: z.coerce.number().min(0).max(30).nullable().optional(),
  laNote: z.string().trim().max(300).nullable().optional(),
  subsidyScheme: z.enum(["PM_SURYA_GHAR", "NONE"]).nullable().optional(),
});
export type SelectionInput = z.infer<typeof selectionSchema>;

export const discountSchema = z.object({
  amount: z.coerce.number().int().min(0).max(10_000_000),
  reason: z.string().trim().min(3, "Give a reason for the discount").max(300),
});

export const siteInfoSchema = z.object({
  floors: z.coerce.number().int().min(0).max(20).nullable().optional(),
  roofAreaM2: z.coerce.number().min(0).max(100000).nullable().optional(),
  shadowFreeAreaM2: z.coerce.number().min(0).max(100000).nullable().optional(),
  inverterLocation: z.string().trim().max(200).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

export const createQuoteSchema = z.object({
  customerSalutation: z.enum(["MR", "MRS", "MS", "DR", "NONE"]).default("NONE"),
  customerName: z.string().trim().min(2, "Enter the customer's name").max(120),
  customerMobile: z.string().trim().min(10).max(20),
  customerEmail: z.string().trim().email().or(z.literal("")).optional(),
  address: z.string().trim().max(500).optional(),
  erpInquiryId: z.string().trim().max(64).optional().or(z.literal("")),
  erpCustomerId: z.string().trim().max(64).optional().or(z.literal("")),
  language: z.enum(["bn", "en"]).optional(),
  requestedKw: z.coerce.number().min(0).max(1000).optional(),
  packageKey: key.optional().or(z.literal("")),
  answers: z.record(key, answerValue).optional(),
  subsidyScheme: z.enum(["PM_SURYA_GHAR", "NONE"]).optional(),
});

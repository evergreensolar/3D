// Customer-facing and staff messages for 3D quotes (WhatsApp / SMS / email). Every customer message opens
// with the respectful address used across the portal ("Mr. Amit Roy" / "Sir/Ma'am").
import type { Salutation } from "@prisma/client";
import { addressCustomer } from "@/lib/notify/address";
import type { Rendered } from "@/lib/notify/templates";
import { inr } from "../engine/format";

type C = { customerName: string; customerSalutation: Salutation };
const SIGN_EN = "— Team Evergreen Solar";
const SIGN_BN = "— টিম এভারগ্রিন সোলার";

const bnAddress = (c: C) => {
  const name = c.customerName.trim();
  return c.customerSalutation === "NONE" || !name ? "স্যার/ম্যাডাম" : `${name} ${c.customerSalutation === "MRS" || c.customerSalutation === "MS" ? "ম্যাডাম" : "বাবু"}`;
};

export const quoteMessages = {
  otp(c: C, v: { code: string; minutes: number; lang: "bn" | "en" }): Rendered {
    const who = addressCustomer(c);
    const text = v.lang === "bn"
      ? `প্রিয় ${bnAddress(c)}, আপনার সোলার কোটেশন দেখার কোড ${v.code}। ${v.minutes} মিনিট বৈধ। কাউকে জানাবেন না। ${SIGN_BN}`
      : `Dear ${who}, ${v.code} is your code to open your Evergreen Solar quotation. It is valid for ${v.minutes} minutes. Please do not share it. ${SIGN_EN}`;
    return { subject: "Your Evergreen Solar quotation code", text, params: [who, v.code, String(v.minutes)] };
  },

  share(c: C, v: { kw: number; total: number; link: string; code: string; validUntil: string | null; lang: "bn" | "en" }): Rendered {
    const who = addressCustomer(c);
    const text = v.lang === "bn"
      ? `প্রিয় ${bnAddress(c)},\n\nনমস্কার। আপনার ${v.kw} কিলোওয়াট সোলার সিস্টেমের কোটেশন (${v.code}) তৈরি: ${inr(v.total)}।\n\n` +
        `৩ডি-তে দেখুন, প্রতিটি অংশ ছুঁয়ে আপগ্রেড বা পরিবর্তন করুন, দাম সঙ্গে সঙ্গে দেখুন:\n${v.link}\n\n` +
        `আপনার মোবাইলে একটি কোড আসবে।${v.validUntil ? ` দাম ${v.validUntil} পর্যন্ত বৈধ।` : ""}\n\n${SIGN_BN}`
      : `Dear ${who},\n\nNamaskar. Your ${v.kw} kW rooftop solar quotation (${v.code}) is ready: ${inr(v.total)}.\n\n` +
        `See it in 3D, tap any part to upgrade or change it, and watch the price update:\n${v.link}\n\n` +
        `You will receive a one-time code on your mobile.${v.validUntil ? ` Prices are valid until ${v.validUntil}.` : ""}\n\nWith regards,\n${SIGN_EN}`;
    return { subject: `Your ${v.kw} kW solar quotation ${v.code}`, text, params: [who, String(v.kw), v.code, inr(v.total), v.link] };
  },

  finalizedForCustomer(c: C, v: { code: string; total: number; lang: "bn" | "en" }): Rendered {
    const who = addressCustomer(c);
    const text = v.lang === "bn"
      ? `প্রিয় ${bnAddress(c)}, আপনার কোটেশন ${v.code} (${inr(v.total)}) নিশ্চিত হয়েছে। আমাদের প্রতিনিধি শীঘ্রই সাইট সার্ভের জন্য যোগাযোগ করবেন। ${SIGN_BN}`
      : `Dear ${who}, thank you for confirming quotation ${v.code} (${inr(v.total)}). Our team will call you shortly to book the site survey. ${SIGN_EN}`;
    return { subject: `Quotation ${v.code} confirmed`, text, params: [who, v.code, inr(v.total)] };
  },

  /** Staff (salesperson): addressed by name. */
  submittedForSales(v: { name: string; customer: string; code: string; total: number; link: string }): Rendered {
    return {
      subject: `${v.customer} sent quotation ${v.code} for approval`,
      text: `Dear ${v.name}, ${v.customer} checked quotation ${v.code} (${inr(v.total)}) and sent it to you. Please review and approve: ${v.link} ${SIGN_EN}`,
      params: [v.name, v.customer, v.code, inr(v.total), v.link],
    };
  },
  discountRequest(v: { name: string; by: string; customer: string; code: string; amount: number; reason: string; link: string }): Rendered {
    return {
      subject: `Discount approval: ${inr(v.amount)} on ${v.code}`,
      text: `Dear ${v.name}, ${v.by} asks for a discount of ${inr(v.amount)} on quotation ${v.code} (${v.customer}). Reason: ${v.reason}. Approve or reject: ${v.link} ${SIGN_EN}`,
      params: [v.name, v.by, v.code, inr(v.amount), v.link],
    };
  },
  finalizedForSales(v: { name: string; customer: string; code: string; total: number; link: string }): Rendered {
    return {
      subject: `${v.customer} accepted quotation ${v.code}`,
      text: `Dear ${v.name}, ${v.customer} finalized quotation ${v.code} for ${inr(v.total)}. Open: ${v.link} ${SIGN_EN}`,
      params: [v.name, v.customer, v.code, inr(v.total), v.link],
    };
  },
};

// All UI strings of the configurator in English and Bengali. Customer pages default to Bengali.
// Use t(lang, key, vars) — {name} placeholders are replaced from vars.
import type { Text2 } from "../engine/types";
import { toBengaliDigits } from "../engine/format";

export type Lang = "bn" | "en";

const S = {
  // capacity step
  "cap.title": { en: "How big a solar system do you want?", bn: "কত কিলোওয়াটের সোলার সিস্টেম চান?" },
  "cap.placeholder": { en: "e.g. 3 kW", bn: "যেমন ৩ কিলোওয়াট" },
  "cap.help": { en: "Type the size in kW. Not sure? Answer a few questions instead.", bn: "কিলোওয়াটে লিখুন। নিশ্চিত নন? কয়েকটি প্রশ্নের উত্তর দিন।" },
  "cap.go": { en: "Show my system", bn: "আমার সিস্টেম দেখান" },
  "cap.guided": { en: "Help me choose", bn: "আমাকে বেছে দিন" },
  "cap.err.EMPTY": { en: "Please type the size, e.g. 3", bn: "মাপ লিখুন, যেমন ৩" },
  "cap.err.NOT_A_NUMBER": { en: "Please type a number of kW, e.g. 3 kW", bn: "কিলোওয়াটের সংখ্যা লিখুন, যেমন ৩ কিলোওয়াট" },
  "cap.err.TOO_SMALL": { en: "The smallest system is {min} kW", bn: "সবচেয়ে ছোট সিস্টেম {min} কিলোওয়াট" },
  "cap.err.TOO_LARGE": { en: "Up to {max} kW here — call us for bigger systems", bn: "এখানে {max} কিলোওয়াট পর্যন্ত — বড় সিস্টেমের জন্য ফোন করুন" },

  // header / price bar
  "pkg.your": { en: "Your {kw} kW system", bn: "আপনার {kw} কিলোওয়াট সিস্টেম" },
  "pkg.dc": { en: "{panels} panels · {kwp} kWp", bn: "{panels}টি প্যানেল · {kwp} কিলোওয়াট-পিক" },
  "price.base": { en: "Base package", bn: "বেস প্যাকেজ" },
  "price.upgrades": { en: "Upgrades", bn: "আপগ্রেড" },
  "price.total": { en: "Total", bn: "মোট" },
  "price.inclGst": { en: "incl. GST", bn: "জিএসটি সহ" },
  "price.exclGst": { en: "excl. GST", bn: "জিএসটি ছাড়া" },
  "price.gst": { en: "GST {pct}%", bn: "জিএসটি {pct}%" },
  "price.subsidy": { en: "PM Surya Ghar subsidy", bn: "পিএম সূর্য ঘর ভর্তুকি" },
  "price.net": { en: "Net after subsidy", bn: "ভর্তুকির পর" },
  "price.discount": { en: "Discount", bn: "ছাড়" },
  "price.extraPanels": { en: "Installation for {n} extra panel(s)", bn: "{n}টি অতিরিক্ত প্যানেলের ইনস্টলেশন" },
  "price.expired": { en: "Prices have expired — please re-confirm with our sales team.", bn: "দামের মেয়াদ শেষ — আমাদের সেলস টিমের সঙ্গে আবার নিশ্চিত করুন।" },
  "price.validUntil": { en: "Valid until {date}", bn: "{date} পর্যন্ত বৈধ" },
  "price.checking": { en: "Checking price…", bn: "দাম যাচাই হচ্ছে…" },

  // components
  "comp.included": { en: "Included", bn: "দামের মধ্যে" },
  "comp.upgrade": { en: "Upgrade", bn: "আপগ্রেড" },
  "comp.change": { en: "Change", bn: "পরিবর্তন" },
  "comp.locked": { en: "Fixed in this kit", bn: "এই কিটে নির্দিষ্ট" },
  "comp.whatsIncluded": { en: "What's included", bn: "কী কী আছে" },
  "comp.options": { en: "Options", bn: "বিকল্প" },
  "comp.selected": { en: "Selected", bn: "বাছাই করা" },
  "comp.recommended": { en: "Recommended", bn: "প্রস্তাবিত" },
  "comp.notNeeded": { en: "Not needed", bn: "দরকার নেই" },
  "comp.incompatible": { en: "Not suitable", bn: "উপযুক্ত নয়" },
  "comp.save": { en: "You save {amt}", bn: "আপনার সাশ্রয় {amt}" },
  "comp.how": { en: "How is this price calculated?", bn: "দাম কীভাবে হিসাব হল?" },
  "comp.warranty": { en: "Warranty", bn: "ওয়ারেন্টি" },
  "comp.why": { en: "Why we recommend this", bn: "কেন আমরা এটি প্রস্তাব করি" },
  "comp.back": { en: "Back to the house", bn: "বাড়িতে ফিরুন" },
  "comp.list": { en: "All components", bn: "সব যন্ত্রাংশ" },
  "comp.panels.count": { en: "Number of panels", bn: "প্যানেলের সংখ্যা" },
  "comp.panels.auto": { en: "Auto from kW", bn: "কিলোওয়াট থেকে স্বয়ংক্রিয়" },
  "comp.floors": { en: "Floors", bn: "তলা" },
  "comp.floorsLabel": { en: "G+{n}", bn: "G+{n}" },
  "comp.ground": { en: "Ground only", bn: "শুধু একতলা" },
  "comp.cableM": { en: "Cable run: {m} m", bn: "তারের দৈর্ঘ্য: {m} মিটার" },
  "comp.inverterAuto": { en: "Sized automatically", bn: "স্বয়ংক্রিয়ভাবে নির্বাচিত" },
  "comp.inverterManual": { en: "Choose myself", bn: "নিজে বাছব" },
  "comp.authorised": { en: "Authorised partner", bn: "অনুমোদিত অংশীদার" },

  // calc parts
  "calc.panel": { en: "{qty} panels × {rate}", bn: "{qty}টি প্যানেল × {rate}" },
  "calc.kW": { en: "{qty} kW × {rate}", bn: "{qty} কিলোওয়াট × {rate}" },
  "calc.floor": { en: "{qty} extra floor(s) × {rate}", bn: "{qty}টি বাড়তি তলা × {rate}" },
  "calc.m": { en: "{qty} m × {rate}", bn: "{qty} মিটার × {rate}" },
  "calc.unit": { en: "{qty} × {rate}", bn: "{qty} × {rate}" },
  "calc.selected": { en: "Your choice", bn: "আপনার পছন্দ" },
  "calc.included": { en: "Already in the package", bn: "প্যাকেজে আগেই ধরা" },
  "calc.difference": { en: "Difference", bn: "পার্থক্য" },
  "calc.steelKg": { en: "≈ {v} kg GI steel", bn: "≈ {v} কেজি জিআই স্টিল" },
  "calc.legs": { en: "{v} legs", bn: "{v}টি পায়া" },
  "calc.cableM": { en: "{v} m cable run", bn: "{v} মিটার তার" },

  // warnings
  "warn.KW_OUT_OF_RANGE": { en: "Size must be between {min} and {max} kW.", bn: "মাপ {min} থেকে {max} কিলোওয়াটের মধ্যে হতে হবে।" },
  "warn.PANELS_OUT_OF_RANGE": { en: "Panels must be between {min} and {max}.", bn: "প্যানেল {min} থেকে {max}টির মধ্যে হতে হবে।" },
  "warn.KWP_ABOVE_MAX": { en: "Too many panels for this quotation (max {max} kW).", bn: "এই কোটেশনের জন্য প্যানেল বেশি (সর্বোচ্চ {max} কিলোওয়াট)।" },
  "warn.OPTION_RESET": { en: "An option was changed because it does not suit your roof.", bn: "আপনার ছাদের উপযুক্ত না হওয়ায় একটি বিকল্প বদলানো হয়েছে।" },
  "warn.ROOF_AREA": { en: "These panels need about {need} m² of roof; you have {have} m².", bn: "এই প্যানেলের জন্য প্রায় {need} বর্গমিটার ছাদ লাগবে; আছে {have} বর্গমিটার।" },
  "warn.INVERTER_TOO_SMALL": { en: "Inverter is small for these panels (DC/AC {ratio}); at least {minAc} kW is advised.", bn: "এই প্যানেলের জন্য ইনভার্টার ছোট (DC/AC {ratio}); অন্তত {minAc} কিলোওয়াট দরকার।" },
  "warn.INVERTER_OVERSIZED": { en: "Inverter is larger than needed (DC/AC {ratio}).", bn: "ইনভার্টার দরকারের চেয়ে বড় (DC/AC {ratio})।" },
  "warn.INVERTER_PHASE": { en: "A {need}-phase inverter is needed for this size.", bn: "এই মাপে {need}-ফেজ ইনভার্টার লাগবে।" },
  "warn.SUPPLY_PHASE": { en: "Above {kw} kW a three-phase supply is needed.", bn: "{kw} কিলোওয়াটের বেশি হলে থ্রি-ফেজ সংযোগ লাগবে।" },
  "warn.KIT_LOCKED": { en: "Panels are fixed in this kit.", bn: "এই কিটে প্যানেল নির্দিষ্ট।" },
  "warn.NO_INVERTER": { en: "No inverter is available.", bn: "কোনো ইনভার্টার পাওয়া যায়নি।" },
  "warn.PACKAGE_UNKNOWN": { en: "Package not found; using the standard package.", bn: "প্যাকেজ পাওয়া যায়নি; স্ট্যান্ডার্ড প্যাকেজ নেওয়া হল।" },
  "toast.inverter": { en: "Inverter changed to {kw} kW to match your panels.", bn: "আপনার প্যানেলের সঙ্গে মিলিয়ে ইনভার্টার {kw} কিলোওয়াট করা হল।" },
  "toast.structure": { en: "Structure changed to the {max}-panel design ({tiers}): {amt}", bn: "স্ট্রাকচার বদলে {max}-প্যানেলের ডিজাইন ({tiers}): {amt}" },
  "warn.STRUCTURE_BAND": { en: "{panels} panels use the structure designed for up to {max} panels.", bn: "{panels}টি প্যানেলে {max}টি প্যানেল পর্যন্ত ডিজাইন করা স্ট্রাকচার লাগছে।" },
  "warn.STRUCTURE_NO_DESIGN": { en: "No structure design covers {panels} panels yet — our design team will confirm the structure price.", bn: "{panels}টি প্যানেলের জন্য এখনও স্ট্রাকচার ডিজাইন নেই — আমাদের ডিজাইন টিম স্ট্রাকচারের দাম নিশ্চিত করবে।" },
  "str.title": { en: "Structure design", bn: "স্ট্রাকচার ডিজাইন" },
  "str.band": { en: "Built for {min}–{max} panels · {tiers}", bn: "{min}–{max}টি প্যানেলের জন্য তৈরি · {tiers}" },
  "str.tier1": { en: "single tier", bn: "সিঙ্গল টায়ার" },
  "str.tierN": { en: "{n} tiers", bn: "{n} টায়ার" },
  "str.spare": { en: "Your {n} panels use the {max}-panel design — up to {spare} more panels fit with no extra structure cost.", bn: "আপনার {n}টি প্যানেল {max}-প্যানেলের ডিজাইনে বসছে — আরও {spare}টি প্যানেল যোগ করলে স্ট্রাকচারের খরচ বাড়বে না।" },
  "str.full": { en: "This design is fully used by your {n} panels.", bn: "আপনার {n}টি প্যানেলে এই ডিজাইন পুরো ভরে গেছে।" },
  "str.next": { en: "From {next} panels the next bigger design is used.", bn: "{next}টি প্যানেল থেকে পরের বড় ডিজাইন লাগবে।" },
  "str.bands": { en: "Structure price by number of panels", bn: "প্যানেল সংখ্যা অনুযায়ী স্ট্রাকচারের দাম" },
  "str.tiers": { en: "Panel rows", bn: "প্যানেলের সারি" },
  "str.files": { en: "Design files (staff only)", bn: "ডিজাইন ফাইল (শুধু স্টাফ)" },
  "str.crossing": { en: "One more panel needs the {max}-panel structure ({amt}).", bn: "আর একটি প্যানেল যোগ করলে {max}-প্যানেলের স্ট্রাকচার লাগবে ({amt})।" },
  "toast.tier": { en: "Your system is now {kw} kW.", bn: "আপনার সিস্টেম এখন {kw} কিলোওয়াট।" },

  // review / finalize
  "review.title": { en: "Review your quotation", bn: "আপনার কোটেশন দেখে নিন" },
  "review.cta": { en: "Review", bn: "রিভিউ করুন" },
  "review.changes": { en: "What you changed", bn: "আপনি যা বদলেছেন" },
  "review.noChanges": { en: "No changes — the standard package.", bn: "কোনো পরিবর্তন নেই — স্ট্যান্ডার্ড প্যাকেজ।" },
  "review.finalize": { en: "Confirm this quotation", bn: "এই কোটেশন নিশ্চিত করুন" },
  "review.confirmText": { en: "I confirm this configuration and price. Evergreen Solar will contact me for the site survey.", bn: "আমি এই কনফিগারেশন ও দাম নিশ্চিত করছি। এভারগ্রিন সোলার সাইট সার্ভের জন্য যোগাযোগ করবে।" },
  "review.done": { en: "Thank you! Your quotation is confirmed.", bn: "ধন্যবাদ! আপনার কোটেশন নিশ্চিত হয়েছে।" },
  "review.locked": { en: "This quotation is confirmed and can no longer be changed.", bn: "এই কোটেশন নিশ্চিত হয়েছে, আর বদলানো যাবে না।" },
  "review.save": { en: "Save", bn: "সেভ করুন" },
  "review.saved": { en: "Saved", bn: "সেভ হয়েছে" },
  "review.pdf": { en: "Download PDF", bn: "পিডিএফ ডাউনলোড" },
  "review.back": { en: "Keep changing", bn: "আরও বদলান" },

  // savings
  "sav.title": { en: "Your savings", bn: "আপনার সাশ্রয়" },
  "sav.units": { en: "≈ {u} units a month", bn: "মাসে ≈ {u} ইউনিট" },
  "sav.monthly": { en: "≈ {amt} saved a month", bn: "মাসে ≈ {amt} সাশ্রয়" },
  "sav.payback": { en: "Pays for itself in ≈ {y} years", bn: "≈ {y} বছরে খরচ উঠে আসবে" },
  "sav.emi": { en: "EMI from {amt}/month ({months} months)", bn: "মাসিক কিস্তি {amt} থেকে ({months} মাস)" },

  // questionnaire
  "q.title": { en: "A few quick questions", bn: "কয়েকটি ছোট প্রশ্ন" },
  "q.skip": { en: "Skip", bn: "এড়িয়ে যান" },
  "q.next": { en: "Next", bn: "পরের" },
  "q.back": { en: "Back", bn: "আগের" },
  "q.done": { en: "Show my recommendation", bn: "আমার জন্য প্রস্তাব দেখান" },
  "q.step": { en: "Question {i} of {n}", bn: "প্রশ্ন {i} / {n}" },

  // otp
  "otp.title": { en: "Open your solar quotation", bn: "আপনার সোলার কোটেশন খুলুন" },
  "otp.mobile": { en: "Your registered mobile number", bn: "আপনার রেজিস্টার্ড মোবাইল নম্বর" },
  "otp.send": { en: "Send code by SMS", bn: "এসএমএসে কোড পাঠান" },
  "otp.sendWa": { en: "Send code on WhatsApp", bn: "হোয়াটসঅ্যাপে কোড পাঠান" },
  "otp.code": { en: "6-digit code", bn: "৬ সংখ্যার কোড" },
  "otp.verify": { en: "Open quotation", bn: "কোটেশন খুলুন" },
  "otp.resend": { en: "Resend in {s}s", bn: "{s} সেকেন্ড পরে আবার পাঠান" },
  "otp.accessCode": { en: "I have an access code", bn: "আমার কাছে অ্যাক্সেস কোড আছে" },
  "otp.accessCodeLabel": { en: "Access code", bn: "অ্যাক্সেস কোড" },

  // misc
  "lang.toggle": { en: "বাংলা", bn: "English" },
  "lite.on": { en: "Lite mode (no 3D)", bn: "লাইট মোড (৩ডি ছাড়া)" },
  "lite.off": { en: "Show in 3D", bn: "৩ডি-তে দেখুন" },
  "presets.title": { en: "Start from", bn: "শুরু করুন" },
  "err.generic": { en: "Something went wrong. Please try again.", bn: "কিছু ভুল হয়েছে। আবার চেষ্টা করুন।" },
  "err.webgl": { en: "3D is not available on this device — showing the list view.", bn: "এই ডিভাইসে ৩ডি চলছে না — তালিকা দেখানো হচ্ছে।" },
} satisfies Record<string, Text2>;

export type StringKey = keyof typeof S;

export function t(lang: Lang, key: StringKey, vars?: Record<string, string | number>, o: { bengaliDigits?: boolean } = {}): string {
  let s: string = S[key]?.[lang] ?? S[key]?.en ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return lang === "bn" && o.bengaliDigits ? toBengaliDigits(s) : s;
}

/** Picks the language from admin text. */
export const tx = (lang: Lang, v: Text2 | undefined | null) => (v ? v[lang] || v.en : "");

export const STRINGS = S;

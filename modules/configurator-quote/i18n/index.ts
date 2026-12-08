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
  "comp.cableM": { en: "Cable run: {m}", bn: "তারের দৈর্ঘ্য: {m}" },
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
  "calc.designMaxPanels": { en: "design for up to {v} panels", bn: "{v}টি প্যানেল পর্যন্ত ডিজাইন" },
  "calc.tiers": { en: "{v} tier(s)", bn: "{v} টায়ার" },
  "calc.laExtensionM": { en: "LA extension {v} m", bn: "এলএ এক্সটেনশন {v} মিটার" },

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
  // required questions (right panel)
  "rq.title": { en: "Answer {n} questions to build your quote", bn: "কোটেশন তৈরি করতে {n}টি প্রশ্নের উত্তর দিন" },
  "rq.building": { en: "How tall is your building?", bn: "আপনার বাড়ি কত তলা?" },
  "fq.more": { en: "Taller", bn: "আরও উঁচু" },
  "fq.note": { en: "Up to G+1 is in the base price; each floor above adds about {amt} (lifting, conduit, labour, longer cable). {m}", bn: "G+1 পর্যন্ত দামের মধ্যে; তার উপরে প্রতি তলায় প্রায় {amt} বাড়ে (তোলা, কন্ডুইট, মজুরি, লম্বা তার)। {m}" },
  "fq.access": { en: "How do we get onto the roof?", bn: "ছাদে কীভাবে ওঠা যায়?" },
  "rq.hardware": { en: "Nuts & bolts: GI (included) or stainless steel?", bn: "নাট-বোল্ট: জিআই (দামের মধ্যে) না স্টেইনলেস স্টিল?" },
  "rq.la": { en: "Lightning arrester: copper-bonded (included) or brass?", bn: "বজ্র নিরোধক: কপার বন্ডেড (দামের মধ্যে) না ব্রাস (পিতল)?" },
  "rq.laExt": { en: "Do you need an LA extender?", bn: "এলএ এক্সটেন্ডার লাগবে?" },
  "rq.back": { en: "Back", bn: "আগের" },
  "laq.no": { en: "No extender", bn: "এক্সটেন্ডার লাগবে না" },
  "laq.noSub": { en: "The arrester stands on the structure as it is", bn: "বজ্র নিরোধক স্ট্রাকচারের উপরেই থাকবে" },
  "laq.yes": { en: "Yes, one extender ({m})", bn: "হ্যাঁ, একটা এক্সটেন্ডার ({m})" },
  "laq.many": { en: "{n} extenders × {m}", bn: "{n}টি এক্সটেন্ডার × {m}" },
  "laq.yesSub": { en: "Raises the arrester above a tank or stair room nearby", bn: "পাশের ট্যাঙ্ক বা সিঁড়ির ঘরের উপরে বজ্র নিরোধক তোলে" },
  "laq.yesHighrise": { en: "Compulsory on a high-rise structure", bn: "হাই-রাইজ স্ট্রাকচারে বাধ্যতামূলক" },
  "laq.compulsory": { en: "compulsory", bn: "বাধ্যতামূলক" },
  "rq.earthing": { en: "Earthing: GI strip or copper cable?", bn: "আর্থিং: জিআই স্ট্রিপ না কপার কেবল?" },
  "rq.step": { en: "Question {n} of {of}", bn: "প্রশ্ন {n} / {of}" },
  "rq.panels": { en: "Which panels, and how many?", bn: "কোন প্যানেল, কতগুলো?" },
  "rq.inverter": { en: "Which inverter brand?", bn: "কোন ব্র্যান্ডের ইনভার্টার?" },
  "rq.structure": { en: "Low-rise or high-rise structure? Single or two tiers?", bn: "লো-রাইজ না হাই-রাইজ স্ট্রাকচার? সিঙ্গল না দুই টায়ার?" },
  "rq.required": { en: "Required", bn: "উত্তর দিতে হবে" },
  "rq.answered": { en: "Answered", bn: "উত্তর দেওয়া হয়েছে" },
  "rq.confirm": { en: "Confirm and next", bn: "নিশ্চিত করে পরের প্রশ্ন" },
  "rq.confirmLast": { en: "Confirm", bn: "নিশ্চিত করুন" },
  "rq.change": { en: "Change", bn: "বদলান" },
  "rq.locked": { en: "Answer question {n} first", bn: "আগে প্রশ্ন {n}-এর উত্তর দিন" },
  "rq.others": { en: "Everything else (included — change if needed)", bn: "বাকি সব (দামের মধ্যে — দরকার হলে বদলান)" },
  "rq.pending": { en: "Answer the {n} remaining question(s) to continue", bn: "এগোতে বাকি {n}টি প্রশ্নের উত্তর দিন" },
  "price.up": { en: "Price went up {amt}", bn: "দাম বাড়ল {amt}" },
  "price.down": { en: "Price went down {amt}", bn: "দাম কমল {amt}" },
  "price.same": { en: "No change in price", bn: "দাম একই আছে" },
  // inverter brands
  "inv.brand": { en: "Brand", bn: "ব্র্যান্ড" },
  "inv.sized": { en: "{kw} kW, sized from your panels", bn: "{kw} কিলোওয়াট, প্যানেল অনুযায়ী" },
  "inv.sizes": { en: "Sizes in this brand", bn: "এই ব্র্যান্ডের মাপ" },
  // structure height
  "h.low": { en: "Panels start {h} above the roof — about waist height of a 5′10″ person. People walk beside it, not under it.", bn: "প্যানেল ছাদ থেকে {h} উপরে শুরু — ৫ ফুট ১০ ইঞ্চি মানুষের প্রায় কোমর সমান। পাশ দিয়ে হাঁটা যায়, নিচ দিয়ে নয়।" },
  "h.high": { en: "Panels start {h} above the roof — over 6 ft clear: a 5′10″ person walks under it and the roof stays usable.", bn: "প্যানেল ছাদ থেকে {h} উপরে শুরু — ৬ ফুটের বেশি ফাঁকা: ৫ ফুট ১০ ইঞ্চি মানুষ নিচ দিয়ে হাঁটতে পারেন, ছাদ ব্যবহার করা যায়।" },
  "h.flat": { en: "Panels sit {h} above the sheet, following the roof.", bn: "প্যানেল শিট থেকে {h} উপরে, ছাদের ঢাল অনুযায়ী।" },
  "h.tiers2": { en: "Two tiers = two panels one above the other on the same frame.", bn: "দুই টায়ার = একই ফ্রেমে একটার উপরে আরেকটা, দুটো প্যানেল।" },
  // LA extension
  "la.title": { en: "Lightning arrester extender", bn: "বজ্র নিরোধক (এলএ) এক্সটেন্ডার" },
  "la.needed": { en: "High-rise: an LA extender ({m} taller mast) is compulsory.", bn: "হাই-রাইজ: এলএ এক্সটেন্ডার ({m} লম্বা মাস্ট) বাধ্যতামূলক।" },
  "la.none": { en: "No LA extender needed for this structure.", bn: "এই স্ট্রাকচারে এলএ এক্সটেন্ডার লাগবে না।" },
  "la.priced": { en: "LA extender {n} × {m}: {amt}", bn: "এলএ এক্সটেন্ডার {n} × {m}: {amt}" },
  "la.staff": { en: "Salesperson: total mast extension for this site (rounded up to whole extenders)", bn: "সেলসপার্সন: এই সাইটে মোট কত মিটার মাস্ট বাড়াতে হবে (পুরো এক্সটেন্ডারে রাউন্ড হবে)" },
  "la.short": { en: "Extender", bn: "এক্সটেন্ডার" },
  "la.noShort": { en: "No extender", bn: "এক্সটেন্ডার নেই" },
  "la.ask": { en: "Do you need an LA extender?", bn: "এলএ এক্সটেন্ডার লাগবে?" },
  "la.no": { en: "No", bn: "না" },
  "la.yes": { en: "Yes, add one ({m}, +{amt})", bn: "হ্যাঁ, একটা দিন ({m}, +{amt})" },
  "la.metres": { en: "Metres", bn: "মিটার" },
  "la.note": { en: "Note (where the mast goes, site detail)", bn: "নোট (মাস্ট কোথায়, সাইটের বিবরণ)" },
  "la.apply": { en: "Apply", bn: "প্রয়োগ করুন" },
  "la.reset": { en: "Use what the structure needs", bn: "স্ট্রাকচার অনুযায়ী" },
  "scene.person": { en: "Person 5′10″ (1.78 m)", bn: "মানুষ ৫′১০″ (১.৭৮ মি)" },
  "scene.clear": { en: "{h} clear", bn: "{h} ফাঁকা" },
  "space.title": { en: "Roof space needed", bn: "ছাদে জায়গা লাগবে" },
  "space.value": { en: "{w} east–west × {d} north–south", bn: "{w} পূর্ব–পশ্চিম × {d} উত্তর–দক্ষিণ" },
  "scene.len": { en: "{m}", bn: "{m}" },
  "space.short": { en: "Roof space {w} × {d}", bn: "ছাদে জায়গা {w} × {d}" },
  "offer.title": { en: "Special offer for you", bn: "আপনার জন্য বিশেষ অফার" },
  "offer.strip": { en: "Free gifts with your system", bn: "আপনার সিস্টেমের সাথে ফ্রি উপহার" },
  "offer.ok": { en: "Yours", bn: "আপনার" },
  "offer.away": { en: "{amt} away", bn: "আর {amt}" },
  "offer.awayLong": { en: "Only {amt} more and it is yours, free!", bn: "আর মাত্র {amt} হলেই এটা আপনার, একদম ফ্রি!" },
  "offer.needsShort": { en: "one upgrade away", bn: "একটা আপগ্রেড বাকি" },
  "offer.needs": { en: "Also needs: {what}", bn: "সাথে লাগবে: {what}" },
  "offer.try": { en: "Upgrade in one tap", bn: "এক ট্যাপে আপগ্রেড করুন" },
  "offer.apply": { en: "Get it", bn: "নিন" },
  "offer.later": { en: "Maybe later", bn: "পরে দেখব" },
  "offer.next": { en: "Next offer →", bn: "পরের অফার →" },
  "offer.close": { en: "Continue", bn: "এগিয়ে যান" },
  "offer.done": { en: "Great!", bn: "দারুণ!" },
  "offer.youGot": { en: "🎉 Your system already gets this free!", bn: "🎉 আপনার সিস্টেমে এটা ফ্রি পাচ্ছেন!" },
  "offer.justUnlocked": { en: "🎉 Unlocked! It comes free with your system.", bn: "🎉 আনলক হয়ে গেল! এটা আপনার সিস্টেমের সাথে ফ্রি।" },
  "offer.morePanels": { en: "{n} more panel(s)", bn: "আরও {n}টি প্যানেল" },
  "tour.rise": { en: "Frame rises to its real height", bn: "স্ট্রাকচার আসল উচ্চতায় উঠছে" },
  "tour.legRafter": { en: "Leg → rafter: nut & bolt", bn: "লেগ → রাফটার: নাট-বোল্ট" },
  "tour.rafterPurlin": { en: "Rafter → purlin: nut & bolt", bn: "রাফটার → পারলিন: নাট-বোল্ট" },
  "tour.clamp": { en: "Panel → purlin: mid & end clamps, bolted", bn: "প্যানেল → পারলিন: মিড ও এন্ড ক্ল্যাম্প, নাট-বোল্ট" },
  "tour.la": { en: "LA tip {m} above the panels", bn: "এলএ-র মাথা প্যানেলের {m} উপরে" },
  "tour.laExt": { en: "LA tip {m} above the panels (incl. {e} extender)", bn: "এলএ-র মাথা প্যানেলের {m} উপরে ({e} এক্সটেন্ডার সহ)" },
  "scene.laExt": { en: "+{m} LA extender", bn: "+{m} এলএ এক্সটেন্ডার" },
  "warn.LA_EXTENSION": { en: "LA extender ({m} m / {ft}) included.", bn: "এলএ এক্সটেন্ডার ({m} মিটার / {ft}) ধরা হয়েছে।" },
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

/** A length in metres and feet-inches, e.g. "2.4 m (7′10″)". Digits become Bengali through t(…, { bengaliDigits }). */
export function mft(m: number, lang: Lang = "en"): string {
  const r = Math.round(m * 100) / 100;
  const inches = Math.round(m / 0.0254);
  return `${r} ${lang === "bn" ? "মি" : "m"} (${Math.floor(inches / 12)}′${inches % 12}″)`;
}

/** Picks the language from admin text. */
export const tx = (lang: Lang, v: Text2 | undefined | null) => (v ? v[lang] || v.en : "");

export const STRINGS = S;

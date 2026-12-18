// Voice guide: what the customer hears (and reads as a caption) when a question opens or an option is chosen.
// Audio is made once, offline, from these lines (scripts/voice/generate.py, free SYSPIN voices, CC BY 4.0) and
// served as static files from /public/cq-voice/<lang>/<key>.mp3 — no AI and no paid service at run time.
// `en` / `bn` are the captions; `sayEn` / `sayBn` (when given) are what the voice reads: the voices cannot read
// digits or symbols, so numbers and abbreviations are spelled out there. Admins can replace any clip or caption
// (Prices & rules → Voice guide). The tone is a warm adviser: what is included, and what is worth upgrading.
//
// Claims are kept conservative on purpose ("typically", "can"): exact figures are on each product's datasheet.

export interface VoiceLine { en: string; bn: string; sayEn?: string; sayBn?: string }

const L = (en: string, bn: string, sayEn?: string, sayBn?: string): VoiceLine => ({ en, bn, ...(sayEn ? { sayEn } : {}), ...(sayBn ? { sayBn } : {}) });

export const VOICE_SCRIPTS: Record<string, VoiceLine> = {
  // ------------------------------------------------------------------ start and end
  intro: L(
    "Hello, and welcome to Evergreen Solar! I'll walk you through a few quick questions. At each step I'll tell you what's already in your price, and what's worth upgrading. You can switch me off any time with the speaker button.",
    "নমস্কার, এভারগ্রিন সোলারে আপনাকে স্বাগত! আমি কয়েকটা ছোট প্রশ্নে আপনার সঙ্গে থাকব। প্রতিটা ধাপে বলে দেব, দামের মধ্যে কী আছে, আর কোনটা নিলে আরও ভালো হয়। চাইলে স্পিকার বোতাম চেপে যে কোনো সময় আমাকে থামাতে পারেন।",
    "Hello, and welcome to Evergreen Solar! I will walk you through a few quick questions. At each step I will tell you what is already in your price, and what is worth upgrading. You can switch me off any time with the speaker button.",
  ),
  review: L(
    "Almost done! Have a quick look at every line. If you're happy, tick the box and send it to our sales team. This is a pre-approval quotation — it becomes final once our team approves it, and we'll call you.",
    "প্রায় হয়ে গেছে! একবার সব লাইন দেখে নিন। পছন্দ হলে টিক দিয়ে আমাদের সেলস টিমকে পাঠিয়ে দিন। এটা প্রি অ্যাপ্রুভাল কোটেশন — আমাদের টিম অনুমোদন করলেই চূড়ান্ত হবে, আর আমরা আপনাকে ফোন করব।",
    "Almost done! Have a quick look at every line. If you are happy, tick the box and send it to our sales team. This is a pre approval quotation. It becomes final once our team approves it, and we will call you.",
  ),

  // ------------------------------------------------------------------ questions
  "q.building": L(
    "First, how many floors is your building, and can we reach the roof by stairs? That sets the cable length and how we carry the material up.",
    "প্রথমে বলুন তো, আপনার বাড়ি কত তলা, আর ছাদে সিঁড়ি দিয়ে ওঠা যায় কিনা? এতে তারের মাপ আর মাল তোলার ব্যবস্থা ঠিক হয়।",
  ),
  "q.roof": L(
    "Is your roof a concrete R C C roof, or a tin shed? If it's a tin shed, tell me which way the slope faces — south facing gives the most power.",
    "আপনার ছাদ কি ঢালাই করা আরসিসি, না টিনের চাল? টিনের চাল হলে ঢালটা কোন দিকে, বলে দিন — দক্ষিণমুখী হলে সবচেয়ে বেশি বিদ্যুৎ হয়।",
    "Is your roof a concrete R C C roof, or a tin shed? If it is a tin shed, tell me which way the slope faces. South facing gives the most power.",
  ),
  "q.panels": L(
    "Now your solar panels. A higher watt panel makes more power from the same roof. And for the P M Surya Ghar subsidy, the panels need to be D C R — made with Indian cells.",
    "এবার সোলার প্যানেল। বেশি ওয়াটের প্যানেল একই ছাদ থেকে বেশি বিদ্যুৎ দেয়। আর পি এম সূর্য ঘর ভর্তুকি পেতে হলে প্যানেল ডিসিআর হতে হবে — মানে ভারতে তৈরি সেল দিয়ে বানানো।",
  ),
  "q.inverter": L(
    "The inverter is the heart of your system — it turns the panels' power into power your home can use, every single day. A better inverter wastes less, lasts longer, and gives you a good app to watch your savings. This is one place I'd really suggest not to save money.",
    "ইনভার্টার হলো আপনার সিস্টেমের হৃদয় — প্যানেলের বিদ্যুৎকে রোজ আপনার বাড়ির কাজে লাগার মতো করে দেয়। ভালো ইনভার্টারে বিদ্যুৎ কম নষ্ট হয়, বেশিদিন চলে, আর মোবাইল অ্যাপে আপনার সাশ্রয় দেখা যায়। সত্যি বলতে, এইখানে টাকা বাঁচাতে যাবেন না।",
    "The inverter is the heart of your system. It turns the panels power into power your home can use, every single day. A better inverter wastes less, lasts longer, and gives you a good app to watch your savings. This is one place I would really suggest not to save money.",
  ),
  "q.structure": L(
    "How high should the panel frame be? Low rise is the most economical. But with a high rise frame you can still walk under the panels and use your roof — for drying clothes, a water tank, or even a little garden. Most families who use their roof choose high rise.",
    "প্যানেলের ফ্রেম কত উঁচু হবে? লো রাইজ সবচেয়ে কম খরচের। কিন্তু হাই রাইজ ফ্রেম হলে প্যানেলের নিচ দিয়ে হাঁটা যায়, ছাদটা আগের মতোই ব্যবহার করতে পারবেন — জামাকাপড় শুকানো, জলের ট্যাঙ্ক, এমনকি ছোট বাগানও। যাঁরা ছাদ ব্যবহার করেন, তাঁরা বেশিরভাগই হাই রাইজ নেন।",
  ),
  "q.structureTin": L(
    "On a tin shed, the panels sit on rails fixed to the shed's purlins, following the slope. It's light, so the shed doesn't carry extra weight.",
    "টিনের চালে প্যানেল বসে শেডের পারলিনে লাগানো রেলের উপর, চালের ঢাল ধরে। এটা হালকা, তাই শেডের উপর বাড়তি ভার পড়ে না।",
    "On a tin shed, the panels sit on rails fixed to the sheds purlins, following the slope. It is light, so the shed does not carry extra weight.",
  ),
  "q.tier": L(
    "Single tier or double tier? Single tier keeps one panel on each frame — lower, and steadier in strong wind. Double tier stacks two panels — it needs less roof length.",
    "সিঙ্গেল টায়ার না ডাবল টায়ার? সিঙ্গেল টায়ারে প্রতি ফ্রেমে একটা প্যানেল — নিচু, ঝড়ে বেশি মজবুত। ডাবল টায়ারে দুটো প্যানেল একটার উপর আরেকটা — ছাদে কম জায়গা লাগে।",
  ),
  "q.walkway": L(
    "Here's something important for a tin shed. Nobody can safely stand on the sheet — so how will the panels be cleaned? A G I walkway lets a person walk over the shed safely. And clean panels typically give ten to twenty percent more power than dusty ones. I'd strongly recommend it.",
    "টিনের চালের জন্য একটা জরুরি কথা। টিনের উপর কেউ নিরাপদে দাঁড়াতে পারে না — তাহলে প্যানেল পরিষ্কার হবে কীভাবে? জিআই ওয়াকওয়ে থাকলে মানুষ চালের উপর দিয়ে নিরাপদে হাঁটতে পারে। আর পরিষ্কার প্যানেল সাধারণত ধুলো জমা প্যানেলের চেয়ে দশ থেকে কুড়ি শতাংশ বেশি বিদ্যুৎ দেয়। আমি জোর দিয়ে বলব, ওয়াকওয়েটা নিয়ে নিন।",
    "Here is something important for a tin shed. Nobody can safely stand on the sheet, so how will the panels be cleaned? A G I walkway lets a person walk over the shed safely. And clean panels typically give ten to twenty percent more power than dusty ones. I would strongly recommend it.",
  ),
  "q.hardware": L(
    "Now the nuts and bolts that hold everything together. G I ones are included, but in our humid weather G I can start rusting within a year or two. Stainless steel never rusts — and with S S, systems of two lakh rupees or more get one year of insurance free.",
    "এবার নাট বোল্ট, যা পুরো ফ্রেমটা ধরে রাখে। জিআই নাট বোল্ট দামের মধ্যে আছে, কিন্তু আমাদের স্যাঁতসেঁতে আবহাওয়ায় জিআই এক দুই বছরেই মরচে ধরতে পারে। স্টেইনলেস স্টিলে কখনও মরচে ধরে না — আর এসএস নিলে দুই লক্ষ টাকা বা তার বেশি সিস্টেমে এক বছরের ইন্স্যুরেন্স একদম ফ্রি।",
    "Now the nuts and bolts that hold everything together. G I ones are included, but in our humid weather G I can start rusting within a year or two. Stainless steel never rusts. And with S S, systems of two lakh rupees or more get one year of insurance free.",
  ),
  "q.la": L(
    "The lightning arrester protects your home and your solar plant. A copper bonded one is included. For more peace of mind, a brass head lasts longer, and an E S E arrester protects a much wider area.",
    "বজ্র নিরোধক আপনার বাড়ি আর সোলার প্ল্যান্টকে বাজ থেকে বাঁচায়। কপার বন্ডেডটা দামের মধ্যে আছে। আরও নিশ্চিন্ত থাকতে চাইলে পিতলের মাথা বেশিদিন টেকে, আর ইএসই বজ্র নিরোধক অনেক বড় এলাকা রক্ষা করে।",
  ),
  "q.la_ext": L(
    "The arrester has to stand higher than the panels. With a high frame we add an extender pipe, so its tip stays above them and keeps them protected.",
    "বজ্র নিরোধককে প্যানেলের চেয়ে উঁচুতে থাকতে হয়। উঁচু ফ্রেম হলে আমরা একটা এক্সটেন্ডার পাইপ লাগাই, যাতে মাথাটা প্যানেলের উপরে থেকে সেগুলোকে সুরক্ষিত রাখে।",
  ),
  "q.earthing": L(
    "Earthing safely sends fault current and lightning into the ground. We make three earth pits — for the D C side, the A C side, and the arrester. Copper earthing lasts the longest.",
    "আর্থিং ফল্টের বিদ্যুৎ আর বাজকে নিরাপদে মাটিতে পাঠিয়ে দেয়। আমরা তিনটে আর্থ পিট করি — ডিসি দিক, এসি দিক, আর বজ্র নিরোধকের জন্য। কপার আর্থিং সবচেয়ে বেশিদিন টেকে।",
  ),

  // ------------------------------------------------------------------ options: building and roof (no upsell here)
  "o.building.stairs": L(
    "Stairs to the roof — perfect, nothing extra.",
    "সিঁড়ি দিয়ে ছাদে ওঠা যায় — খুব ভালো, বাড়তি কিছু লাগবে না।",
  ),
  "o.building.no_stairs": L(
    "No stairs — no problem. We'll lift the material by rope or ladder, with a small labour charge.",
    "সিঁড়ি নেই — কোনো অসুবিধা নেই। দড়ি বা মই দিয়ে মাল তুলে দেব, সামান্য লেবার খরচ লাগবে।",
    "No stairs, no problem. We will lift the material by rope or ladder, with a small labour charge.",
  ),
  "o.roof.RCC": L(
    "R C C roof — great. The panels will stand on a strong G I frame bolted to the roof.",
    "আরসিসি ছাদ — খুব ভালো। প্যানেল বসবে ছাদে বোল্ট করা মজবুত জিআই ফ্রেমের উপর।",
  ),
  "o.roof.TIN_SHED": L(
    "Tin shed — the panels will follow the slope on rails. Just tell me the slope direction.",
    "টিনের চাল — প্যানেল রেলের উপর চালের ঢাল ধরে বসবে। শুধু ঢালের দিকটা বলে দিন।",
  ),

  // ------------------------------------------------------------------ options: panels (by type; no hard upsell)
  "o.panels.perc": L(
    "Mono PERC — proven and reliable. If you'd like more units from the same roof, N type TOPCon panels typically give three to five percent more a year: less loss in summer heat and slower ageing.",
    "মনো পার্ক — পরীক্ষিত, ভরসাযোগ্য। একই ছাদ থেকে আরও বেশি ইউনিট চাইলে এন টাইপ টপকন প্যানেল সাধারণত বছরে তিন থেকে পাঁচ শতাংশ বেশি দেয়: গরমে কম ক্ষতি, আর ধীরে পুরোনো হয়।",
    "Mono perk, proven and reliable. If you would like more units from the same roof, N type top con panels typically give three to five percent more a year: less loss in summer heat and slower ageing.",
  ),
  "o.panels.topcon": L(
    "TOPCon — lovely choice. It loses less power in the heat, ages more slowly, and the back side catches extra light reflected from your roof.",
    "টপকন — খুব সুন্দর পছন্দ। গরমে কম বিদ্যুৎ হারায়, ধীরে পুরোনো হয়, আর পেছনের দিকটা ছাদ থেকে প্রতিফলিত আলো থেকেও বাড়তি বিদ্যুৎ দেয়।",
    "Top con, lovely choice. It loses less power in the heat, ages more slowly, and the back side catches extra light reflected from your roof.",
  ),
  "o.panels.hjt": L(
    "Heterojunction — a premium panel with very low heat loss, great for hot summers.",
    "হেটেরোজাংশন — প্রিমিয়াম প্যানেল, গরমে খুব কম ক্ষতি, গরমকালের জন্য দারুণ।",
  ),
  "o.panels.kit": L(
    "This high watt panel comes with the Reliance kit, so fewer panels give the same power.",
    "এই বেশি ওয়াটের প্যানেলটা রিলায়েন্স কিটের সঙ্গে আসে, তাই কম প্যানেলেই একই বিদ্যুৎ।",
  ),
  "o.panels.any": L(
    "Good choice. Higher watts means more power from the same space.",
    "ভালো পছন্দ। ওয়াট যত বেশি, একই জায়গা থেকে তত বেশি বিদ্যুৎ।",
  ),

  // ------------------------------------------------------------------ options: inverter (by brand)
  "o.inverter.any": L(
    "Good. Do compare the efficiency and the warranty — a premium brand wastes less power every day, for many years.",
    "ঠিক আছে। এফিসিয়েন্সি আর ওয়ারেন্টিটা একবার মিলিয়ে দেখুন — প্রিমিয়াম ব্র্যান্ডে প্রতিদিন কম বিদ্যুৎ নষ্ট হয়, বহু বছর ধরে।",
  ),
  "o.inverter.pvblink": L(
    "PV Blink is our economical option, and it does the job. But since the inverter runs every day for ten years or more, I'd suggest a premium brand like Growatt or Sungrow — higher efficiency, a better app, and a stronger warranty. The difference pays back over time.",
    "পিভি ব্লিঙ্ক আমাদের কম খরচের অপশন, কাজ চলে যাবে। কিন্তু ইনভার্টার তো দশ বছরের বেশি রোজ চলে — তাই আমি বলব গ্রোওয়াট বা সানগ্রোর মতো প্রিমিয়াম ব্র্যান্ড নিন। এফিসিয়েন্সি বেশি, অ্যাপ ভালো, ওয়ারেন্টিও শক্তপোক্ত। বাড়তি টাকাটা সময়ের সঙ্গে উঠে আসে।",
    "P V Blink is our economical option, and it does the job. But since the inverter runs every day for ten years or more, I would suggest a premium brand like Growatt or Sungrow: higher efficiency, a better app, and a stronger warranty. The difference pays back over time.",
  ),
  "o.inverter.microtek": L(
    "Microtek is an Indian brand with wide service. If you can stretch a little, Growatt or Sungrow give higher efficiency and a better monitoring app — more units every single day.",
    "মাইক্রোটেক ভারতীয় ব্র্যান্ড, সার্ভিস সব জায়গায় পাওয়া যায়। একটু বাজেট বাড়াতে পারলে গ্রোওয়াট বা সানগ্রোতে এফিসিয়েন্সি বেশি, অ্যাপও ভালো — রোজ বেশি ইউনিট।",
  ),
  "o.inverter.growatt": L(
    "Growatt — a great choice. One of the most trusted inverters in Indian homes, with a simple app to watch your daily generation.",
    "গ্রোওয়াট — দারুণ পছন্দ। ভারতের বাড়িতে সবচেয়ে ভরসার ইনভার্টারগুলোর একটা, মোবাইল অ্যাপে রোজকার উৎপাদন সহজেই দেখতে পাবেন।",
  ),
  "o.inverter.sungrow": L(
    "Sungrow — excellent. One of the world's largest inverter makers, known for high efficiency and reliability.",
    "সানগ্রো — চমৎকার। পৃথিবীর সবচেয়ে বড় ইনভার্টার নির্মাতাদের একটা, বেশি এফিসিয়েন্সি আর নির্ভরযোগ্যতার জন্য বিখ্যাত।",
    "Sungrow, excellent. One of the worlds largest inverter makers, known for high efficiency and reliability.",
  ),
  "o.inverter.huawei": L(
    "Huawei — top of the range, with very high efficiency and smart monitoring.",
    "হুয়াওয়ে — একদম সেরা মানের, খুব বেশি এফিসিয়েন্সি আর স্মার্ট মনিটরিং।",
  ),
  "o.inverter.solis": L(
    "Solis — a well established brand with good efficiency and app monitoring.",
    "সোলিস — প্রতিষ্ঠিত ব্র্যান্ড, ভালো এফিসিয়েন্সি আর অ্যাপে মনিটরিং।",
  ),
  "o.inverter.reliance": L(
    "This inverter comes matched with the Reliance kit.",
    "এই ইনভার্টারটা রিলায়েন্স কিটের সঙ্গে মিলিয়ে আসে।",
  ),

  // ------------------------------------------------------------------ options: structure, tier, walkway
  "o.structure.lowrise": L(
    "Low rise is the most economical. Just remember, the roof under the panels can't really be used afterwards. If you dry clothes or keep plants up there, the high rise frame is well worth it — you keep your whole roof.",
    "লো রাইজ সবচেয়ে কম খরচের। তবে মনে রাখবেন, প্যানেলের নিচের ছাদটা পরে আর তেমন ব্যবহার করা যাবে না। ছাদে জামাকাপড় শুকান বা গাছ রাখেন তো হাই রাইজ ফ্রেমটাই নিন — পুরো ছাদটা আপনার থাকবে।",
    "Low rise is the most economical. Just remember, the roof under the panels cannot really be used afterwards. If you dry clothes or keep plants up there, the high rise frame is well worth it. You keep your whole roof.",
  ),
  "o.structure.highrise": L(
    "High rise — a smart choice. You can walk under the panels and keep using your roof, and the panels stay clear of shade from the parapet.",
    "হাই রাইজ — বুদ্ধিমানের পছন্দ। প্যানেলের নিচ দিয়ে হাঁটা যাবে, ছাদ ব্যবহার করতে পারবেন, আর প্যারাপেটের ছায়াও প্যানেলে পড়বে না।",
  ),
  "o.structure.tin_rail": L(
    "Rails on the purlins — light, strong, and the standard mount for a tin shed.",
    "পারলিনে রেল — হালকা, মজবুত, টিনের চালের জন্য সাধারণ ব্যবস্থা।",
  ),
  "o.structure.flush": L(
    "Flush mount — the lightest. The panels lie close to the sheet, so they run a little warmer.",
    "ফ্লাশ মাউন্ট — সবচেয়ে হালকা। প্যানেল চালের একদম কাছে থাকে, তাই একটু বেশি গরম হয়।",
  ),
  "o.tier.1": L(
    "Single tier — lower, steadier in wind, and easy to clean.",
    "সিঙ্গেল টায়ার — নিচু, ঝড়ে মজবুত, পরিষ্কার করাও সহজ।",
  ),
  "o.tier.2": L(
    "Double tier — more panels on a shorter roof.",
    "ডাবল টায়ার — ছোট ছাদেও বেশি প্যানেল।",
  ),
  // battery backup (no recorded clip yet: the device reads the caption until one is made with scripts/voice/generate.py)
  "o.battery.none": L(
    "No battery: like every on-grid system, the solar switches off in a power cut for the safety of the line workers. If you get power cuts, a battery keeps your fans and lights on.",
    "ব্যাটারি নেই: যেকোনো অন-গ্রিড সিস্টেমের মতো লোডশেডিংয়ে লাইনের কর্মীদের নিরাপত্তার জন্য সোলার বন্ধ থাকবে। লোডশেডিং হলে ব্যাটারি আপনার পাখা আর আলো চালু রাখবে।",
  ),
  "o.battery.lfp": L(
    "A lithium battery keeps fans, lights, TV and Wi-Fi running in a power cut, and the sun charges it again the next day. We fit a hybrid inverter for it.",
    "লিথিয়াম ব্যাটারি লোডশেডিংয়ে পাখা, আলো, টিভি আর ওয়াই-ফাই চালু রাখে, আর পরের দিন রোদেই আবার চার্জ হয়ে যায়। এর জন্য আমরা হাইব্রিড ইনভার্টার লাগাই।",
  ),
  "o.battery.leadacid": L(
    "A tubular battery costs less. It needs distilled water now and then and a place with fresh air, and it lasts about five years.",
    "টিউবুলার ব্যাটারির দাম কম। মাঝে মাঝে ডিস্টিলড জল দিতে হয় আর হাওয়া চলাচলের জায়গা লাগে; চলে মোটামুটি পাঁচ বছর।",
  ),
  "o.walkway.walkway": L(
    "Wonderful. With the walkway, your panels can be cleaned safely, so they keep giving full power every day.",
    "খুব ভালো করলেন। ওয়াকওয়ে থাকলে প্যানেল নিরাপদে পরিষ্কার করা যাবে, তাই রোজ পুরো বিদ্যুৎ পাবেন।",
  ),
  "o.walkway.none": L(
    "Without a walkway, nobody can step on the sheet, so the panels only get cleaned from a ladder at the edge — and dusty panels lose power. I'd really suggest adding the walkway; it pays for itself.",
    "ওয়াকওয়ে না থাকলে কেউ টিনের উপর পা দিতে পারবে না, প্যানেল শুধু ধার থেকে মই দিয়ে পরিষ্কার হবে — আর ধুলো জমলে বিদ্যুৎ কমে যায়। আমি সত্যিই বলব ওয়াকওয়েটা নিয়ে নিন, খরচটা উঠে আসে।",
    "Without a walkway, nobody can step on the sheet, so the panels only get cleaned from a ladder at the edge, and dusty panels lose power. I would really suggest adding the walkway. It pays for itself.",
  ),

  // ------------------------------------------------------------------ options: hardware, arrester, earthing
  "o.hardware.included": L(
    "G I nuts and bolts are in your price. But honestly, rusty bolts are the first thing to go wrong on a rooftop. Stainless steel never rusts — and with S S you get one year of system insurance free on systems of two lakh rupees or more. It's a small difference for real peace of mind.",
    "জিআই নাট বোল্ট দামের মধ্যে আছে। কিন্তু সত্যি বলতে, ছাদে সবার আগে নষ্ট হয় মরচে ধরা বোল্ট। স্টেইনলেস স্টিলে কখনও মরচে ধরে না — আর এসএস নিলে দুই লক্ষ টাকা বা তার বেশি সিস্টেমে এক বছরের সিস্টেম ইন্স্যুরেন্স ফ্রি। সামান্য খরচে অনেকটা নিশ্চিন্ত।",
    "G I nuts and bolts are in your price. But honestly, rusty bolts are the first thing to go wrong on a rooftop. Stainless steel never rusts. And with S S you get one year of system insurance free on systems of two lakh rupees or more. It is a small difference for real peace of mind.",
  ),
  "o.hardware.ss": L(
    "Great choice! S S nuts and bolts never rust, so your frame stays tight for years — and one year of system insurance is free on systems of two lakh rupees or more.",
    "দারুণ পছন্দ! এসএস নাট বোল্টে কখনও মরচে ধরে না, ফ্রেম বহু বছর শক্ত থাকবে — আর দুই লক্ষ টাকা বা তার বেশি সিস্টেমে এক বছরের সিস্টেম ইন্স্যুরেন্স ফ্রি।",
  ),
  "o.la.std": L(
    "The copper bonded arrester is included and fine for most homes. If your house is tall or in an open area, the E S E arrester protects a much wider area — worth thinking about.",
    "কপার বন্ডেড বজ্র নিরোধক দামের মধ্যে আছে, বেশিরভাগ বাড়ির জন্য ঠিক আছে। তবে বাড়ি উঁচু হলে বা চারপাশ খোলা হলে ইএসই বজ্র নিরোধক অনেক বড় এলাকা রক্ষা করে — একবার ভেবে দেখুন।",
    "The copper bonded arrester is included and fine for most homes. If your house is tall or in an open area, the E S E arrester protects a much wider area. Worth thinking about.",
  ),
  "o.la.brass": L(
    "Brass — a solid head that doesn't corrode, so it lasts longer in rain and humid air.",
    "পিতলের মাথা — ক্ষয় হয় না, তাই বৃষ্টি আর স্যাঁতসেঁতে হাওয়াতেও বেশিদিন টেকে।",
    "Brass, a solid head that does not corrode, so it lasts longer in rain and humid air.",
  ),
  "o.la.ese": L(
    "E S E — the best protection. It meets a lightning strike early and covers a much wider area.",
    "ইএসই — সবচেয়ে ভালো সুরক্ষা। বাজকে আগেভাগেই টেনে নেয়, অনেক বড় এলাকা রক্ষা করে।",
  ),
  "o.la_ext.yes": L(
    "With the extender, the arrester tip stays above your panels, so they stay fully protected.",
    "এক্সটেন্ডার থাকলে বজ্র নিরোধকের মাথা প্যানেলের উপরে থাকবে, প্যানেল পুরোপুরি সুরক্ষিত।",
  ),
  "o.la_ext.no": L(
    "No extender — that's only safe if the stair room is taller than the frame. If you're not sure, I'd keep the extender; lightning doesn't give second chances.",
    "এক্সটেন্ডার নয় — এটা তখনই নিরাপদ, যখন সিঁড়ির ঘর ফ্রেমের চেয়ে উঁচু। নিশ্চিত না হলে এক্সটেন্ডারটা রেখে দিন, বাজ দ্বিতীয় সুযোগ দেয় না।",
    "No extender. That is only safe if the stair room is taller than the frame. If you are not sure, I would keep the extender. Lightning does not give second chances.",
  ),
  "o.earthing.aluminium": L(
    "Aluminium earthing cable is included in your price and does the job. G I strips are sturdier, and copper doesn't corrode in the soil, so it lasts the longest — a smart upgrade for safety.",
    "অ্যালুমিনিয়াম আর্থিং কেবল দামের মধ্যেই আছে, কাজ ঠিকঠাক হয়। জিআই স্ট্রিপ আরও মজবুত, আর কপার মাটিতে ক্ষয় হয় না বলে সবচেয়ে বেশিদিন টেকে — নিরাপত্তার জন্য বুদ্ধিমানের আপগ্রেড।",
    "Aluminium earthing cable is included in your price and does the job. G I strips are sturdier, and copper does not corrode in the soil, so it lasts the longest. A smart upgrade for safety.",
  ),
  "o.earthing.gi": L(
    "G I strip earthing — a good choice. The strips are sturdy and hold up well on the roof and in the soil.",
    "জিআই স্ট্রিপ আর্থিং — ভালো পছন্দ। স্ট্রিপগুলো মজবুত, ছাদে আর মাটিতে দুই জায়গাতেই ভালো টেকে।",
  ),
  "o.earthing.copper": L(
    "Copper earthing — excellent. It carries fault current better and lasts much longer in the soil.",
    "কপার আর্থিং — চমৎকার। ফল্টের বিদ্যুৎ ভালোভাবে নিয়ে যায়, আর মাটিতে অনেক বেশিদিন টেকে।",
  ),

  // ------------------------------------------------------------------ options: cables and boxes
  "o.dc_cable.4": L(
    "Four square millimetre cable is standard. If the inverter is far from the panels, the thicker six square millimetre cable loses less power on the way.",
    "চার বর্গ মিলিমিটার কেবল সাধারণ মাপ। ইনভার্টার প্যানেল থেকে দূরে হলে ছয় বর্গ মিলিমিটারের মোটা কেবলে পথে কম বিদ্যুৎ নষ্ট হয়।",
  ),
  "o.dc_cable.6": L(
    "Six square millimetre — thicker cable, less power lost on the way. Good thinking.",
    "ছয় বর্গ মিলিমিটার — মোটা কেবল, পথে কম বিদ্যুৎ নষ্ট। ভালো ভেবেছেন।",
  ),
  "o.ac_cable.ac_std": L(
    "Copper A C cable to your meter is included. If the cable runs outside or along walls, armoured cable is much safer.",
    "মিটার পর্যন্ত তামার এসি কেবল দামের মধ্যে। কেবল বাইরে বা দেয়াল বেয়ে গেলে আর্মার্ড কেবল অনেক বেশি নিরাপদ।",
  ),
  "o.ac_cable.ac_armoured": L(
    "Armoured cable — a steel layer keeps it safe outdoors and underground.",
    "আর্মার্ড কেবল — স্টিলের আবরণ থাকায় বাইরে আর মাটির নিচেও নিরাপদ।",
  ),
  "o.acdb_dcdb.std": L(
    "Standard boxes with surge protection are included. The premium boxes have branded breakers and stronger surge protection — better safety for your inverter and appliances.",
    "সার্জ প্রোটেকশন সহ সাধারণ বক্স দামের মধ্যে আছে। প্রিমিয়াম বক্সে ব্র্যান্ডেড ব্রেকার আর আরও শক্তিশালী সার্জ প্রোটেকশন — ইনভার্টার আর বাড়ির যন্ত্রপাতির জন্য বেশি সুরক্ষা।",
  ),
  "o.acdb_dcdb.premium": L(
    "Premium boxes — better protection for your inverter and home appliances.",
    "প্রিমিয়াম বক্স — ইনভার্টার আর বাড়ির যন্ত্রপাতির জন্য আরও ভালো সুরক্ষা।",
  ),

  // ------------------------------------------------------------------ upsell reminders (review screen, one per slot
  // still on its basic choice; the review lists them with a one-tap upgrade button)
  "u.intro": L(
    "Before you send it, may I suggest a few upgrades? Most of our customers take these, and they make a real difference over the years.",
    "পাঠানোর আগে কয়েকটা আপগ্রেডের কথা বলি? আমাদের বেশিরভাগ গ্রাহক এগুলো নেন, আর বছরের পর বছর এর তফাতটা বোঝা যায়।",
  ),
  "u.inverter": L(
    "Your inverter is the economical one. A premium brand gives more units every day and a better warranty — please have a look.",
    "আপনার ইনভার্টারটা কম খরচের। প্রিমিয়াম ব্র্যান্ডে রোজ বেশি ইউনিট আর ভালো ওয়ারেন্টি — একবার দেখে নিন।",
  ),
  "u.structure": L(
    "With a high rise frame, you keep using your roof under the panels.",
    "হাই রাইজ ফ্রেম নিলে প্যানেলের নিচের ছাদটাও ব্যবহার করতে পারবেন।",
  ),
  "u.hardware": L(
    "Stainless steel nuts and bolts never rust — and bring free insurance on bigger systems.",
    "স্টেইনলেস স্টিলের নাট বোল্টে কখনও মরচে ধরে না — আর বড় সিস্টেমে ইন্স্যুরেন্স ফ্রি।",
  ),
  "u.walkway": L(
    "A walkway lets your panels be cleaned safely, so they keep giving full power.",
    "ওয়াকওয়ে থাকলে প্যানেল নিরাপদে পরিষ্কার হবে, আর পুরো বিদ্যুৎ পাবেন।",
  ),
  "u.la": L(
    "An E S E arrester protects a much wider area from lightning.",
    "ইএসই বজ্র নিরোধক অনেক বড় এলাকাকে বাজ থেকে রক্ষা করে।",
  ),
  "u.earthing": L(
    "Copper earthing lasts much longer in the soil.",
    "কপার আর্থিং মাটিতে অনেক বেশিদিন টেকে।",
  ),
  "u.dc_cable": L(
    "Thicker six square millimetre cable loses less power on the way.",
    "ছয় বর্গ মিলিমিটারের মোটা কেবলে পথে কম বিদ্যুৎ নষ্ট হয়।",
  ),
  "u.ac_cable": L(
    "Armoured cable is safer outdoors.",
    "আর্মার্ড কেবল বাইরে বেশি নিরাপদ।",
  ),
  "u.acdb_dcdb": L(
    "Premium boxes protect your inverter and appliances better.",
    "প্রিমিয়াম বক্স ইনভার্টার আর যন্ত্রপাতিকে আরও ভালো সুরক্ষা দেয়।",
  ),
};

/** Upsell targets: for each add-on, the basic choice and the upgrade the review suggests. Panels and the building
 *  are left out on purpose (the building is a fact, and panels are not pushed). Inverter is handled by brand.
 *  Cables and ACDB/DCDB are not sold as upgrades (shown as the make we give). */
export const UPSELL: Record<string, { basic: string[]; upgrade: string }> = {
  structure: { basic: ["lowrise"], upgrade: "highrise" },
  hardware: { basic: ["included"], upgrade: "ss" },
  walkway: { basic: ["none"], upgrade: "walkway" },
  la: { basic: ["std"], upgrade: "ese" },
  earthing: { basic: ["gi"], upgrade: "copper" },
};

/** Economy inverter brands, for which the review suggests a premium brand. */
export const ECONOMY_INVERTERS = ["pvblink", "microtek"];

/** "PV Blink" / old family "std" → "pvblink" (the clip names). */
export function inverterVoiceBrand(brandName: string | null | undefined, family?: unknown): string {
  const old: Record<string, string> = { std: "pvblink", premium: "growatt", prem: "growatt", hybrid: "pvblink" };
  const f = String(family ?? "").toLowerCase();
  if (old[f]) return old[f];
  return String(brandName ?? f).toLowerCase().replace(/[^a-z]/g, "");
}

/** The clip for a question step (structure on a sheet roof has its own). */
export function questionKey(step: string, sheetRoof: boolean): string {
  if (step === "structure" && sheetRoof) return "q.structureTin";
  return `q.${step}`;
}

/** The clip for a chosen option. Panels and inverters come from the Library (any brand), so they map by panel
 *  type and inverter family; everything else by its option key. Returns null when there is no clip. */
export function optionKey(slot: string, key: string, spec: Record<string, unknown> = {}, brandName?: string | null): string | null {
  const has = (k: string) => (VOICE_SCRIPTS[k] ? k : null);
  if (slot === "panels") {
    const tech = String(spec.tech ?? "").toLowerCase();
    if (/topcon/.test(tech)) return "o.panels.topcon";
    if (/hjt|hetero/.test(tech)) return "o.panels.hjt";
    if (/perc/.test(tech)) return "o.panels.perc";
    if (/reliance/.test(key)) return "o.panels.kit";
    return "o.panels.any";
  }
  if (slot === "inverter") return has(`o.inverter.${inverterVoiceBrand(brandName, spec.family)}`) ?? "o.inverter.any";
  if (slot === "battery") {
    if (!(Number(spec.kwh ?? 0) > 0) && spec.needsHybrid !== true) return "o.battery.none";
    return String(spec.chem ?? "LFP") === "LFP" ? "o.battery.lfp" : "o.battery.leadacid";
  }
  if (slot === "dc_cable") {
    const sq = Number(spec.sqmm ?? (/6/.test(key) ? 6 : 4));
    return has(`o.dc_cable.${sq >= 6 ? 6 : 4}`);
  }
  return has(`o.${slot}.${key}`);
}

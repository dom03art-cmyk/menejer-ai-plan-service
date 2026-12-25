// Dom Art Decor-ын чатыг сервер өөрөө шалгаж хариулна (Facebook webhook ирэхгүй байгаа тул).
// DOMART_POLL = off (анхдагч) | test (зөвхөн DOMART_TEST_CODE бичсэн чат) | live (бүх чат)
// Хариулах нөхцөл: чатын хамгийн сүүлийн мессеж хэрэглэгчийнх, шинэ, өмнө нь боловсруулаагүй байх.
const PAGE = process.env.DOMART_PAGE_ID || "712506738871073";
const GRAPH = "https://graph.facebook.com/v21.0";
const mode = () => { const m = String(process.env.DOMART_POLL || "off").toLowerCase(); return m === "live" || m === "test" ? m : "off"; };
const EVERY = () => Math.max(15, Number(process.env.DOMART_POLL_SEC) || 25) * 1000;
const QUIET_MS = 8000;             // хэрэглэгч бичиж дуустал хүлээнэ
const FRESH_MS = 30 * 60e3;        // үүнээс хуучин мессежид хариулахгүй
const HUMAN_MS = 15 * 60e3;        // эзэн/Grok саяхан гараар бичсэн бол...
const HUMAN_WAIT_MS = 0;           // админыг хүлээхгүй, шууд хариулна (эзний шийдвэр)
const MEDIA_MS = 24 * 3600e3;      // зөвхөн сүүлийн 24 цагт илгээсэн зургийг "саяхан илгээсэн" гэж үзнэ
const MAX_TRY = 3;
const FIELDS = "id,updated_time,participants,messages.limit(24){id,created_time,from,message,sticker,attachments{mime_type,image_data}}";

async function graph(pathq) {
  const r = await fetch(`${GRAPH}/${pathq}${pathq.includes("?") ? "&" : "?"}access_token=${process.env.DOMART_PAGE_TOKEN}`, { signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) { const e = j.error || {}; const err = new Error(`${e.type || "HTTP"} ${e.code || r.status}/${e.error_subcode || "-"}: ${e.message || "алдаа"}`); err.code = e.code; throw err; }
  return j;
}

const NOTE = /^(\[ТУРШИЛТ\]\s*)?🌙 Dom Art —/u;
// Graph-ийн чатыг энгийн бүтэц рүү: хуучнаас шинэ рүү
function parseThread(c) {
  const user = ((c.participants && c.participants.data) || []).find((p) => String(p.id) !== PAGE);
  const msgs = ((c.messages && c.messages.data) || []).map((m) => {
    const att = (m.attachments && m.attachments.data) || [];
    return { id: m.id, at: Date.parse(m.created_time), page: String((m.from || {}).id) === PAGE, text: String(m.message || "").trim(), sticker: !!m.sticker,
      images: m.sticker ? [] : att.filter((a) => a.image_data && a.image_data.url).map((a) => a.image_data.url), files: att.length };
  }).filter((m) => !(m.page && NOTE.test(m.text))).sort((a, b) => a.at - b.at); // эзэнд явуулсан мэдэгдлийг ярианд тооцохгүй
  return { id: c.id, psid: user ? String(user.id) : "", name: user ? user.name || "" : "", msgs };
}
const lineOf = (m) => [m.text, m.files ? "[зураг/бичлэг]" : ""].filter(Boolean).join(" ") || (m.sticker ? "[стикер]" : "");

// Энэ чатад одоо хариулах уу? {go:false, why} эсвэл {go:true, incoming, last, hist}
function decide(t, s, now, md, code) {
  const last = t.msgs[t.msgs.length - 1];
  if (!t.psid || !last) return { go: false, why: "хоосон" };
  if (md === "test" && !(code && t.msgs.some((m) => !m.page && m.text.toLowerCase().includes(code.toLowerCase()))) && !(s && s.test)) return { go: false, why: "туршилтын чат биш" };
  if (last.page) return { go: false, why: "хариулсан" };
  if (now - last.at > FRESH_MS) return { go: false, why: "хуучин" };
  if (now - last.at < QUIET_MS) return { go: false, why: "бичиж байна" };
  if (s && s.paused) return { go: false, why: "зогсоосон" };
  let i = t.msgs.length; while (i > 0 && !t.msgs[i - 1].page) i--;
  const fresh = t.msgs.slice(i), lastPage = i > 0 ? t.msgs[i - 1] : null;
  const human = lastPage && !((s && s.botMids) || []).includes(lastPage.id);
  if (md === "live" && human && last.at - lastPage.at < HUMAN_MS && now - last.at < HUMAN_WAIT_MS) return { go: false, why: "хүн хариулж байна" };
  const incoming = { texts: fresh.map((m) => m.text).filter(Boolean), images: fresh.flatMap((m) => m.images) };
  if (!incoming.texts.length && !incoming.images.length) return { go: false, why: "стикер" };
  return { go: true, last, incoming, hist: t.msgs.slice(0, i).map((m) => ({ r: m.page ? "a" : "u", t: m.page ? noPay(adminize(lineOf(m))) : lineOf(m) })).filter((h) => h.t), pageMedia: t.msgs.filter((m) => m.page && now - m.at < MEDIA_MS && !((s && s.botMids) || []).includes(m.id)).reduce((n, m) => n + m.files, 0) };
}

// "Захиалах бол утас, хаягаа бичээрэй" гэдгийг дараалсан хоёр хариунд давтахгүй
const CTA = /\s*Захиалах бол[^.!?\n]*бичээрэй[^\p{L}\n]*$/iu;
function trimCta(reply, hist) {
  reply = reply.replace(/\s*\[[^\]\n]*(зураг|бичлэг|стикер|данс)[^\]\n]*\]/giu, "").trim(); // дотоод тэмдэглэгээ хэрэглэгчид харагдахгүй
  const prev = [...(hist || [])].reverse().find((h) => h.r === "a" && !/^\[зураг/.test(h.t));
  if (!prev || !/Захиалах бол[^.!?\n]*бичээрэй/i.test(prev.t)) return reply;
  return reply.replace(CTA, "").trim() || reply;
}

// "эзэн" гэдэг үгийг хэрэглэгчид хэзээ ч харуулахгүй → "админ"
const FORMS = [["эзэнтэй", "админтай"], ["эзэнд", "админд"], ["эзнээс", "админаас"], ["эзнээр", "админаар"], ["эзний", "админы"], ["эзнийг", "админыг"], ["эзэн", "админ"], ["холбогдох хүн", "админ"]];
function adminize(t) {
  for (const [a, b] of FORMS) t = t.replace(new RegExp(`(?<!\\p{L})${a}(?!\\p{L})`, "giu"), (m) => (m[0] === m[0].toUpperCase() ? b[0].toUpperCase() + b.slice(1) : b));
  return t;
}
// Админ руу шилжүүлэхэд утас нь мэдэгдээгүй, хариунд асуугаагүй бол утас асуусан мөр нэмнэ (дараалж давтахгүй)
function askPhone(reply, out, order, hist) {
  const o = { ...(order || {}), ...(out.order || {}) };
  if (!reply || !out.need_owner || out.send_bank === true || o.phone || o.phone2 || (order || {}).phone || /утас|дугаар/i.test(reply)) return reply;
  const prev = [...(hist || [])].reverse().find((h) => h.r === "a");
  if (prev && /утасны дугаараа/i.test(prev.t)) return reply;
  return `${reply}\nАдмин тантай эргээд холбогдоно, утасны дугаараа үлдээгээрэй 🙏`;
}

// Том сарны бүх асуултад өгөх тогтсон хариу (эзний баталсан текст)
const BIG_TEXT = "Захиалгаар том хэмжээтэй хийлгэх бол утасны дугаараа үлдээнэ үү. Эсвэл 99994691 дугаараас тодруулж асуугаарай 🙏";

// Үйлчилгээний газрын хаягт байр, тоот шаардахгүй
const PLACE = /дэлгүүр|супермаркет|номин|маркет|салон|ресторан|кафе|зоогийн|оффис|албан|худалдаа|плаза|plaza|tower|тауэр|цамхаг|молл|mall|эмнэлэг|эмийн сан|сургууль|цэцэрлэг|банк|буудал|төв(?!\p{L}*\s*аймаг)|компани|фитнес/iu;
const REMIND_MS = 2 * 3600e3;
const remindText = (miss) => `Сайн байна уу 🌙 Захиалгыг тань бүртгэхэд ${miss.join(", ")} дутуу байна. Бичээд илгээвэл хүргэлтэд оруулъя 🙏`;
const remindAt = (now) => now + REMIND_MS; // 24/7
// "Бараагаа хүлээж аваад төлнө" гэдгийг хэрэглэгчид бичихгүй (эзний шийдвэр)
const PAY = /[, \t]*(?:бөгөөд|ба|мөн)?\s*(?:та\s+)?(?:бараагаа|барааг)?\s*хүлээж\s+(?:авч|аваад|авахдаа)\s*(?:л\s+)?төл\p{L}*(?:\s+(?:шүү|болно))?/giu;
const noPay = (t) => String(t).replace(PAY, "").replace(/(^|\n)[ \t.,]+/g, "$1").replace(/[ \t]+([.,!])/g, "$1").replace(/([.!?])\s*[.,]+/g, "$1").trim();
const DOOR = /тоот|(?<!\d)\d{1,4}[а-яa-z]?\s*[-–]\s*\d{1,4}(?![\d-])/iu;
// Хотхон, хорооллын нэр бичсэн үү: "River Garden 116-12 тоот", "Happy Residence 879-607"
const named = (a) => !/гудамж|хашаа/iu.test(a) && !PLACE.test(a) && String(a).replace(/(?<!\p{L})(дүүрэг|хороо\p{L}*|байр\p{L}*|орц\p{L}*|давхар\p{L}*|тоот\p{L}*|код\p{L}*|тодорхойгүй|дугаар|блок|бзд|сбд|худ|схд|бгд|чд|нд|р|ын|ийн|ны)(?!\p{L})/giu, " ").match(/\p{L}{3,}/u) !== null;
function missing(o) {
  const m = [], ph = [o.phone, o.phone2].some((p) => /^\d{8}$/.test(String(p || "").replace(/^\+?976/, "").replace(/\D/g, "")));
  if (!String(o.region || "").trim()) {
    if (!/\p{L}{2}|\d/u.test(String(o.address || ""))) m.push(String(o.district || "").trim() ? "хороо, байр, орц, давхар, тоот" : "дүүрэг, хороо, байр, орц, давхар, тоот");
    else if (named(o.address)) { if (!DOOR.test(o.address)) m.push("байр, тоот"); } // хотхоны нэр + тоот хангалттай, байршлыг Sell Bot олно
    else if (!PLACE.test(o.address)) {
      if (!/байр|гудамж|хашаа/iu.test(o.address)) m.push("байр");
      if (!String(o.district || "").trim() && !/хотхон|хороолол/iu.test(o.address)) m.push("дүүрэг");
      if (!/хороо(?!л)/iu.test(o.address)) m.push("хороо");
      if (!/орц|гудамж|хашаа/iu.test(o.address)) m.push("орц");
      if (!DOOR.test(o.address)) m.push("тоот");
    }
  }
  if (!ph) m.push("8 оронтой утасны дугаар");
  return m;
}
const BANK_YES = "Дансны мэдээллийг доор илгээлээ 🙏", BANK_LATER = "Дансны мэдээллийг удахгүй илгээнэ 🙏";
const asksBank = (t) => /(?<!\p{L})(данс|dans)/iu.test(String(t || "")) && !/(шилжүүлсэн|шилжүүлчихсэн|хийсэн|хийчихсэн|орсон|shiljuulsen|hiisen|orson)/iu.test(String(t || ""));
const LEAD_TEXT = "Баярлалаа 🙏 Админ тантай утсаар эргээд холбогдоно.";
const SIZE_TEXT = "Манайх зөвхөн 60×60 см хэмжээтэй үйлдвэрлэдэг 🙏";

// Шинэ мессежийн ҮГЭЭР хэмжээний асуултыг ялгана (өмнөх ярианаас болж AI андуурахаас сэргийлнэ): "big" | "size" | ""
function sizeKind(text) {
  const t = String(text || "").toLowerCase(), cm = [];
  for (const m of t.matchAll(/(?<![\d.,])(\d{2,3})\s*[*x×х]\s*(\d{2,3})(?!\d)/gu)) cm.push(Math.max(+m[1], +m[2]));
  for (const m of t.matchAll(/(?<![\d.,])(\d{2,3})\s*(?:см|cm|sm)(?!\p{L})/gu)) cm.push(+m[1]);
  for (const m of t.matchAll(/(?<![\d.,])(\d(?:[.,]\d{1,2})?)\s*(?:м|m|метр\p{L}*|metr\p{L}*|meter\p{L}*)(?!\p{L})/gu)) cm.push(parseFloat(m[1].replace(",", ".")) * 100);
  const other = cm.filter((n) => n !== 60);
  if (other.length) return Math.max(...other) >= 150 ? "big" : "size";
  if (/(?<!\p{L})(том|tom)(?!\p{L}*(ъё|yo))/u.test(t)) return "big";
  if (/(?<!\p{L})(өөр|өөх|oor|uur|ondoo|öör)\s+(хэ|he|khe)\p{L}*[мжmj]/u.test(t)) return "size";
  return "";
}
function fixSize(out, text) {
  // Захиалгын мэдээлэл (утас, хаяг) бичсэн мессежийг хэмжээний асуулт гэж үзэхгүй
  if (out.order_complete || /(?<!\d)\d{4}[\s-]?\d{4}(?!\d)|хороо|байр\s*\d|\d\s*(-?р)?\s*байр|тоот|орц|дүүрэг|horoo|toot/iu.test(String(text || ""))) return out;
  const k = sizeKind(text);
  if (k === "size") {
    if (out.big_inquiry === true || !/60\s*[×x*х]\s*60/iu.test(String(out.reply || ""))) out.size_inquiry = true;
    out.big_inquiry = false;
  } else if (k === "big" && out.size_inquiry === true) { out.big_inquiry = true; out.size_inquiry = false; }
  return out;
}

// D: index.js-ийн дотоод функцууд (турших үед хуурамчаар солино)
function make(D) {
  const tries = new Map();
  async function one(t, md, now = Date.now()) {
    if (md === "live" && D.owner && t.psid === D.owner()) return "эзний чат"; // мэдэгдэл ирдэг чатад бот хариулахгүй
    let s = (await D.getS(t.psid)) || D.newState();
    if (md === "live" && s.test) s = D.newState(); // туршилтын төлөвийг жинхэнэ горимд авч явахгүй
    const code = process.env.DOMART_TEST_CODE || "";
    const d = decide(t, s, now, md, code);
    if (!d.go) return d.why;
    if (!(await D.lock(d.last.id))) return "боловсруулсан";
    const again = async (why) => { await D.unlock(d.last.id); return why; };
    s.hist = d.hist; if (md === "test") s.test = true;
    if (d.pageMedia >= 2) s.sent.real = true;

    let out;
    try { out = await D.ask(s, t.name, d.incoming); }
    catch (e) {
      const n = (tries.get(d.last.id) || 0) + 1; tries.set(d.last.id, n);
      console.warn(`[domart-poll] AI алдаа (${n}/${MAX_TRY}):`, e.message);
      if (n < MAX_TRY) return again("дахин оролдоно");
      tries.delete(d.last.id); await D.notify(`🌙 Dom Art — бот хариулж чадсангүй. ${t.name || "Хэрэглэгч"}-ийн чатад та өөрөө хариулна уу.`); return "AI алдаа";
    }
    tries.delete(d.last.id);

    // AI бодож байх зуур хүн хариулсан эсвэл хэрэглэгч нэмж бичсэн бол илгээхгүй
    const cur = parseThread(await D.graph(`${t.id}?fields=${encodeURIComponent(FIELDS)}`).catch(() => ({ messages: { data: [] } })));
    const nl = cur.msgs[cur.msgs.length - 1];
    if (!nl) return again("дахин шалгаж чадсангүй");
    if (nl.id !== d.last.id) return nl.page ? "хүн түрүүлж хариулсан" : again("нэмж бичсэн");

    const said = d.incoming.texts.join("\n");
    fixSize(out, said);
    // Өмнөх ярианы том сарны сэдвээр дахин мэдэгдэхгүй
    if (sizeKind(said) !== "big" && !out.big_lead) {
      const old = /(том\s+сар|том\s+хэмж|\d\s*метр)/iu;
      if (out.need_owner && old.test(String(out.owner_note || ""))) out.need_owner = false;
      if (out.order && old.test(String(out.order.notes || ""))) out.order.notes = "";
    }
    if (out.size_inquiry === true && out.big_inquiry !== true) { out.reply = SIZE_TEXT + (/утас|дугаар|utas|dugaar/i.test(said) ? "\nУтас: 99994691" : ""); if (Array.isArray(out.media)) out.media = out.media.filter((k) => k !== "big"); out.need_owner = false; out.send_bank = false; out.order_complete = false; }
    // Том сарны захиалгыг чатаар авахгүй: утас үлдээвэл админд дамжуулна
    if (out.big_lead === true) {
      const ph = (said.match(/(?<!\d)(\d{4})[\s-]?(\d{4})(?!\d)/) || []).slice(1).join("") || (out.order || {}).phone || (s.order || {}).phone;
      if (ph) out.order = { ...(out.order || {}), phone: ph }; else { out.big_lead = false; out.big_inquiry = true; } // утас үлдээгээгүй бол асууна
    }
    if (out.big_lead === true) { out.reply = LEAD_TEXT; out.need_owner = true; out.big_inquiry = false; out.send_bank = false; out.order_complete = false; }
    else if (/том\s+(сар|хэмж)/i.test(String(out.reply || "")) && !/60\s*[×x*х]\s*60/iu.test(String(out.reply || ""))) out.big_inquiry = true;
    if (out.big_inquiry === true) { out.reply = BIG_TEXT; out.need_owner = false; out.send_bank = false; out.order_complete = false; }
    // Өмнө захиалсан хүний дараагийн шинэ захиалга: хаяг, утас үлдэнэ, бусад нь шинэ
    if (s.saved && out.new_order === true && out.order_complete) {
      const o = s.order || {}; s.saved = false; s.reminded = false; s.orderNo = 0;
      s.order = { ...o, qty: 1, color: "", notes: "", missing: "", locate: "", prepay: false };
    }
    // Хаяг, утас дутуу бол захиалга бүртгэхгүй
    if (out.order_complete) {
      const miss = missing({ ...(s.order || {}), ...Object.fromEntries(Object.entries(out.order || {}).filter(([, v]) => v !== "" && v != null)) });
      if (!miss.length && !s.saved && D.confirm) out.reply = D.confirm({ ...(s.order || {}), ...Object.fromEntries(Object.entries(out.order || {}).filter(([, v]) => v !== "" && v != null)) }, out);
      if (miss.length) { out.order_complete = false; if (!s.saved) out.reply = `Захиалгыг тань бүртгэхийн тулд ${miss.join(", ")} хэрэгтэй байна 🙏 Бичээд илгээгээрэй.`; }
    }
    // Данс хүссэн хүнд шууд өгнө (том сараас бусад). AI мартсан ч код илгээнэ
    if (asksBank(said) && !out.big_inquiry && !out.big_lead && out.send_bank !== true) {
      out.send_bank = true; out.reply = (out.order_complete && !s.saved ? out.reply + "\n\n" : "") + ((process.env.DOMART_BANK_INFO || "").trim() ? BANK_YES : BANK_LATER);
    }
    if (out.send_bank === true && !(process.env.DOMART_BANK_INFO || "").trim()) out.need_owner = true; // данс тохируулаагүй бол админ өөрөө илгээнэ
    if (typeof out.reply === "string") out.reply = out.reply.replace(/хүргэгчид бэлнээр төлнө/giu, "хүргэгчийн өгсөн дансаар төлнө").replace(/бэлнээр төлнө/giu, "дансаар төлнө");
    const reply = askPhone(noPay(adminize(trimCta(String(out.reply || "").trim(), d.hist))), out, s.order, d.hist);
    s.botMids = s.botMids || [];
    if (reply) {
      const mid = await D.send(t.psid, { text: reply.slice(0, 1990) });
      if (!mid) { await D.notify(`🌙 Dom Art — ${t.name || "хэрэглэгч"}-д хариу илгээж чадсангүй. Та өөрөө хариулна уу.`); return "илгээж чадсангүй"; }
      if (typeof mid === "string") s.botMids.push(mid);
    }
    for (const [k, type, url] of D.media(out.media)) {
      if (s.sent[k] === true && out.resend !== true) continue;
      const mid = await D.send(t.psid, { attachment: { type, payload: { url, is_reusable: true } } });
      if (typeof mid === "string") s.botMids.push(mid);
    }
    for (const k of Array.isArray(out.media) ? out.media : []) s.sent[k] = true;
    s.botMids = s.botMids.slice(-40);
    await D.apply(s, out, { psid: t.psid, name: t.name, line: d.incoming.texts.join("\n") || "[зураг]", test: md === "test" });
    // Хаягаа дутуу илгээсэн хүнд 2 цагийн дараа нэг удаа сануулна
    if (D.remind) {
      const o = s.order || {}, begun = o.phone || o.phone2 || o.district || o.address || o.region;
      const bigOnly = out.big_inquiry || out.big_lead; if (out.big_lead) s.big = true; else if (begun && (o.address || o.district || o.region)) s.big = false;
      if (begun && !bigOnly && !s.big && !s.saved && !s.reminded && s.stage !== "closed" && missing(o).length) await D.remind.set(t.psid, t.id, remindAt(now));
      else await D.remind.del(t.psid);
    }
    await D.setS(t.psid, s);
    return "хариулсан ✓";
  }

  async function remindOne(psid, tid, md, now = Date.now()) {
    const s = await D.getS(psid);
    if (!s || s.saved || s.reminded || s.paused || (md === "test" && !s.test) || (md === "live" && s.test)) return "сануулах шаардлагагүй";
    const miss = missing(s.order || {}); if (!miss.length) return "сануулах шаардлагагүй";
    const t = parseThread(await D.graph(`${tid}?fields=${encodeURIComponent(FIELDS)}`)), last = t.msgs[t.msgs.length - 1], user = [...t.msgs].reverse().find((m) => !m.page);
    if (!last || !last.page || !user) return "хэрэглэгч бичсэн";
    if (!(s.botMids || []).includes(last.id)) return "хүн хариулсан"; // админ, Grok өөрөө ярьж байвал оролцохгүй
    if (now - user.at > 23.5 * 3600e3) return "24 цаг өнгөрсөн";
    s.reminded = true; await D.setS(psid, s);
    const mid = await D.send(psid, { text: remindText(miss) });
    if (typeof mid === "string") { s.botMids = [...(s.botMids || []), mid].slice(-40); await D.setS(psid, s); }
    return mid ? "сануулсан ✓" : "сануулга илгээж чадсангүй";
  }

  let running = false, okLogged = false, pauseUntil = 0, lastErr = "";
  async function tick() {
    const md = mode();
    if (md === "off" || running || !process.env.DOMART_PAGE_TOKEN || Date.now() < pauseUntil) return;
    running = true;
    try {
      const j = await D.graph(`me/conversations?platform=messenger&limit=10&fields=${encodeURIComponent(FIELDS)}`);
      const threads = (j.data || []).map(parseThread);
      if (!okLogged) { okLogged = true; lastErr = ""; console.log(`[domart-poll] чат уншиж байна: ${threads.length} чат, горим=${md}`); }
      for (const t of threads) {
        const r = await one(t, md).catch((e) => `алдаа: ${e.message}`);
        if (/✓|алдаа|чадсангүй|түрүүлж/.test(r)) console.log("[domart-poll]", t.psid.slice(-4), r);
      }
      if (D.remind) for (const [psid, tid] of await D.remind.due(Date.now())) console.log("[domart-poll]", psid.slice(-4), await remindOne(psid, tid, md).catch((e) => `сануулга алдаа: ${e.message}`));
    } catch (e) {
      okLogged = false; if (e.message !== lastErr) { lastErr = e.message; console.warn("[domart-poll] чат уншиж чадсангүй —", e.message); }
      pauseUntil = Date.now() + 5 * 60e3;
    } finally { running = false; }
  }
  function start() {
    if (mode() === "off") return;
    console.log(`[domart-poll] эхэллээ, горим=${mode()}, ${EVERY() / 1000} сек тутам`);
    setInterval(tick, EVERY()).unref(); setTimeout(tick, 5000).unref();
  }
  return { start, tick, one, remindOne };
}
module.exports = { named, noPay, remindAt, remindText, missing, BANK_YES, BANK_LATER, LEAD_TEXT, sizeKind, BIG_TEXT, SIZE_TEXT, trimCta, adminize, askPhone, make, mode, parseThread, decide, graph, PAGE };

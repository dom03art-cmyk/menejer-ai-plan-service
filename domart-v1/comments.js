// Dom Art Decor-ын комментод: лайк + товч хариу + чатаар захиалгын мэдээлэл цуглуулж эхэлнэ. Цааш яриаг poll.js үргэлжлүүлнэ.
// DOMART_COMMENTS = off (анхдагч) | test (зөвхөн эзэн эсвэл DOMART_TEST_CODE бичсэн коммент) | live
const { PAGE } = require("./poll");
const mode = () => { const m = String(process.env.DOMART_COMMENTS || "off").toLowerCase(); return m === "live" || m === "test" ? m : "off"; };
const FRESH_MS = 60 * 60e3, EVERY_MS = 60e3;
const FIELDS = "id,comments.limit(25).order(reverse_chronological).filter(stream){id,message,created_time,from,comments.limit(10){from}}";
const phoneOf = (t) => ((String(t || "").match(/(?<!\d)(\d{4})[\s-]?(\d{4})(?!\d)/) || []).slice(1).join(""));

// order | question | complaint | other
function kind(text) {
  const t = String(text || "").toLowerCase();
  if (/луйвар|хуурамч|залилан|гомдол|эвдэр|ирээгүй|ирэхгүй|буцаа|mundag bish|luivar|zalilan|ireegui/iu.test(t)) return "complaint";
  if (phoneOf(t) || /захиал|авъя|авья|авна|авмаар|авии|zahial|zaxial|avya|avi?y|avna|avmaar/iu.test(t)) return "order";
  if ((t.match(/\p{L}/gu) || []).length >= 2) return "question";
  return "other";
}
const PUBLIC = { order: "Захиалгыг хүлээн авлаа 🌙 Чатаар мэдээллээ үлдээгээрэй 🙏", question: "Чатаар мэдээлэл илгээлээ 🌙", failed: "Манай пэйж рүү чатаар бичээрэй, мэдээлэл өгье 🙏" };
function privateText(k, phone) {
  if (k === "order") return `Сайн байна уу 🌙 Захиалгыг тань хүлээн авлаа. MOON DECOR 60×60 см, 150 000₮, УБ-д хүргэлт үнэгүй.\n\nХүргэлтэд оруулахын тулд ${phone ? "" : "утасны дугаар, "}дүүрэг, хороо, байр/хотхон, орц, давхар, тоотоо бичээрэй 🙏`;
  return "Сайн байна уу 🌙 MOON DECOR сарны ханын чимэглэл 60×60 см, гэрэлтдэг, Монголд үйлдвэрлэсэн. Үнэ 150 000₮, УБ-д хүргэлт үнэгүй.\n\nТанд ямар мэдээлэл хэрэгтэй вэ? Захиалах бол утас, хаягаа бичээрэй 🙏";
}

function make(D) {
  async function one(c, md, now = Date.now()) {
    const from = String((c.from || {}).id || ""), text = String(c.message || "");
    if (from === PAGE) return "пэйж";
    if (now - Date.parse(c.created_time) > FRESH_MS) return "хуучин";
    const code = process.env.DOMART_TEST_CODE || "";
    if (md === "test" && from !== D.owner() && !(code && text.toLowerCase().includes(code.toLowerCase()))) return "туршилтын коммент биш";
    if (((c.comments || {}).data || []).some((r) => String((r.from || {}).id) === PAGE)) return "хариулсан";
    const k = kind(text);
    if (!(await D.lock("c:" + c.id))) return "боловсруулсан";
    if (k === "other") { await D.post(`${c.id}/likes`, {}).catch(() => 0); return "лайк ✓"; }
    if (k === "complaint") { await D.notify(`${md === "test" ? "[ТУРШИЛТ] " : ""}🌙 Dom Art — комментод гомдол байж магадгүй, та өөрөө хариулна уу.\n${(c.from || {}).name || ""}: ${text.slice(0, 300)}`); return "гомдол → админ ✓"; }
    const phone = phoneOf(text), errs = [];
    // 1) чат (Facebook нэг комментод нэг л удаа зөвшөөрдөг)
    const r = await D.post("me/messages", { recipient: { comment_id: c.id }, message: { text: privateText(k, phone) } }).catch((e) => { errs.push("чат: " + e.message); return null; });
    if (r && r.recipient_id) {
      const psid = String(r.recipient_id), s = (await D.getS(psid)) || D.newState();
      if (md === "test") s.test = true;
      if (phone && !s.saved) s.order = { ...s.order, phone };
      s.source = "comment"; s.botMids = [...(s.botMids || []), r.message_id].filter(Boolean).slice(-40);
      await D.setS(psid, s);
    }
    // 2) лайк, 3) нийтэд харагдах хариу
    await D.post(`${c.id}/likes`, {}).catch((e) => errs.push("лайк: " + e.message));
    await D.post(`${c.id}/comments`, { message: r ? PUBLIC[k] : PUBLIC.failed }).catch((e) => errs.push("хариу: " + e.message));
    if (errs.length) console.warn("[domart-comment]", errs.join(" | "));
    if (!r) await D.notify(`🌙 Dom Art — ${(c.from || {}).name || "коммент бичсэн хүн"}-д чат илгээж чадсангүй. Коммент: ${text.slice(0, 200)}`);
    return errs.length ? "хэсэгчлэн" : "хариулсан ✓";
  }
  let running = false, ok = false, until = 0, lastErr = "";
  async function tick() {
    const md = mode();
    if (md === "off" || running || !process.env.DOMART_PAGE_TOKEN || Date.now() < until) return;
    running = true;
    try {
      const j = await D.graph(`me/feed?limit=15&fields=${encodeURIComponent(FIELDS)}`);
      const list = (j.data || []).flatMap((p) => ((p.comments || {}).data || []));
      if (!ok) { ok = true; lastErr = ""; console.log(`[domart-comment] коммент уншиж байна: ${(j.data || []).length} пост, ${list.length} коммент, горим=${md}`); }
      for (const c of list) { const r = await one(c, md).catch((e) => `алдаа: ${e.message}`); if (/✓|алдаа|хэсэгчлэн/.test(r)) console.log("[domart-comment]", String(c.id).slice(-5), r); }
    } catch (e) {
      ok = false; until = Date.now() + 10 * 60e3;
      if (e.message !== lastErr) { lastErr = e.message; console.warn("[domart-comment] коммент уншиж чадсангүй —", e.message); }
    } finally { running = false; }
  }
  function start() { if (mode() === "off") return; console.log(`[domart-comment] эхэллээ, горим=${mode()}`); setInterval(tick, EVERY_MS).unref(); setTimeout(tick, 9000).unref(); }
  return { one, tick, start };
}
module.exports = { make, mode, kind, phoneOf, PUBLIC, privateText };

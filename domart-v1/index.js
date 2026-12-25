// Dom Art Decor-ын Messenger ятгах бот (Менежер AI-аас бүрэн тусдаа).
// Make: Dom Art Decor пэйжийн мессежийг POST /domart/chat руу дамжуулна → {reply, m1_type, m1_url, ...} хариуг Make өөрөө илгээнэ.
// Захиалга: Redis-д хадгалагдана. Grok өдөр бүр GET /domart/orders?k=... -ээс уншина.
// Энэ модуль plan-v2/org-v1-ийн төлөв, Redis түлхүүр, Facebook токенд хүрэхгүй (зөвхөн "domart:" түлхүүр).
const express = require("express");
const path = require("path");
const { SYSTEM, CUTOFF } = require("./prompt");
const POLL = require("./poll");
const router = express.Router();

const MODEL = () => process.env.DOMART_MODEL || process.env.CLAUDE_WRITER_MODEL || "claude-sonnet-5";
const DEBOUNCE_MS = Number(process.env.DOMART_DEBOUNCE_MS || 5000);
const BASE = () => (process.env.PUBLIC_BASE_URL || "https://menejer-ai-plan-service.onrender.com").replace(/\/$/, "");
const MEDIA = { real: [["image", "moon1.jpg"], ["image", "moon2.jpg"], ["video", "moon.mp4"]], hanger: [["image", "hanger.jpg"]], big: [["image", "big1.jpg"], ["image", "big2.jpg"], ["image", "big3.jpg"]] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- хадгалалт (Redis эсвэл санах ой) ----
let ready = null;
const mem = new Map(), TTL = 30 * 86400;
function client() {
  if (!process.env.REDIS_URL) return Promise.resolve(null);
  if (!ready) {
    const { createClient } = require("redis");
    const c = createClient({ url: process.env.REDIS_URL, socket: { connectTimeout: 10000, reconnectStrategy: (n) => Math.min(n * 500, 5000) } });
    c.on("error", (e) => console.warn("[domart]", e.message));
    ready = c.connect().then(() => c).catch((e) => { console.warn("[domart] Redis алга:", e.message); ready = null; return null; });
  }
  return ready;
}
async function getS(psid) { const c = await client(); const k = `domart:s:${psid}`; if (c) { const v = await c.get(k); return v ? JSON.parse(v) : null; } return mem.get(k) || null; }
async function setS(psid, s) { const c = await client(); const k = `domart:s:${psid}`; if (c) await c.set(k, JSON.stringify(s), { EX: TTL }); else mem.set(k, s); }
async function pushOrder(o) {
  const c = await client();
  if (c) { await c.lPush("domart:orders", JSON.stringify(o)); await c.lTrim("domart:orders", 0, 499); return; }
  const a = mem.get("domart:orders") || []; a.unshift(o); mem.set("domart:orders", a.slice(0, 500));
}
async function listOrders() { const c = await client(); if (c) return (await c.lRange("domart:orders", 0, 499)).map((x) => JSON.parse(x)); return mem.get("domart:orders") || []; }
async function nextNo() { const c = await client(); if (c) return c.incr("domart:orderno"); const n = (mem.get("domart:orderno") || 0) + 1; mem.set("domart:orderno", n); return n; }

// ---- цаг (Улаанбаатар, UTC+8) ----
function ubNow(d = new Date()) { const u = new Date(d.getTime() + 8 * 3600e3); return u; }
function ubStr(d = new Date()) { const u = ubNow(d); return u.toISOString().slice(0, 16).replace("T", " "); }
function beforeCutoff(d = new Date()) { const u = ubNow(d); const [h, m] = CUTOFF.split(":").map(Number); return u.getUTCHours() * 60 + u.getUTCMinutes() < h * 60 + (m || 0); }

// Booklo өдөр бүр хүргэнэ, зөвхөн эдгээр өдөр амарна (сар/өдөр)
const DAYS_OFF = (process.env.DOMART_DAYS_OFF || "1/1,1/2").split(",").map((x) => x.trim());
function delivery(d = new Date()) {
  let n = beforeCutoff(d) ? 0 : 1, u;
  for (;; n++) { u = ubNow(new Date(d.getTime() + n * 86400e3)); if (!DAYS_OFF.includes(`${u.getUTCMonth() + 1}/${u.getUTCDate()}`)) break; }
  const m = u.getUTCMonth() + 1, day = u.getUTCDate();
  return { md: `${m}/${day}`, text: `${m}-р сарын ${day}${n === 0 ? " (өнөөдөр)" : n === 1 ? " (маргааш)" : ""}` };
}
const deliveryDay = (d) => delivery(d).md;

// ---- эзэнд мэдэгдэл (Менежер AI пэйжээр, админ руу; 24 цагийн хязгаартай) ----
const OWNER_DM = () => process.env.DOMART_OWNER_PSID || "7395596700526249"; // эзний Dom Art пэйж дээрх чат
async function notifyOwner(text) {
  console.log("[domart] эзэнд:", text.replace(/\d{8}/g, "********"));
  if (process.env.DOMART_NOTIFY === "0") return;
  // Эхлээд Dom Art пэйжээс. Болохгүй бол (ж: 24 цагийн хязгаар) Менежер AI пэйжээр илгээнэ
  if (await dmSend(OWNER_DM(), { text: String(text).slice(0, 1900) })) return;
  const token = process.env.FB_PAGE_TOKEN, admin = process.env.ADMIN_PSID;
  if (!token || !admin || process.env.DOMART_NOTIFY === "0") return;
  try {
    const r = await fetch(`https://graph.facebook.com/v21.0/me/messages?access_token=${token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ recipient: { id: admin }, messaging_type: "RESPONSE", message: { text: String(text).slice(0, 1900) } }) });
    if (!r.ok) console.warn("[domart] эзэнд мэдэгдэж чадсангүй", r.status);
  } catch (e) { console.warn("[domart] эзэнд мэдэгдэх алдаа:", e.message); }
}


// ---- Dom Art Decor пэйжээр шууд илгээх (DOMART_PAGE_TOKEN тохируулсан бол Make-ийн илгээх модуль хэрэггүй) ----
async function dmSend(psid, message) {
  const token = process.env.DOMART_PAGE_TOKEN; if (!token) return false;
  try {
    const r = await fetch(`https://graph.facebook.com/v21.0/me/messages?access_token=${token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ recipient: { id: psid }, messaging_type: "RESPONSE", message }) });
    if (!r.ok) { console.warn("[domart] fb илгээж чадсангүй", r.status, (await r.text()).slice(0, 300)); return false; }
    const j = await r.json().catch(() => ({})); return j.message_id || true;
  } catch (e) { console.warn("[domart] fb алдаа:", e.message); return false; }
}

// ---- Claude дуудлага (зураг хүлээн авах боломжтой) ----
let anth = null;
async function askClaude(messages) {
  if (process.env.DOMART_MOCK === "1" || !process.env.ANTHROPIC_API_KEY) return require("./mock").respond(messages);
  if (!anth) { const Anthropic = require("@anthropic-ai/sdk"); anth = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }); }
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const msg = await anth.messages.create({ model: MODEL(), max_tokens: 3000, system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }], messages });
      const out = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
      try { parseOut(out); return out; }
      catch (e) {
        // JSON биш хариу ирвэл шууд дахин асууна (хэрэглэгчийг хүлээлгэхгүй)
        console.warn(`[domart] JSON биш хариу (${i + 1}/3): stop=${msg.stop_reason}, хэсэг=${msg.content.map((b) => b.type).join("+") || "-"}, урт=${out.length}`);
        last = e; continue;
      }
    } catch (e) { last = e; const s = e.status || 0; if (s && s < 500 && s !== 429) break; await sleep(1500 * (i + 1)); }
  }
  throw last;
}
function parseOut(text) {
  const t = String(text).replace(/```json|```/g, "");
  const s = t.indexOf("{"), e = t.lastIndexOf("}");
  if (s < 0 || e < s) throw new Error("JSON олдсонгүй");
  return JSON.parse(t.slice(s, e + 1));
}

const emptyOrder = () => ({ phone: "", phone2: "", district: "", address: "", entrance_code: "", qty: 1, color: "", region: "", missing: "", locate: "", notes: "" });
const newState = () => ({ hist: [], order: emptyOrder(), sent: {}, stage: "new", saved: false, mids: [], pending: [], lastAt: 0, paused: false, owner_pending: false });

function stateNote(s, name) {
  return [
    `Одоо: ${ubStr()} (УБ цаг). Одоо захиалбал хүргэх өдөр: ${delivery().text}. (Booklo 1 сарын 1, 2-нд амарна.)`,
    `Хэрэглэгчийн Facebook нэр: ${name || "тодорхойгүй"}.`,
    `Төлөв: stage=${s.stage}; бодит зураг илгээсэн=${s.sent.real ? "тийм" : "үгүй"}; өлгүүрийн зураг илгээсэн=${s.sent.hanger ? "тийм" : "үгүй"}; том сарны зураг илгээсэн=${s.sent.big ? "тийм" : "үгүй"}; захиалга бүртгэгдсэн=${s.saved ? "тийм" : "үгүй"}; данс автоматаар илгээнэ=${bankOn() ? "тийм" : "үгүй"}; эзэнд шилжүүлсэн асуудал хүлээгдэж байна=${s.owner_pending ? "тийм" : "үгүй"}.`,
    `Одоогийн захиалгын мэдээлэл: ${JSON.stringify(s.order)}`,
    "Өмнөх яриаг эзэн эсвэл өөр ажилтан бичсэн байж болно. Ярианд захиалга аль хэдийн бүртгэгдсэн, баталгаажсан бол дахин захиалга бүү бүртгэ (order_complete=false).",
  ].join("\n");
}

function buildMessages(s, name, incoming) {
  // Өмнөх яриа (сүүлийн 24 мөр) + шинэ мессеж(үүд)
  const msgs = [];
  for (const h of s.hist.slice(-24)) {
    if (h.r === "a" && h.t.startsWith(BANK_TAG)) h.t = "[дансны мэдээлэл илгээсэн]";
    const role = h.r === "u" ? "user" : "assistant";
    // Өмнөх хариуг JSON хэлбэрээр өгнө: энгийн текстээр өгвөл загвар түүнийг дуурайж JSON-оо орхидог
    if (msgs.length && msgs[msgs.length - 1].role === role) msgs[msgs.length - 1].content[0].text += "\n" + h.t;
    else msgs.push({ role, content: [{ type: "text", text: h.t }] });
  }
  for (const m of msgs) if (m.role === "assistant") m.content[0].text = JSON.stringify({ reply: m.content[0].text });
  if (msgs.length && msgs[0].role === "assistant") msgs.unshift({ role: "user", content: [{ type: "text", text: "(яриа эхэлсэн)" }] });
  const content = [{ type: "text", text: `[СИСТЕМИЙН ТӨЛӨВ]\n${stateNote(s, name)}\n\n[ХЭРЭГЛЭГЧИЙН ШИНЭ МЕССЕЖ]\n${incoming.texts.join("\n") || "(текстгүй)"}\n\n[ГАРАЛТ] Зөвхөн заасан бүтэн JSON объект буцаа.` }];
  for (const url of incoming.images.slice(0, 3)) content.push({ type: "image", source: { type: "url", url } });
  if (msgs.length && msgs[msgs.length - 1].role === "user") { msgs[msgs.length - 1].content.push(...content); }
  else msgs.push({ role: "user", content });
  return msgs;
}

// Өөр өнгөөр будуулах захиалга: +20 000₮, урьдчилсан төлбөртэй
const tinted = (order) => { const c = String((order || {}).color || "").trim(); return c && !/^бэлэн/i.test(c) ? c : ""; };
// Урьдчилсан төлбөртэй захиалгад дансны мэдээлэл: дугаар зөвхөн Render-ийн DOMART_BANK_INFO-д байна, AI харахгүй, бичихгүй
const BANK_TAG = "💳 Төлбөрийн мэдээлэл";
const bankOn = () => !!(process.env.DOMART_BANK_INFO || "").trim();
function bankText(order) {
  if (!bankOn()) return "";
  const sum = (150000 + (tinted(order) ? 20000 : 0)) * Math.max(1, Math.floor(Number(order.qty)) || 1);
  return `${BANK_TAG}\nТөлөх дүн: ${String(sum).replace(/\B(?=(\d{3})+$)/g, " ")}₮\n${process.env.DOMART_BANK_INFO.trim().replace(/\\n/g, "\n")}\nГүйлгээний утга: ${order.phone || order.phone2 || "таны утасны дугаар"}\n\n⚠️ Гүйлгээний утга дээр утасны дугаараа ЗААВАЛ бичээрэй. Бичээгүй бол таны төлбөр орсон эсэхийг шалгах боломжгүй.\n\nШилжүүлснийхээ дараа баримтаа энд илгээгээрэй 🙏`;
}
function orderSummary(o, s) {
  const color = tinted(o.order);
  const x = o.order, prepaid = color || x.region;
  const addr = x.region ? `${x.region} (орон нутаг, унаанд тавина)` : [[x.district, x.address].filter(Boolean).join(" "), x.entrance_code ? `орцны код ${x.entrance_code}` : ""].filter(Boolean).join(", ");
  const sum = (color ? 170000 : 150000) * Math.max(1, Math.floor(Number(x.qty)) || 1), won = `${String(sum).replace(/\B(?=(\d{3})+$)/g, " ")}₮`;
  return [`№${o.no} — ${o.created} (УБ)`, `Нэр: ${o.name || "-"}`, `Утас: ${[x.phone, x.phone2].filter(Boolean).join(", ") || "-"}`,
    `Хаяг: ${addr || "-"}`, `Дутуу: ${x.missing && !/^байхгүй/i.test(x.missing) ? x.missing : "байхгүй"}`,
    !x.region && (!x.district || /^тийм/i.test(x.locate || "")) ? "🗺 Sell Bot: хаягийг газрын зургаас шалгаж, дүүрэг, байршлыг тодорхойл" : "",
    `Бүтээгдэхүүн: MOON DECOR 60x60, ${x.qty || 1} ш${color ? `, ӨНГӨ: ${color} (2 хоногт бэлэн)` : ""}`,
    prepaid ? `Төлбөр: ${won} урьдчилж. ⚠️ Төлбөр орсныг эзэн баталтал хүргэлтэд бүү өг. Баталсны дараа 0₮ хураалгана.`
      : x.prepay ? `Төлбөр: ${won}. ⚠️ Манай данс авсан: шилжүүлсэн эсэхийг админаас лавла, орсон бол 0₮ хураалгана.` : `Төлбөр: хүргэлтээр ${won} хураалгана`,
    prepaid ? "" : `Хүргэлт: ${o.delivery || "-"}`, x.notes ? `Тэмдэглэл: ${x.notes}` : "", `Хаанаас: ${o.source}`].filter(Boolean).join("\n");
}

async function handle(body) {
  const psid = String(body.psid || "").trim();
  if (!psid) return { reply: "" };
  const s = (await getS(psid)) || newState();
  const mid = body.mid ? String(body.mid) : "";
  if (mid && s.mids.includes(mid)) return { reply: "", skipped: "duplicate" };
  if (mid) s.mids = [...s.mids, mid].slice(-30);
  // Make текстийг encodeURL-ээр (t, img) илгээнэ — JSON эвдрэхээс сэргийлнэ
  const dec = (v) => { try { return decodeURIComponent(String(v || "")); } catch (_) { return String(v || ""); } };
  const text = String(body.t != null ? dec(body.t) : (body.text || "")).trim();
  const images = [
    ...(Array.isArray(body.attachments) ? body.attachments : []).filter((a) => a && a.url && (!a.type || a.type === "image")).map((a) => a.url),
    ...dec(body.img).split(/\s+/).filter((u) => /^https?:\/\//.test(u)),
  ];
  if (!text && !images.length) { await setS(psid, s); return { reply: "" }; }
  const at = Date.now();
  s.pending.push({ t: text, imgs: images, at }); s.lastAt = at;
  await setS(psid, s);
  if (s.paused) return { reply: "", skipped: "paused" };

  // Хэдэн мессежийг дараалан бичвэл сүүлчийнхийг нь хүлээгээд нэг хариу өгнө
  await sleep(DEBOUNCE_MS);
  const cur = (await getS(psid)) || s;
  if (cur.lastAt !== at) return { reply: "", skipped: "merged" };
  const pend = cur.pending; cur.pending = [];
  const incoming = { texts: pend.map((p) => p.t).filter(Boolean), images: pend.flatMap((p) => p.imgs) };

  let out;
  try { out = parseOut(await askClaude(buildMessages(cur, body.name, incoming))); }
  catch (e) {
    console.warn("[domart] Claude алдаа:", e.message);
    cur.pending = pend; await setS(psid, cur);
    const wait = "Түр хүлээгээрэй, удахгүй хариулъя 🙏";
    if (process.env.DOMART_PAGE_TOKEN && await dmSend(psid, { text: wait })) return { reply: "", sent: true };
    return { reply: wait };
  }

  // Төлөв шинэчлэх
  const userLine = [incoming.texts.join("\n"), incoming.images.length ? `[${incoming.images.length} зураг илгээсэн]` : ""].filter(Boolean).join(" ");
  cur.hist.push({ r: "u", t: userLine });
  const reply = String(out.reply || "").trim();
  if (reply) cur.hist.push({ r: "a", t: reply });
  cur.hist = cur.hist.slice(-40);
  if (out.order && typeof out.order === "object") cur.order = { ...emptyOrder(), ...cur.order, ...Object.fromEntries(Object.entries(out.order).filter(([, v]) => v !== "" && v != null)) };
  if (out.stage) cur.stage = String(out.stage);

  const media = [];
  for (const k of Array.isArray(out.media) ? out.media : []) {
    if (!MEDIA[k] || (cur.sent[k] && out.resend !== true)) continue;
    cur.sent[k] = true; media.push(...MEDIA[k]);
  }

  if (out.order_complete && !cur.saved && (cur.order.phone || cur.order.phone2)) {
    const o = { no: await nextNo(), created: ubStr(), delivery: deliveryDay(), psid, name: body.name || "", source: body.source === "comment" ? "комент (Make)" : "чат (Make)", order: cur.order, regional: !!cur.order.region };
    await pushOrder(o); cur.saved = true;
    await notifyOwner(`🌙 Dom Art — шинэ захиалга\n${orderSummary(o)}`);
  }
  if (out.need_owner) {
    cur.owner_pending = true;
    await notifyOwner(`🌙 Dom Art — эзний оролцоо хэрэгтэй\nХэрэглэгч: ${body.name || psid}\nШалтгаан: ${out.owner_note || "-"}\nУтас: ${cur.order.phone || "өгөөгүй"}\nСүүлийн мессеж: ${userLine.slice(0, 300)}`);
  }
  await setS(psid, cur);

  const items = media.slice(0, 4).map(([type, file]) => [type, `${BASE()}/domart/m/${file}`]);
  if (process.env.DOMART_PAGE_TOKEN) {
    // Render өөрөө илгээнэ; амжилттай бол Make-д юу ч буцаахгүй (давхар илгээхгүй)
    let ok = true;
    if (reply) ok = await dmSend(psid, { text: reply.slice(0, 1990) });
    if (ok) for (const [type, url] of items) await dmSend(psid, { attachment: { type, payload: { url, is_reusable: true } } });
    if (ok) return { reply: "", sent: true, stage: cur.stage };
  }
  const res = { reply, stage: cur.stage };
  items.forEach(([type, url], i) => { res[`m${i + 1}_type`] = type; res[`m${i + 1}_url`] = url; });
  return res;
}

router.use("/domart/m", express.static(path.join(__dirname, "media"), { maxAge: "7d", fallthrough: false }));

router.post("/domart/chat", async (req, res) => {
  if (POLL.mode() !== "off" || process.env.DOMART_CHAT !== "on") return res.json({ reply: "", skipped: "off" }); // чатыг poll.js хариуцаж байна — давхар хариулахгүй
  try { res.json(await handle(req.body || {})); }
  catch (e) { console.error("[domart] chat:", e.message); res.json({ reply: "" }); }
});

// Эзэн тодорхой хэрэглэгчид ботыг түр зогсоох/асаах: {psid, paused:true|false}
router.post("/domart/pause", async (req, res) => {
  const psid = String((req.body || {}).psid || ""); if (!psid) return res.status(400).json({ error: "psid" });
  const s = (await getS(psid)) || newState(); s.paused = !!req.body.paused; if (!s.paused) s.owner_pending = false; await setS(psid, s); res.json({ ok: true, paused: s.paused });
});

// Grok өдөр бүр уншина: GET /domart/orders?k=<DOMART_ORDERS_KEY>&hours=36
router.get("/domart/orders", async (req, res) => {
  const key = process.env.DOMART_ORDERS_KEY;
  if (!key || req.query.k !== key) return res.status(401).type("text").send("unauthorized");
  const hours = Math.min(24 * 14, Number(req.query.hours) || 36);
  const since = Date.now() - hours * 3600e3;
  const all = (await listOrders()).filter((o) => !o.test && Date.parse(o.created.replace(" ", "T") + ":00+08:00") >= since).reverse();
  for (const o of all) { const st = await getS(o.psid).catch(() => null); if (st && st.order && st.orderNo === o.no) o.order = st.order; else if (st && st.order && st.order.prepay) o.order.prepay = true; } // захиалга өгсний дараа данс авсан байж болно
  if (req.query.format === "json") return res.json({ now: ubStr(), hours, orders: all });
  const body = all.length ? all.map((o) => orderSummary(o)).join("\n\n") : "Шинэ захиалга алга.";
  res.type("text").send(`Dom Art Decor — Make системийн захиалга (сүүлийн ${hours} цаг, одоо ${ubStr()} УБ)\nЗахиалга бүрийг №-ээр нь шалгаж, бүртгэлд аль хэдийн байгаа бол дахин бүү бүртгэ. «🗺» тэмдэгтэй хаягийг Sell Bot газрын зургаас тодорхойлно.\n\n${body}\n`);
});


// ---- чат шалгагч (poll.js) ----
const locks = new Map(), reminders = new Map();
const poller = POLL.make({
  owner: OWNER_DM, graph: POLL.graph, getS, setS, newState, notify: notifyOwner, send: dmSend,
  ask: async (s, name, incoming) => parseOut(await askClaude(buildMessages(s, name, incoming))),
  media: (keys) => (Array.isArray(keys) ? keys : []).filter((k) => MEDIA[k]).flatMap((k) => MEDIA[k].map(([type, file]) => [k, type, `${BASE()}/domart/m/${file}`])),
  // Нэг мессежийг нэг л удаа боловсруулна (deploy үед 2 сервер зэрэг ажиллаж болно)
  lock: async (mid) => { const c = await client(); if (c) return !!(await c.set(`domart:lock:${mid}`, "1", { NX: true, EX: 86400 })); if (locks.has(mid)) return false; locks.set(mid, 1); return true; },
  unlock: async (mid) => { const c = await client(); if (c) await c.del(`domart:lock:${mid}`); else locks.delete(mid); },
  confirm: (x, out) => {
    const color = tinted(x), n = Math.max(1, Math.floor(Number(x.qty)) || 1), won = `${String((color ? 170000 : 150000) * n).replace(/\B(?=(\d{3})+$)/g, " ")}₮`;
    const addr = x.region || [[x.district, x.address].filter(Boolean).join(" "), x.entrance_code ? `код ${x.entrance_code}` : ""].filter(Boolean).join(", ");
    const L = ["Баярлалаа! Захиалгыг тань бүртгэлээ 🌙", `📍 ${addr}`, `📞 ${x.phone || x.phone2}`];
    if (color) L.push(`🎨 Өнгө: ${color}`, `💳 ${won}, урьдчилж шилжүүлнэ`, "📦 Төлбөр баталгаажсанаас хойш 2 хоногт бэлэн болно");
    else if (x.region) L.push(`💳 ${won}, урьдчилж шилжүүлнэ`, "📦 Төлбөр баталгаажсаны дараа унаанд тавьж явуулна");
    else L.push(`📦 Хүргэлт: ${delivery().text}. Ачааллаас хамаарч хойшилж магадгүй`, `💰 ${won}, хүргэлт үнэгүй`);
    if (x.missing && !/^байхгүй/i.test(x.missing)) L.push(`\nХүргэгч олоход ${x.missing} байвал бичээрэй 🙏`);
    if (out.send_bank === true) L.push(`\nДансны мэдээллийг ${bankOn() ? "доор илгээлээ" : "удахгүй илгээнэ"} 🙏`);
    return L.join("\n");
  },
  remind: {
    set: async (psid, tid, at) => { const c = await client(); if (c) await c.zAdd("domart:remind", { score: at, value: `${psid}|${tid}` }); else reminders.set(psid, [tid, at]); },
    del: async (psid) => { const c = await client(); if (!c) return void reminders.delete(psid); for (const v of await c.zRange("domart:remind", 0, -1)) if (v.startsWith(psid + "|")) await c.zRem("domart:remind", v); },
    // zRem=1 болсон сервер л илгээнэ (deploy үед 2 сервер зэрэг ажиллаж болно)
    due: async (now) => { const c = await client(), out = [];
      if (c) { for (const v of await c.zRangeByScore("domart:remind", 0, now)) if (await c.zRem("domart:remind", v)) out.push([v.slice(0, v.indexOf("|")), v.slice(v.indexOf("|") + 1)]); }
      else for (const [p, [tid, at]] of reminders) if (at <= now) { reminders.delete(p); out.push([p, tid]); }
      return out; },
  },
  apply: async (s, out, x) => {
    const was = s.saved ? JSON.stringify([s.order.phone, s.order.phone2, s.order.district, s.order.address, s.order.entrance_code, s.order.region]) : "";
    if (out.order && typeof out.order === "object") s.order = { ...emptyOrder(), ...s.order, ...Object.fromEntries(Object.entries(out.order).filter(([, v]) => v !== "" && v != null)) };
    if (out.stage) s.stage = String(out.stage);
    if (was && was !== JSON.stringify([s.order.phone, s.order.phone2, s.order.district, s.order.address, s.order.entrance_code, s.order.region]))
      await notifyOwner(`${x.test ? "[ТУРШИЛТ] " : ""}🌙 Dom Art — захиалга №${s.orderNo || "-"} хаяг, утас шинэчлэгдлээ\nУтас: ${[s.order.phone, s.order.phone2].filter(Boolean).join(", ")}\nХаяг: ${[s.order.region, s.order.district, s.order.address].filter(Boolean).join(" ")}${s.order.entrance_code ? `, орцны код ${s.order.entrance_code}` : ""}`);
    const bank = out.send_bank === true ? bankText(s.order) : "";
    if (bank) s.order.prepay = true;
    if (bank) { const mid = await dmSend(x.psid, { text: bank }); if (typeof mid === "string") s.botMids.push(mid); if (!mid) await notifyOwner(`🌙 Dom Art — ${x.name || "хэрэглэгч"}-д данс илгээж чадсангүй. Та өөрөө илгээнэ үү.`); }
    const tag = x.test ? "[ТУРШИЛТ] " : "";
    if (out.order_complete && !s.saved && (s.order.phone || s.order.phone2)) {
      const o = { no: x.test ? "T" : await nextNo(), created: ubStr(), delivery: deliveryDay(), psid: x.psid, name: x.name, source: s.source === "comment" ? "коммент → чат (бот)" : "чат (бот)", order: s.order, regional: !!s.order.region, test: !!x.test };
      if (!x.test) await pushOrder(o);
      s.orderNo = o.no; s.saved = true; await notifyOwner(`${tag}🌙 Dom Art — шинэ захиалга\n${orderSummary(o)}`);
    }
    if (bank && !out.need_owner) await notifyOwner(`${tag}🌙 Dom Art — данс илгээлээ\nХэрэглэгч: ${x.name || x.psid}\nУтас: ${s.order.phone || s.order.phone2 || "өгөөгүй"}\nТөлбөр орсон эсэхийг шалгаарай.`);
    if (out.need_owner) { s.owner_pending = true; await notifyOwner(`${tag}🌙 Dom Art — эзний оролцоо хэрэгтэй\nХэрэглэгч: ${x.name || x.psid}\nШалтгаан: ${out.owner_note || "-"}\nУтас: ${s.order.phone || "өгөөгүй"}\nСүүлийн мессеж: ${x.line.slice(0, 300)}`); }
  },
});
poller.start();
// ---- коммент (comments.js) ----
async function gpost(pathq, body) {
  const r = await fetch(`https://graph.facebook.com/v21.0/${pathq}?access_token=${process.env.DOMART_PAGE_TOKEN}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) { const e = j.error || {}; throw new Error(`${e.code || r.status}/${e.error_subcode || "-"} ${e.message || "алдаа"}`); }
  return j;
}
require("./comments").make({
  graph: POLL.graph, post: gpost, getS, setS, newState, notify: notifyOwner, owner: OWNER_DM,
  lock: async (id) => { const c = await client(); if (c) return !!(await c.set(`domart:lock:${id}`, "1", { NX: true, EX: 7 * 86400 })); if (locks.has(id)) return false; locks.set(id, 1); return true; },
}).start();

module.exports = router;
module.exports._handle = handle;
module.exports._bank = { bankText, buildMessages, newState };
module.exports._ub = { delivery, ubStr, beforeCutoff };

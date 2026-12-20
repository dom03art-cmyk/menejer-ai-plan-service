// Тайлан, төлөвлөгөөнд зориулсан БҮТЭН текст гаргалт (plan-v2 extractBuffer нь 3000 тэмдэгтийн хураангуй өгдөг тул хангалтгүй).
// Word, Excel, PowerPoint, текстийг кодоор шууд уншина (AI дуудахгүй). PDF, зургийг Claude-аар үгчлэн хуулбарлуулна (хураангуйлахгүй).
// ТӨЛБӨР БАТАЛГААЖСАНЫ ДАРАА л дуудагдана.
const M = require("./materials");
const { kindOf } = require("./quote");
const { pptxText } = require("./extract");

const CAP = Number(process.env.ORG_RAW_CAP || 400000);       // нийт тэмдэгт
const FILE_CAP = Number(process.env.ORG_RAW_FILE_CAP || 150000); // нэг файлд
const PDF_CHUNK = 12; // нэг дуудлагад хуулбарлах PDF хуудас

const TRANSCRIBE = `Чи баримт бичгийг үгчлэн хуулбарлагч. Өгөгдсөн PDF хуудас эсвэл зургийн БҮХ бичиг, тоог анхны дарааллаар нь, ХУРААНГУЙЛАХГҮЙ, тайлбар нэмэхгүйгээр бич.
- Хүснэгтийг мөр бүрийг "|"-ээр тусгаарласан мөр болгон бич (толгой мөрийг оруул). Тоог яг байгаагаар нь (мянгатын тусгаарлагч, таслалтай) хуулна, дугуйлахгүй.
- Гарчиг, огноо, гарын үсгийн доорх нэр, албан тушаал, тамганы бичгийг оруул. Уншигдахгүй хэсгийг [уншигдахгүй] гэж тэмдэглэ.
- Хуудас бүрийн эхэнд "--- хуудас N ---" гэж бич.
- Хэрэв зурагт уншигдах бичиг огт байхгүй бол (хүн, байр, бүтээгдэхүүний зураг) зөвхөн PHOTO_ONLY гэж бич.`;

async function pdfChunks(buf) {
  const { PDFDocument } = require("pdf-lib");
  let doc; try { doc = await PDFDocument.load(buf, { ignoreEncryption: true }); } catch (e) { return [{ buf, from: 1, to: null }]; }
  const n = doc.getPageCount(); if (n <= PDF_CHUNK) return [{ buf, from: 1, to: n }];
  const out = [];
  for (let s = 0; s < n; s += PDF_CHUNK) {
    const part = await PDFDocument.create(), idx = Array.from({ length: Math.min(PDF_CHUNK, n - s) }, (_, i) => s + i);
    (await part.copyPages(doc, idx)).forEach(p => part.addPage(p));
    out.push({ buf: Buffer.from(await part.save()), from: s + 1, to: s + idx.length });
  }
  return out;
}

async function transcribe(content, maxTokens = 16000) {
  const { call, WRITER } = require("../plan-v2/claude");
  return String(await call({ system: TRANSCRIBE, user: content, model: process.env.ORG_TRANSCRIBE_MODEL || WRITER, maxTokens })).trim();
}

function sniff(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf.slice(0, 4).toString() === "GIF8") return "image/gif";
  if (buf.slice(0, 4).toString() === "RIFF" && buf.slice(8, 12).toString() === "WEBP") return "image/webp";
  return null;
}


// Word, PowerPoint доторх зургийг (хүснэгт, баримт, дэлгэцийн зураг) уншина. Жижиг лого, давхардсан зургийг алгасна.
const EMB_MAX = Number(process.env.ORG_EMBED_MAX || 30);   // нэг файлаас унших зургийн дээд тоо
const EMB_MIN = Number(process.env.ORG_EMBED_MIN || 15000); // үүнээс жижиг (лого, дүрс) зургийг алгасна
const EMB_BATCH = 5;
const EMB_ORDER = Number(process.env.ORG_EMBED_ORDER_MAX || 60); // нэг захиалгаас унших файл доторх зургийн дээд тоо
async function embeddedImages(buf, kind, state = null) {
  const JSZip = require("jszip"); const z = await JSZip.loadAsync(buf);
  const dir = kind === "pptx" ? "ppt/media/" : "word/media/";
  const where = {};
  if (kind === "pptx") {
    for (const f of Object.keys(z.files).filter((n) => /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(n))) {
      const no = Number(/slide(\d+)\.xml/.exec(f)[1]); const x = await z.file(f).async("string");
      for (const m of x.matchAll(/Target="\.\.\/media\/([^"]+)"/g)) (where[m[1]] = where[m[1]] || []).push(no);
    }
  }
  const crypto = require("crypto"), seen = state ? state.seen : new Set(), out = []; let skipped = 0, dup = 0;
  const names = Object.keys(z.files).filter((n) => n.startsWith(dir) && /\.(png|jpe?g|gif|webp)$/i.test(n));
  for (const n of names) {
    const b = await z.file(n).async("nodebuffer"); const mt = sniff(b);
    if (!mt || b.length < EMB_MIN) continue;
    if (b.length > 5 * 1024 * 1024) { skipped++; continue; }
    const h = crypto.createHash("sha1").update(b).digest("hex"); if (seen.has(h)) { dup++; continue; } seen.add(h);
    const base = n.slice(dir.length), sl = (where[base] || []).sort((a, c) => a - c);
    out.push({ b, mt, slide: sl.length ? sl[0] : null });
  }
  out.sort((a, c) => (a.slide || 1e9) - (c.slide || 1e9));
  const cap = Math.max(0, Math.min(EMB_MAX, state ? state.left : EMB_MAX));
  if (state) state.left -= Math.min(cap, out.length);
  return { list: out.slice(0, cap), extra: Math.max(0, out.length - cap), skipped, dup };
}
async function imagesText(buf, kind, log = () => { }, state = null) {
  let r; try { r = await embeddedImages(buf, kind, state); } catch (e) { return ""; }
  if (!r.list.length) return "";
  const parts = [];
  for (let i = 0; i < r.list.length; i += EMB_BATCH) {
    const batch = r.list.slice(i, i + EMB_BATCH), content = [];
    batch.forEach((im, j) => { content.push({ type: "text", text: `--- зураг ${i + j + 1}${im.slide ? ` (слайд ${im.slide})` : ""} ---` }); content.push({ type: "image", source: { type: "base64", media_type: im.mt, data: im.b.toString("base64") } }); });
    content.push({ type: "text", text: "Зураг бүрийн өмнө «--- зураг N ---» мөрийг яг хэвээр нь давтаж бичээд, доор нь тухайн зургийн бүх бичиг, тоо, хүснэгтийг үгчлэн хуулбарла. Хэрэв зурагт хүний нэр, огноо, URL, хуудасны гарчиг харагдвал заавал бич. Бичиггүй зураг (хүн, үйл явдал, байр) бол зөвхөн PHOTO_ONLY гэж бич." });
    try { parts.push(await transcribe(content, 8000)); }
    catch (e) { if (/credit balance/i.test(e.message || "")) throw e; log(`[org-raw] зураг уншиж чадсангүй: ${e.message}`); }
  }
  const blocks = parts.join("\n").split(/(?=--- зураг \d+)/).map((x) => x.trim()).filter((x) => x && !/^--- зураг[^\n]*\n\s*PHOTO_ONLY\s*$/.test(x) && !/^\s*PHOTO_ONLY\s*$/.test(x));
  const note = [r.extra ? `${r.extra} зургийг хязгаараас (файлд ${EMB_MAX}, захиалгад ${EMB_ORDER}) хэтэрсэн тул уншаагүй` : "", r.dup ? `${r.dup} давхардсан зургийг нэг удаа уншив` : "", r.skipped ? `${r.skipped} зураг 5MB-аас том тул уншаагүй` : ""].filter(Boolean).join("; ");
  return blocks.length || note ? `\n\n### Файл доторх зургаас уншсан бичиг, тоо\n${blocks.join("\n\n")}${note ? `\n(${note})` : ""}` : "";
}

// Нэг файл → { text, method }. Алдаа гарвал throw (дээд түвшинд алгасна).
async function fileText(f) {
  const k = kindOf(f.name, f.mime);
  if (k === "docx") return { text: (await require("mammoth").extractRawText({ buffer: f.buf })).value + (f.readImages ? await imagesText(f.buf, "docx", f.log, f.imgState) : ""), method: "word" };
  if (k === "xlsx") {
    const XLSX = require("xlsx"); const wb = XLSX.read(f.buf, { type: "buffer" });
    return { text: wb.SheetNames.map(s => `### Хуудас: ${s}\n` + XLSX.utils.sheet_to_csv(wb.Sheets[s], { blankrows: false }).replace(/,+$/gm, "")).join("\n\n"), method: "excel" };
  }
  if (k === "pptx") return { text: (await pptxText(f.buf)) + (f.readImages ? await imagesText(f.buf, "pptx", f.log, f.imgState) : ""), method: "powerpoint" };
  if (k === "text") return { text: f.buf.toString("utf8"), method: "text" };
  if (k === "pdf") {
    const parts = [];
    for (const c of await pdfChunks(f.buf)) {
      const t = await transcribe([{ type: "document", source: { type: "base64", media_type: "application/pdf", data: c.buf.toString("base64") } },
        { type: "text", text: `Энэ PDF-ийн бүх хуудсыг үгчлэн хуулбарла${c.from > 1 ? ` (эдгээр нь анхны баримтын ${c.from}–${c.to}-р хуудас; дугаарыг ${c.from}-аас эхлүүл)` : ""}.` }], 20000);
      parts.push(t);
    }
    return { text: parts.join("\n"), method: "pdf" };
  }
  if (k === "image") {
    const mt = sniff(f.buf); if (!mt) throw new Error("Зургийн форматыг уншиж чадсангүй (JPG, PNG байх ёстой)");
    if (f.imgState) { const h = require("crypto").createHash("sha1").update(f.buf).digest("hex"); if (f.imgState.seen.has(h)) throw Object.assign(new Error("Өмнө уншсан зурагтай яг ижил тул дахин уншаагүй"), { code: "dup" }); f.imgState.seen.add(h); }
    if (f.buf.length > 5 * 1024 * 1024) throw new Error("Зураг 5MB-аас том");
    const t = await transcribe([{ type: "image", source: { type: "base64", media_type: mt, data: f.buf.toString("base64") } }, { type: "text", text: "Энэ зургийн бүх бичиг, тоог үгчлэн хуулбарла." }], 8000);
    if (/^\s*PHOTO_ONLY/.test(t)) throw Object.assign(new Error("Баримт бичиг биш зураг тул алгаслаа"), { code: "photo" });
    return { text: t, method: "image" };
  }
  throw new Error("Энэ төрлийн файлыг уншиж чадахгүй");
}

const tidy = (t) => String(t || "").replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

// → { docs:[{name, text}], text, files:[{name, ok, chars, method, note}] }
async function extractRaw(psid, log = console.log) {
  const list = await M.getFiles(psid);
  const docs = [], files = [], imgState = { seen: new Set(), left: EMB_ORDER };
  for (const f of list) {
    f.imgState = imgState;
    try {
      f.log = log; f.readImages = process.env.ORG_EMBED_IMAGES !== "0"; let { text, method } = await fileText(f);
      text = tidy(text); const cut = text.length > FILE_CAP;
      if (cut) text = text.slice(0, FILE_CAP) + "\n…(файлын үлдсэн хэсгийг уншаагүй)";
      if (!text) throw new Error("Текст олдсонгүй (хоосон эсвэл зурган скан байж магадгүй)");
      docs.push({ name: f.name, text });
      files.push({ name: f.name, ok: true, chars: text.length, method, note: cut ? "хэт урт тул эхний хэсгийг уншив" : "" });
      log(`[org-raw] ${f.name}: ${text.length} тэмдэгт (${method})`);
    } catch (e) {
      if (/credit balance/i.test(e.message || "")) throw e;
      files.push({ name: f.name, ok: false, chars: 0, method: "", note: e.message || "Уншиж чадсангүй" });
      log(`[org-raw] ${f.name}: алгаслаа — ${e.message}`);
    }
  }
  // Нийт хязгаараас хэтэрвэл файл бүрийг уртынх нь хэмжээгээр тайрна
  // Хадгалах сангаас олдоогүй файлыг чимээгүй алгасахгүй — захиалагчийн «уншиж чадаагүй файл» жагсаалтад орно
  for (const name of list.missing || []) { files.push({ name, ok: false, chars: 0, method: "", note: "файл хадгалагдаагүй байна, дахин илгээнэ үү" }); log(`[org-raw] ${name}: олдсонгүй (хадгалах сан)`); }
  const total = docs.reduce((s, d) => s + d.text.length, 0);
  if (total > CAP) for (const d of docs) { const n = Math.max(3000, Math.floor(CAP * d.text.length / total)); if (d.text.length > n) d.text = d.text.slice(0, n) + "\n…(тайрсан)"; }
  const text = docs.map(d => `=== Файл: ${d.name} ===\n${d.text}`).join("\n\n");
  return { docs, text, files };
}

// Урт текстийг ~size тэмдэгтийн хэсгүүдэд (файлын болон мөрийн хилээр) хуваана
function chunk(docs, size = Number(process.env.ORG_CHUNK || 60000)) {
  const out = []; let cur = "";
  const push = () => { if (cur.trim()) out.push(cur); cur = ""; };
  for (const d of docs) {
    const head = `=== Файл: ${d.name} ===\n`;
    if (cur.length + head.length + d.text.length <= size) { cur += (cur ? "\n\n" : "") + head + d.text; continue; }
    push();
    let rest = d.text, part = 1;
    while (rest.length) {
      let cutAt = rest.length <= size ? rest.length : rest.lastIndexOf("\n", size); if (cutAt < size * 0.5) cutAt = Math.min(size, rest.length);
      const piece = rest.slice(0, cutAt); rest = rest.slice(cutAt);
      if (!rest.length && piece.length < size * 0.6) cur = `=== Файл: ${d.name}${part > 1 ? ` (үргэлжлэл ${part})` : ""} ===\n` + piece;
      else out.push(`=== Файл: ${d.name}${part > 1 ? ` (үргэлжлэл ${part})` : ""} ===\n` + piece);
      part++;
    }
  }
  push();
  return out;
}

module.exports = { extractRaw, fileText, chunk, tidy, embeddedImages };

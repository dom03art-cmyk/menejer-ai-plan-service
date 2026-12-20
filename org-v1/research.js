// Жилийн төлөвлөгөөнд зориулсан web судалгаа (макро орчин, хууль эрх зүй, салбар). Амжилтгүй бол хоосон — төлөвлөгөө судалгаагүй үргэлжилнэ.
// Судалгааны тоо тооцоонд АВТОМАТААР орохгүй (НДШ, татварын хувийг өөрчлөхгүй) — зөвхөн бичвэрт эх сурвалжтайгаар дурдагдана.
const { callJSON, WRITER } = require("../plan-v2/claude");
const { ORG_WRITER } = require("./model");
const SYSTEM = `Чи Монголын эдийн засаг, эрх зүйн орчны судлаач. web_search хэрэгслээр хайж, зөвхөн эх сурвалжтай, огноотой баримтыг цуглуул. Хамгийн сүүлийн үеийн тоог ав (нэг үзүүлэлтийн хэд хэдэн оны тоо байвал хамгийн сүүлийнх). Ишлэл хуулахгүй, өөрийн үгээр товч бич. Олдоогүй зүйлийг орхи, зохиохгүй.
Зөвхөн JSON: {"facts":[{"topic":"macro|law|wage|tax|sector|stakeholder","fact":"Монгол хэлээр, тодорхой өгүүлбэр, тоотой","source":"байгууллага/сайт","date":"он эсвэл он-сар"}]}. 8-18 баримт.`;
const TOPICS = {
  macro: (A, Y) => `Монгол Улс, ${Y} оны төлөвлөлтөд. Хайх: (1) инфляцийн сүүлийн түвшин ба Монголбанкны зорилт, бодлогын хүү; (2) төгрөгийн ханш (ам.доллар); (3) ДНБ-ий өсөлтийн сүүлийн гүйцэтгэл ба ${Y} оны төсөөлөл (Монголбанк, Сангийн яам, ОУВС, Дэлхийн банк); (4) ${Y} оны улсын төсвийн гол чиглэл (байгууллагад нөлөөлөхүйц).`,
  law: (A, Y) => `Монгол Улс. ${Y} оноос хэрэгжих буюу сүүлийн үед өөрчлөгдсөн: (1) хөдөлмөрийн хөлсний доод хэмжээ (дүн, хэзээнээс); (2) нийгмийн даатгалын шимтгэлийн хувь (ажил олгогч, даатгуулагч); (3) аж ахуйн нэгжийн орлогын албан татвар, НӨАТ-ын өөрчлөлт; (4) ${A.org_type === "state" ? "төсвийн байгууллагын цалин, төсвийн хууль" : A.org_type === "ngo" ? "төрийн бус байгууллагын тухай хуулийн өөрчлөлт" : "салбарын тусгай зөвшөөрөл, шинэ шаардлага"}. Хууль, тогтоолын нэр, хэрэгжих огноог эх сурвалжаар.`,
  sector: (A, Y) => `Монгол Улс. Салбар: ${A.industry || A.org_name}. Хайх: салбарын зах зээлийн хэмжээ, өсөлт, чиг хандлага, улирлын хэлбэлзэл, ${Y} оны хүлээлт; ${A.org_type === "company" ? "гол өрсөлдөгчид (захиалагчийн нэрлэсэн: " + ((A.competitors || []).join(", ") || "нэрлээгүй") + ")" : "салбарын бодлого, санхүүжилтийн эх үүсвэр, хандивлагчид"}.`,
};
async function research(A, Y) {
  const one = async (k) => { try { return (await callJSON({ system: SYSTEM, user: TOPICS[k](A, Y), webSearch: true, maxSearches: 6, maxTokens: 12000, model: ORG_WRITER })).facts || []; }
    catch (e) { if (/credit balance/i.test(e.message || "")) throw e; console.warn(`[org-research] ${k}: ${e.message}`); return []; } };
  const fix = (arr) => arr.filter((f) => f && f.fact).map((f) => (/web_?search|хайлтын үр дүн/i.test(String(f.source || "")) || !String(f.source || "").trim() ? { ...f, source: "Нээлттэй эх сурвалжийн хайлт" } : f));
  const [macro, law, sector] = (await Promise.all(["macro", "law", "sector"].map(one))).map(fix);
  return { macro, law, sector };
}
// Тайланд (хэлтэс, захирал): тайлант хугацаанд нөлөөлсөн хууль, Засгийн газрын шийдвэр, макро ба салбарын өөрчлөлт. Нэг дуудлага, амжилтгүй бол [].
const ENV_SYS = SYSTEM.replace("8-18 баримт.", "6-14 баримт. topic нь gov|law|macro|sector. Тайлант хугацаанд гарсан эсвэл хэрэгжиж эхэлсэн зүйлийг л ав.");
async function researchReport(A, period, P) {
  const who = P === "report_dir" ? (A.industry || A.org_name || "") : [A.unit_name || A.reporter_title, A.industry || A.org_name].filter(Boolean).join(", ");
  const user = `Монгол Улс. Тайлант хугацаа: ${period}. Байгууллага/нэгж: ${who}${A.org_type ? " (" + A.org_type + ")" : ""}. Хайх: (1) энэ хугацаанд гарсан, энэ ${P === "report_dir" ? "байгууллага, салбарт" : "нэгжийн ажилд"} нөлөөлөх Засгийн газрын тогтоол, шийдвэр, яамны журам; (2) батлагдсан эсвэл өөрчлөгдсөн хууль (нэр, хэрэгжиж эхэлсэн огноо); (3) ${P === "report_dir" ? "инфляци, бодлогын хүү, ханш, хөдөлмөрийн хөлсний доод хэмжээний өөрчлөлт" : "хөдөлмөрийн хөлсний доод хэмжээ, нийгмийн даатгалын өөрчлөлт"}; (4) салбарын гол өөрчлөлт. Нэр, огноо, эх сурвалжийг заавал.`;
  try {
    const f = (await callJSON({ system: ENV_SYS, user, webSearch: true, maxSearches: 6, maxTokens: 12000, model: ORG_WRITER })).facts || [];
    return f.filter((x) => x && x.fact && String(x.source || "").trim() && !/web_?search|хайлтын үр дүн/i.test(String(x.source)));
  } catch (e) { if (/credit balance/i.test(e.message || "")) throw e; console.warn(`[org-research] env: ${e.message}`); return []; }
}
module.exports = { research, researchReport };

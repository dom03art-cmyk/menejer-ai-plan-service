// Туршилтын хуурамч Claude (DOMART_MOCK=1)
function respond(messages) {
  const last = messages[messages.length - 1].content.map((c) => c.text || "").join(" ");
  const msg = last.split("[ХЭРЭГЛЭГЧИЙН ШИНЭ МЕССЕЖ]")[1] || "";
  const phone = (msg.match(/\b\d{8}\b/) || [""])[0];
  if (phone) return Promise.resolve(JSON.stringify({ reply: "Баярлалаа! Захиалгыг тань бүртгэлээ 🌙", media: [], stage: "ordered", order: { phone, district: "БЗД", address: "26-р хороо, 5 байр" }, order_complete: true, need_owner: false, owner_note: "" }));
  if (/өнгө/.test(msg)) return Promise.resolve(JSON.stringify({ reply: "Тодруулаад хэлье 🙏", media: [], stage: "interested", order: {}, order_complete: false, need_owner: true, owner_note: "өөр өнгө асуусан" }));
  return Promise.resolve(JSON.stringify({ reply: "Сайн байна уу! 🌙 150 000₮, УБ-д хүргэлт үнэгүй.", media: ["real"], stage: "interested", order: {}, order_complete: false, need_owner: false, owner_note: "" }));
}
module.exports = { respond };

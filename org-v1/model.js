// Тайлан, төлөвлөгөө бичих загвар. ORG_MODEL тохируулаагүй бол бусад үйлчилгээтэй адил WRITER (Sonnet 5).
// Жишээ: ORG_MODEL=claude-opus-5-5. Ярилцлага/ятгах (flow.js, lead.js) ба зураг/PDF уншилт (rawtext.js, ORG_TRANSCRIBE_MODEL) хамаарахгүй.
const { WRITER } = require("../plan-v2/claude");
module.exports = { ORG_WRITER: process.env.ORG_MODEL || WRITER };

import axios from "axios";

async function turboseek(question) {
  if (!question) throw new Error("Pertanyaan wajib diisi.");

  const inst = axios.create({
    baseURL: "https://www.turboseek.io/api",
    headers: {
      origin: "https://www.turboseek.io",
      referer: "https://www.turboseek.io/",
      "user-agent":
        "Mozilla/5.0 (Linux; Android 15; SM-F958 Build/AP3A.240905.015) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.86 Mobile Safari/537.36",
    },
  });

  const { data: sources } = await inst.post("/getSources", {
    question: question,
  });

  if (!Array.isArray(sources)) {
    throw new Error("TurboSeek mengembalikan daftar sumber dengan format tidak valid.");
  }

  const { data: answer } = await inst.post("/getAnswer", {
    question: question,
    sources: sources,
  });

  if (typeof answer !== "string" || !answer.trim()) {
    throw new Error("TurboSeek API mengembalikan jawaban kosong.");
  }

  // Bersihkan HTML
  const clean = answer
    .match(/<p>(.*?)<\/p>/gs)
    ?.map((match) =>
      match
        .replace(/<\/?p>/g, "")
        .replace(/<\/?strong>/g, "")
        .replace(/<\/?em>/g, "")
        .replace(/<\/?b>/g, "")
        .replace(/<\/?i>/g, "")
        .replace(/<\/?u>/g, "")
        .replace(/<\/?[^>]+>/g, "")
        .trim()
    )
    .join("\n\n") || answer.replace(/<\/?[^>]+>/g, "").trim();

  if (!clean) {
    throw new Error("Jawaban TurboSeek kosong setelah dibersihkan.");
  }

  return {
    answer: clean,
    sources: sources.map((s) => s?.url).filter(Boolean),
  };
}

const handler = async (m, { sock, text, reply, command, usedPrefix }) => {
  try {

    if (!text)
      return reply(`${usedPrefix + command} pertanyaan?`);
    await sock.sendMessage(m.chat, { react: { text: "🔄", key: m.key } })
    const result = await turboseek(text);

    await reply(result.answer);
  } catch (err) {
    console.error("[TurboSeek Error]", {
      message: err.message,
      code: err.code,
      status: err.response?.status,
    });
    await reply("⚠️ TurboSeek gagal memberi jawaban. Coba lagi nanti.");
  }
};

handler.command = ["turboseek", "turbosek", "ts"];
export default handler;
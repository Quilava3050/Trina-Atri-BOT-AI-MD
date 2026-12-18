import { saveMediaCallAudio } from "../../control/media-call.js";
import { downloadYoutubeAudio, resolveYoutubeVideo } from "../../control/youtube-audio.js";

const MAX_AUDIO_BYTES = 64 * 1024 * 1024;

const handler = async (m, { text, usedPrefix, command, reply }) => {
  const query = String(text || "").trim();
  if (!query) {
    return reply(`Contoh: ${usedPrefix}${command} judul lagu atau URL YouTube`);
  }

  await reply("Sedang mencari dan mengunduh audio...");
  try {
    const video = await resolveYoutubeVideo(query);
    const audio = await downloadYoutubeAudio(video);
    if (audio.buffer.length > MAX_AUDIO_BYTES) {
      throw new Error("Audio melebihi batas ukuran 64 MiB.");
    }

    const title = audio.title || video.title || "YouTube audio";
    const saved = await saveMediaCallAudio(title, audio.buffer);
    return reply(`Berhasil menambahkan **${title}** ke mediaCall/${saved.fileName}.`);
  } catch (error) {
    console.error("[ADD MEDIACALL] Gagal menyimpan audio:", error);
    return reply(`Gagal menambahkan musik ke mediaCall: ${error.message || error}`);
  }
};

handler.help = ["addmediacall <judul lagu|URL YouTube>"];
handler.tags = ["tools"];
handler.command = ["addmediacall",'addmc'];
handler.owner = true;

export default handler;

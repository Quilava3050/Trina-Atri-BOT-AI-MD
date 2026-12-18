import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const MAX_MEDIA_CALL_AUDIO_BYTES = 64 * 1024 * 1024;
const MEDIA_CALL_DIR = path.join(process.cwd(), "mediaCall");

const sanitizeMediaCallFilename = title => {
  const sanitized = String(title || "audio")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "")
    .trim()
    .replace(/[. ]+$/g, "")
    .slice(0, 120);
  const safeName = sanitized || "audio";
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(safeName)
    ? `_${safeName}`
    : safeName;
};

export const saveMediaCallAudio = async (title, audio) => {
  if (!Buffer.isBuffer(audio) || audio.length === 0) {
    throw new Error("Audio yang akan disimpan kosong atau tidak valid.");
  }
  if (audio.length > MAX_MEDIA_CALL_AUDIO_BYTES) {
    throw new Error("Audio melebihi batas ukuran 64 MiB.");
  }

  await mkdir(MEDIA_CALL_DIR, { recursive: true });
  const baseName = sanitizeMediaCallFilename(title);

  for (let suffix = 1; suffix <= 100; suffix += 1) {
    const numberedName = suffix === 1 ? baseName : `${baseName} (${suffix})`;
    const fileName = `${numberedName}.mp3`;
    const filePath = path.join(MEDIA_CALL_DIR, fileName);
    try {
      await writeFile(filePath, audio, { flag: "wx" });
      return { fileName, filePath, size: audio.length };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }

  throw new Error("Tidak bisa membuat nama file unik di folder mediaCall.");
};

import {
  addGalleryLayoutEditor,
  listGalleryLayoutEditors,
  removeGalleryLayoutEditor
} from "../../control/gallery-layout-access.js";

const normalizeEmail = value => String(value || "").trim().toLowerCase();
const isValidEmail = email =>
  email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

const usage = prefix =>
  `Cara pakai:\n` +
  `• ${prefix}whitemail add <email>\n` +
  `• ${prefix}whitemail del <email>\n` +
  `• ${prefix}whitemail list`;

const handler = async (m, { text, reply, usedPrefix }) => {
  if (m.isGroup) return reply("Gunakan .whitemail lewat chat pribadi dengan bot agar daftar email tidak tampil di grup.");

  const parts = String(text || "").trim().split(/\s+/).filter(Boolean);
  const first = (parts[0] || "").toLowerCase();
  const action = ["add", "del", "remove", "list"].includes(first)
    ? parts.shift().toLowerCase()
    : parts.length
      ? "add"
      : "help";

  if (action === "help") return reply(usage(usedPrefix));

  try {
    if (action === "list") {
      if (parts.length) return reply(usage(usedPrefix));
      const emails = await listGalleryLayoutEditors();
      if (!emails.length) return reply("Daftar editor galeri masih kosong.");
      return reply(
        `Daftar editor galeri (${emails.length}):\n` +
        emails.map((email, index) => `${index + 1}. ${email}`).join("\n")
      );
    }

    if (parts.length !== 1) return reply(usage(usedPrefix));
    const email = normalizeEmail(parts[0]);
    if (!isValidEmail(email)) return reply("Format email tidak valid.");

    if (action === "add") {
      const added = await addGalleryLayoutEditor(email);
      return reply(added
        ? `Berhasil memberi akses editor galeri ke ${email}.`
        : `${email} sudah terdaftar sebagai editor galeri.`);
    }

    const removed = await removeGalleryLayoutEditor(email);
    return reply(removed
      ? `Akses editor galeri untuk ${email} berhasil dihapus.`
      : `${email} tidak ditemukan di daftar editor galeri.`);
  } catch (error) {
    console.error("[WHITEMAIL] Gagal mengelola editor galeri:", error.message);
    return reply(`❌ Gagal mengelola akses editor: ${error.message}`);
  }
};

handler.help = ["whitemail add <email>", "whitemail del <email>", "whitemail list"];
handler.tags = ["owner"];
handler.command = ["whitemail"];
handler.owner = true;

export default handler;

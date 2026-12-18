import {
  handlePlaycallCommand,
  hasActivePlaycall
} from "../../control/playcall-client.js";

const handler = async (m, {
  sock,
  text,
  usedPrefix,
  command,
  reply,
  isOwner,
  isBotAdmin,
  getSettings,
  db
}) => {
  if (!m.isGroup) return reply("Playcall hanya bisa digunakan di grup.");

  const commandText = String(text || "").trim();
  if (/^setgroup$/i.test(commandText)) {
    if (!isOwner) return reply("Hanya pemilik bot yang bisa memilih grup Playcall.");
    if (hasActivePlaycall()) {
      return reply("Hentikan Playcall yang sedang berjalan sebelum mengganti grup.");
    }
    if (!isBotAdmin) {
      return reply("Jadikan bot admin di grup ini terlebih dahulu agar bisa mengambil tautan undangan.");
    }

    try {
      const [metadata, inviteCode] = await Promise.all([
        sock.groupMetadata(m.chat),
        sock.groupInviteCode(m.chat)
      ]);
      const selectedGroup = {
        jid: m.chat,
        name: metadata.subject || m.chat,
        inviteUrl: `https://chat.whatsapp.com/${inviteCode}`
      };
      await db("settings", "bot", "playcallGroup", JSON.stringify(selectedGroup));
      return reply(
        `Grup Playcall: *${selectedGroup.name}*\n` +
        `${selectedGroup.inviteUrl}\n` +
        "Perintah Playcall sekarang hanya aktif di grup ini."
      );
    } catch (error) {
      console.error("[PLAYCALL] Gagal memilih grup:", error);
      return reply(`Gagal memilih grup Playcall: ${error.message || error}`);
    }
  }

  let selectedGroup;
  try {
    const settings = await getSettings();
    selectedGroup = settings.playcallGroup
      ? JSON.parse(settings.playcallGroup)
      : null;
  } catch (error) {
    console.error("[PLAYCALL] Gagal membaca grup pilihan:", error);
    return reply("Gagal membaca pengaturan grup Playcall.");
  }

  if (!selectedGroup?.jid) {
    return reply(
      isOwner
        ? `Grup Playcall belum dipilih. Jalankan ${usedPrefix}${command} setgroup di grup tujuan.`
        : "Playcall belum disiapkan. Minta pemilik bot memilih grup Playcall."
    );
  }
  if (m.chat !== selectedGroup.jid) {
    return reply(
      `Playcall hanya tersedia di *${selectedGroup.name || "grup pilihan"}*:\n${selectedGroup.inviteUrl}`
    );
  }

  if (!commandText) {
    const baseCommand = `${usedPrefix}${command || "playcall"}`;
    return reply(
      `*Playcall*\n` +
      `1. Siapkan musik latar\n` +
      `2. Lihat antrean\n` +
      `3. Lagu saat ini\n` +
      `4. Jeda\n` +
      `5. Lanjutkan\n` +
      `6. Lewati lagu\n` +
      `7. Hentikan\n` +
      `8. Naikkan volume\n` +
      `9. Turunkan volume\n` +
      `Request lagu: ${baseCommand} <judul atau URL YouTube>\n` +
      (isOwner ? `Pilih grup: ${baseCommand} setgroup\n` : "") +
      `Setelah bot siap, mulai panggilan grup dari ponsel.`
    );
  }

  let normalizedCommandText = commandText;
  const numericOption = commandText.match(/^(\d+)$/);
  if (numericOption) {
    const option = Number(numericOption[1]);
    const actions = [
      "start", "queue", "nowplaying", "pause", "resume", "skip", "stop", "volup", "voldown"
    ];
    const action = actions[option - 1];

    if (!action) return reply(`Opsi tidak valid. Pilih angka 1-${actions.length}.`);
    normalizedCommandText = action;
  }

  const isPlaybackRequest = !/^(queue|nowplaying|pause|resume|skip|stop|volup|voldown)(?:\s|$)/i.test(normalizedCommandText);
  if (isPlaybackRequest) {
    await reply("Sedang menyiapkan Playcall...");
  }

  try {
    const result = await handlePlaycallCommand(m.chat, normalizedCommandText, sock);
    if (result) return reply(result);
  } catch (error) {
    console.error("[PLAYCALL] Gagal menjalankan perintah:", error);
    return reply(`Playcall gagal: ${error.message || error}\nGunakan ${usedPrefix}playcall untuk melihat cara pakai.`);
  }
};

handler.help = [
  "playcall start",
  "playcall setgroup",
  "playcall <judul lagu|URL YouTube>",
  "playcall volup",
  "playcall voldown",
  "playcall 1|2|3|4|5|6|7|8|9"
];
handler.tags = ["tools"];
handler.command = ["playcall", "pcall"];
handler.group = true;

export default handler;

import { generateWAMessageFromContent } from "@whiskeysockets/baileys";
import { getInitiativeConfig, saveInitiativeConfig } from "../../control/initiative.js";

const formatChatList = groups => groups.length
  ? groups.map((chat, index) => `${index + 1}. ${chat}`).join("\n")
  : "Belum ada grup yang dipilih.";

const sendSiMenu = async (m, sock, usedPrefix, triggerEnabled, config) => {
  const opener = config.opener === "random"
    ? "Acak"
    : config.opener === "atri" ? "Atri" : "Trina";
  const command = `${usedPrefix}si`;
  const rows = [
    {
      title: `AI Trina + Atri: ${triggerEnabled ? "ON" : "OFF"}`,
      description: `Pilih untuk ${triggerEnabled ? "mematikan" : "mengaktifkan"} AI`,
      id: `${command} ${triggerEnabled ? "off" : "on"}`
    },
    {
      title: `Inisiatif private: ${config.privateEnabled ? "ON" : "OFF"}`,
      description: `Pilih untuk ${config.privateEnabled ? "mematikan" : "mengaktifkan"} inisiatif private`,
      id: `${command} inisiatif private ${config.privateEnabled ? "off" : "on"}`
    },
    {
      title: `Inisiatif grup: ${config.groupsEnabled ? "ON" : "OFF"}`,
      description: `Pilih untuk ${config.groupsEnabled ? "mematikan" : "mengaktifkan"} inisiatif grup`,
      id: `${command} inisiatif grup ${config.groupsEnabled ? "off" : "on"}`
    },
    {
      title: "Pilih grup ini",
      description: "Tambahkan grup ini ke target inisiatif",
      id: `${command} inisiatif grup pilih`
    },
    {
      title: "Hapus grup ini",
      description: "Keluarkan grup ini dari target inisiatif",
      id: `${command} inisiatif grup hapus`
    },
    {
      title: "Daftar grup terpilih",
      description: "Lihat grup target inisiatif",
      id: `${command} inisiatif grup daftar`
    },
    {
      title: `Pemulai: ${opener}`,
      description: "Ganti pemulai obrolan inisiatif",
      id: `${command} inisiatif pemulai pilih`
    },
    {
      title: "Bantuan inisiatif",
      description: "Lihat semua perintah inisiatif",
      id: `${command} inisiatif bantuan`
    }
  ];
  const message = generateWAMessageFromContent(m.chat, {
    interactiveMessage: {
      body: {
        text:
          `╭─「 *SUPER INTELLIGENT* 」\n` +
          `│ AI Trina + Atri: *${triggerEnabled ? "ON" : "OFF"}*\n` +
          `│ Inisiatif private: *${config.privateEnabled ? "ON" : "OFF"}*\n` +
          `│ Inisiatif grup: *${config.groupsEnabled ? "ON" : "OFF"}*\n` +
          `│ Pemulai: *${opener}*\n` +
          `│ Jadwal: *3 sesi acak/hari, 10.00–21.00 WIB*\n` +
          `╰─\n\nPilih pengaturan dari menu, atau gunakan:\n` +
          `• ${command} on/off — AI\n` +
          `• ${command} inisiatif bantuan — semua command inisiatif`
      },
      footer: { text: "Menu pengaturan Trina & Atri" },
      nativeFlowMessage: {
        buttons: [{
          name: "single_select",
          buttonParamsJson: JSON.stringify({
            title: "Pengaturan SI",
            sections: [
              { title: "AI Trina + Atri", rows: rows.slice(0, 1) },
              { title: "Inisiatif", rows: rows.slice(1, 7) },
              { title: "Bantuan", rows: rows.slice(7) }
            ]
          })
        }],
        messageParamsJson: "{}",
        messageVersion: 1
      }
    }
  }, { quoted: m });

  await sock.relayMessage(m.chat, message.message, { messageId: message.key.id });
};

const handleInitiative = async (m, args, usedPrefix, sock) => {
  const config = await getInitiativeConfig();
  const section = (args[1] || "status").toLowerCase();
  const action = (args[2] || "").toLowerCase();
  const command = `${usedPrefix}si inisiatif`;

  if (section === "status") {
    const opener = config.opener === "random"
      ? "Acak"
      : config.opener === "atri" ? "Atri" : "Trina";
    return m.reply([
      "*Inisiatif Trina & Atri*",
      `Private: *${config.privateEnabled ? "ON" : "OFF"}*`,
      `Grup: *${config.groupsEnabled ? "ON" : "OFF"}*`,
      `Pemulai: *${opener}*`,
      "Jadwal: *3 sesi acak per hari, pukul 10.00–21.00 WIB*",
      "",
      "*Grup terpilih (maksimal 2):*",
      formatChatList(config.groups),
      "",
      `Gunakan ${command} bantuan untuk melihat perintah.`
    ].join("\n"));
  }

  if (section === "bantuan" || section === "help") {
    return m.reply([
      "*Pengaturan Inisiatif Trina & Atri*",
      `• ${command} private on|off`,
      `• ${command} grup pilih — jalankan di grup yang ingin dipilih`,
      `• ${command} grup hapus — jalankan di grup terpilih`,
      `• ${command} grup on|off`,
      `• ${command} grup daftar`,
      `• ${command} pemulai random|trina|atri`,
      `• ${command} status`,
      `• ${command} off — matikan private dan grup`
    ].join("\n"));
  }

  if (section === "off") {
    config.privateEnabled = false;
    config.groupsEnabled = false;
    await saveInitiativeConfig(config);
    return m.reply("Inisiatif Trina & Atri dimatikan di private dan grup.");
  }

  if (section === "private") {
    if (!["on", "off"].includes(action)) {
      return m.reply(`Gunakan: ${command} private on|off`);
    }
    config.privateEnabled = action === "on";
    if (config.privateEnabled) config.privateJid = m.sender;
    await saveInitiativeConfig(config);
    return m.reply(`Inisiatif private berhasil di-${action.toUpperCase()}.`);
  }

  if (section === "grup" || section === "group") {
    if (action === "pilih" || action === "tambah") {
      if (!m.isGroup) return m.reply("Jalankan perintah ini di grup yang ingin dipilih.");
      if (!config.groups.includes(m.chat) && config.groups.length >= 2) {
        return m.reply("Maksimal hanya 2 grup yang bisa dipilih. Hapus salah satu grup dulu.");
      }
      if (!config.groups.includes(m.chat)) config.groups.push(m.chat);
      config.groupsEnabled = true;
      await saveInitiativeConfig(config);
      return m.reply(`Grup ini dipilih dan inisiatif grup diaktifkan.\n\nGrup terpilih:\n${formatChatList(config.groups)}`);
    }

    if (action === "hapus" || action === "remove") {
      if (!m.isGroup) return m.reply("Jalankan perintah ini di grup terpilih.");
      config.groups = config.groups.filter(chat => chat !== m.chat);
      if (!config.groups.length) config.groupsEnabled = false;
      await saveInitiativeConfig(config);
      return m.reply(`Grup ini dihapus dari pilihan.\n\nGrup terpilih:\n${formatChatList(config.groups)}`);
    }

    if (action === "daftar" || action === "list") {
      return m.reply(`*Grup terpilih (maksimal 2):*\n${formatChatList(config.groups)}`);
    }

    if (action === "on" || action === "off") {
      if (action === "on" && !config.groups.length) {
        return m.reply(`Pilih grup dulu dengan menjalankan ${command} grup pilih di dalam grup.`);
      }
      config.groupsEnabled = action === "on";
      await saveInitiativeConfig(config);
      return m.reply(`Inisiatif grup berhasil di-${action.toUpperCase()}.`);
    }

    return m.reply(`Gunakan: ${command} grup pilih|hapus|daftar|on|off`);
  }

  if (section === "pemulai" || section === "opener") {
    if (action === "menu" || action === "pilih") {
      const rows = [
        { title: "Acak", description: "Pilih Trina atau Atri secara acak", id: `${usedPrefix}si inisiatif pemulai random` },
        { title: "Trina", description: "Trina memulai obrolan", id: `${usedPrefix}si inisiatif pemulai trina` },
        { title: "Atri", description: "Atri memulai obrolan", id: `${usedPrefix}si inisiatif pemulai atri` }
      ];
      const message = generateWAMessageFromContent(m.chat, {
        interactiveMessage: {
          body: { text: "Pilih karakter yang akan memulai obrolan inisiatif." },
          footer: { text: "Pengaturan pemulai" },
          nativeFlowMessage: {
            buttons: [{
              name: "single_select",
              buttonParamsJson: JSON.stringify({
                title: "Pilih pemulai",
                sections: [{ title: "Karakter", rows }]
              })
            }],
            messageParamsJson: "{}",
            messageVersion: 1
          }
        }
      }, { quoted: m });
      return sock.relayMessage(m.chat, message.message, { messageId: message.key.id });
    }
    const opener = action === "acak" ? "random" : action;
    if (!["random", "trina", "atri"].includes(opener)) {
      return m.reply(`Gunakan: ${command} pemulai random|trina|atri`);
    }
    config.opener = opener;
    await saveInitiativeConfig(config);
    const label = opener === "random" ? "acak" : opener === "atri" ? "Atri" : "Trina";
    return m.reply(`Karakter pembuka diatur ke *${label}*.`);
  }

  return m.reply(`Perintah tidak dikenali. Ketik ${command} bantuan.`);
};

const handler = async (m, { args, usedPrefix, db, sock }) => {
  const action = (args[0] || "status").toLowerCase();

  if (action === "inisiatif") {
    return handleInitiative(m, args, usedPrefix, sock);
  }

  if (action === "status") {
    const config = await getInitiativeConfig();
    return sendSiMenu(m, sock, usedPrefix, global.triggerTrinaEnabled, config);
  }

  if (!["on", "off"].includes(action)) {
    return m.reply(
      `Cara penggunaan:\n` +
      `• ${usedPrefix}si on\n` +
      `• ${usedPrefix}si off\n` +
      `• ${usedPrefix}si status\n` +
      `• ${usedPrefix}si inisiatif bantuan\n\n` +
      `Sistem ini mengaktifkan AI Trina dan Atri serta mengatur fitur inisiatif.`
    );
  }

  const enabled = action === "on";
  if (global.triggerTrinaEnabled === enabled) {
    return m.reply(`Fitur AI Trina + Atri sudah *${enabled ? "ON" : "OFF"}*.`);
  }

  try {
    await db("settings", "bot", "triggerTrina", enabled ? 1 : 0);
    global.triggerTrinaEnabled = enabled;
    return m.reply(`Fitur AI Trina + Atri berhasil di-*${enabled ? "ON" : "OFF"}*.`);
  } catch (error) {
    console.error("[AI CHARACTER TOGGLE] Gagal menyimpan pengaturan:", error);
    return m.reply("Gagal menyimpan pengaturan AI Trina + Atri ke database.");
  }
};

handler.help = ["si <on|off|status|inisiatif>"];
handler.tags = ["owner"];
handler.command = ["trina", "trinai", "atri", "si"];
handler.owner = true;

export default handler;

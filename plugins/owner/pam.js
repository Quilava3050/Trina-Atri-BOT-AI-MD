import {
  grantPamPermission,
  isDelegableOwnerCommand,
  normalizePamJid,
  revokePamPermission
} from "../../control/pam-permissions.js";
import { getPamFeatureCommands } from "../../control/plugins.js";

const highImpactCommands = new Set([
  "eval",
  "q",
  "ambilq",
  "=>",
  "$",
  "run",
  "runfile",
  "addplugin",
  "addplugins",
  "addp",
  "saveplugin",
  "saveplugins",
  "svp",
  "sp",
  "get-file",
  "ambilfile",
  "file",
  "dlfile"
]);

const getQuotedTarget = m =>
  m.quoted?.sender ||
  m.quoted?.key?.participant ||
  m.quoted?.key?.senderPn ||
  m.quoted?.participant ||
  m.msg?.contextInfo?.participant;

const resolveTargetJid = async (target, sock, m) => {
  if (!target) return null;
  let value = String(target).trim();
  if (typeof sock.decodeJid === "function") {
    value = sock.decodeJid(value) || value;
  }

  if (!value.endsWith("@lid")) return normalizePamJid(value);

  const candidates = [];
  const lidMapping = sock.signalRepository?.lidMapping || sock.lidMapping;
  if (typeof lidMapping?.getPNForLID === "function") {
    try {
      candidates.push(await lidMapping.getPNForLID(value));
    } catch (error) {
      console.warn("[PAM] Gagal resolve LID melalui mapping:", error?.message || error);
    }
  }

  if (m.isGroup && typeof sock.groupMetadata === "function") {
    try {
      const metadata = await sock.groupMetadata(m.chat);
      const participant = metadata.participants?.find(item =>
        [item.lid, item.id, item.jid, item.phoneNumber].some(
          id => String(id || "") === value
        )
      );
      candidates.push(
        participant?.jid,
        participant?.phoneNumber,
        participant?.full?.jid,
        participant?.full?.phoneNumber
      );
    } catch (error) {
      console.warn("[PAM] Gagal mencari nomor target di grup:", error?.message || error);
    }
  }

  return candidates.map(normalizePamJid).find(Boolean) || null;
};

const getTarget = (m, args) =>
  m.mentionedJid?.[0] ||
  args.slice(1).join(" ").trim() ||
  getQuotedTarget(m);

const handler = async (m, { sock, args, command, reply, usedPrefix }) => {
  const feature = String(args[0] || "").trim().toLowerCase();
  if (command === "pam" && (!feature || feature === "list")) {
    const features = getPamFeatureCommands();
    return reply(
      `*Command owner yang bisa diberi akses satu per satu:*\n` +
      `${features.join(", ") || "Belum ada fitur yang tersedia."}\n\n` +
      `Gunakan: ${usedPrefix}pam <command> <nomor/tag/reply>\n` +
      `Command pam/delpam dan pengelolaan owner hanya bisa digunakan owner.`
    );
  }

  if (!feature || !isDelegableOwnerCommand(feature) ||
      !getPamFeatureCommands().includes(feature)) {
    return reply(
      `Fitur owner tidak valid atau tidak dapat didelegasikan.\n` +
      `Lihat daftar dengan: ${usedPrefix}pam list`
    );
  }

  const rawTarget = getTarget(m, args);
  if (!rawTarget) {
    return reply(`Contoh: ${usedPrefix}${command} ${feature} 60123456789`);
  }

  try {
    const targetJid = await resolveTargetJid(rawTarget, sock, m);
    if (!targetJid) {
      return reply("Nomor target tidak valid atau LID-nya tidak bisa dipetakan ke nomor WhatsApp.");
    }

    if (command === "pam") {
      const added = grantPamPermission(targetJid, feature);
      const elevatedAccessWarning = highImpactCommands.has(feature)
        ? "\n⚠️ Akses ini memberi kemampuan tingkat tinggi. Berikan hanya kepada orang yang benar-benar dipercaya."
        : "";
      return reply(added
        ? `Akses command *${feature}* diberikan ke ${targetJid}.\nAkses ini tidak menjadikan target owner.${elevatedAccessWarning}`
        : `${targetJid} sudah memiliki akses fitur *${feature}*.`);
    }

    const removed = revokePamPermission(targetJid, feature);
    return reply(removed
      ? `Akses fitur *${feature}* dihapus dari ${targetJid}.`
      : `${targetJid} tidak memiliki akses fitur *${feature}*.`);
  } catch (error) {
    console.error(`[PAM] Gagal ${command === "pam" ? "memberi" : "menghapus"} akses:`, error);
    return reply(`❌ Gagal memperbarui izin: ${error.message || error}`);
  }
};

handler.help = ["pam <fitur> <nomor/tag/reply>", "delpam <fitur> <nomor/tag/reply>"];
handler.tags = ["owner"];
handler.command = ["pam", "delpam"];
handler.owner = true;

export default handler;

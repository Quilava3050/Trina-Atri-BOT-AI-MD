import { spawn } from "node:child_process";
import {
  backupBotToGithub,
  updateBotFromGithub
} from "../../control/github-bot-sync.js";

const scheduleRestart = () => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, process.argv.slice(1), {
    cwd: process.cwd(),
    detached: true,
    stdio: "inherit"
  });
  child.once("spawn", () => {
    child.unref();
    setTimeout(() => process.exit(0), 1500);
    resolve();
  });
  child.once("error", reject);
});

const progressBar = (current, total) => {
  const ratio = total > 0 ? Math.min(current / total, 1) : 0;
  const filled = Math.round(ratio * 16);
  return `[${"#".repeat(filled)}${"-".repeat(16 - filled)}] ${Math.round(ratio * 100)}%`;
};

// Satu pesan progress yang di-edit berkala, bukan spam pesan baru tiap tahap.
// Kiriman diserialkan lewat antrean promise: tahap berikutnya tidak boleh
// mengirim pesan baru selagi pesan pertama belum selesai terkirim.
const createProgressReporter = (sock, m, title) => {
  let messageKey = null;
  let lastEditAt = 0;
  let lastText = "";
  let pending = null;
  let pendingTimer = null;
  let queue = Promise.resolve();

  const render = ({ message, current, total }) =>
    `${title}\n${progressBar(current, total)}\n${message}`;

  const flush = text => {
    queue = queue.then(async () => {
      if (!sock || text === lastText) return;
      lastText = text;
      lastEditAt = Date.now();
      try {
        if (!messageKey) {
          const sent = await sock.sendMessage(m.chat, { text }, { quoted: m });
          messageKey = sent?.key || null;
        } else {
          await sock.sendMessage(m.chat, { text, edit: messageKey });
        }
      } catch {
        // Edit gagal (mis. pesan terlalu lama) tidak boleh menggagalkan sync.
      }
    });
    return queue;
  };

  const schedulePending = () => {
    if (pendingTimer) return;
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      if (pending) {
        const text = pending;
        pending = null;
        void flush(text);
      }
    }, 1500);
    pendingTimer.unref?.();
  };

  return {
    onProgress: progress => {
      const text = render(progress);
      if (Date.now() - lastEditAt < 1500 && lastText) {
        pending = text;
        schedulePending();
        return;
      }
      pending = null;
      void flush(text);
    },
    finish: async text => {
      pending = null;
      if (pendingTimer) clearTimeout(pendingTimer);
      await flush(text);
      return Boolean(messageKey);
    }
  };
};

const STATUS_ICON = { added: "[+]", modified: "[~]", deleted: "[-]" };
const MAX_LISTED_CHANGES = 30;

const formatChanges = (changes = []) => {
  if (!changes.length) return "";
  const lines = changes.slice(0, MAX_LISTED_CHANGES).map(change => {
    const stats = change.binary
      ? "biner"
      : `+${change.addedLines} -${change.removedLines}`;
    return `${STATUS_ICON[change.status] || "•"} ${change.path} (${stats})`;
  });
  if (changes.length > MAX_LISTED_CHANGES) {
    lines.push(`...dan ${changes.length - MAX_LISTED_CHANGES} file lain`);
  }
  return `\n${lines.join("\n")}`;
};

const formatTotals = result =>
  `Total: ${result.changedFiles} file, +${result.addedLines || 0} baris, -${result.removedLines || 0} baris`;

const handler = async (m, { sock, text, command, reply }) => {
  const alias = String(command || "").toLowerCase();
  const tokens = String(text || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const action = alias === "ghbackup"
    ? "backup"
    : alias === "ghupdate"
      ? "update"
      : tokens[0] || "";
  const force = action === "update" && tokens.includes("force");

  if (!["backup", "update"].includes(action)) {
    return reply(
      "Gunakan:\n" +
      "• .githubsync backup — simpan snapshot file bot ke GitHub\n" +
      "• .githubsync update — ambil update terbaru dari GitHub\n" +
      "• .githubsync update force / .ghupdate force — paksa update, file lokal ditimpa versi GitHub\n" +
      "Alias: .ghbackup / .ghupdate\n\n" +
      "Keduanya menampilkan file yang berubah beserta baris +/- dan progress.\n" +
      "Update yang hanya menyentuh plugins/ tidak restart (auto-reload), " +
      "perubahan control/index/handler dan sejenisnya restart otomatis."
    );
  }

  if (action === "backup") {
    const progress = createProgressReporter(sock, m, "Backup ke GitHub");
    progress.onProgress({ message: "Memulai backup", current: 0, total: 1 });
    try {
      const result = await backupBotToGithub({ onProgress: progress.onProgress });
      const text = result.changedFiles
        ? `Backup selesai ke branch *${result.branch}*.\n${formatTotals(result)}` +
          `${formatChanges(result.changes)}\nCommit: ${result.commitSha.slice(0, 7)}`
        : `File bot sudah sama dengan GitHub. Branch *${result.branch}* tidak perlu perubahan baru.`;
      if (!(await progress.finish(text))) return reply(text);
      return;
    } catch (error) {
      console.error("[GITHUB SYNC] Backup gagal:", error.message);
      const text = `Backup gagal: ${error.message}`;
      if (!(await progress.finish(text))) return reply(text);
      return;
    }
  }

  const progress = createProgressReporter(sock, m, "Update dari GitHub");
  progress.onProgress({ message: "Memulai update", current: 0, total: 1 });
  try {
    const result = await updateBotFromGithub({ onProgress: progress.onProgress, force });
    if (!result.changedFiles) {
      const text = `Bot sudah memakai versi terbaru dari branch *${result.branch}*.`;
      if (!(await progress.finish(text))) return reply(text);
      return;
    }

    let text =
      `Update selesai dari branch *${result.branch}*.\n${formatTotals(result)}` +
      formatChanges(result.changes);
    if (result.dependenciesInstalled) text += "\nDependency berhasil dipasang.";

    if (!result.needsRestart) {
      text += "\nHanya plugin yang berubah, auto-reload tanpa restart.";
      if (!(await progress.finish(text))) return reply(text);
      return;
    }

    const reasons = (result.restartReasons || []).slice(0, 5);
    text += `\nRestart bot karena perubahan di luar plugins/${reasons.length ? `:\n${reasons.map(path => `• ${path}`).join("\n")}` : " (dependency)"}`;
    if ((result.restartReasons || []).length > reasons.length) {
      text += `\n...dan ${result.restartReasons.length - reasons.length} file lain`;
    }
    if (!(await progress.finish(text))) await reply(text);
    try {
      await scheduleRestart();
    } catch (error) {
      console.error("[GITHUB SYNC] Gagal memulai ulang bot:", error.message);
      return reply(`File sudah diperbarui, tetapi restart otomatis gagal: ${error.message}`);
    }
  } catch (error) {
    console.error("[GITHUB SYNC] Update gagal:", error.message);
    const text = `Update gagal: ${error.message}`;
    if (!(await progress.finish(text))) return reply(text);
  }
};

handler.help = ["githubsync backup", "githubsync update", "githubsync update force", "ghbackup", "ghupdate", "ghupdate force"];
handler.tags = ["owner"];
handler.command = ["githubsync", "ghbackup", "ghupdate"];
handler.owner = true;

export default handler;

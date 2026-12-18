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

const handler = async (m, { text, command, reply }) => {
  const alias = String(command || "").toLowerCase();
  const action = alias === "ghbackup"
    ? "backup"
    : alias === "ghupdate"
      ? "update"
      : String(text || "").trim().toLowerCase();

  if (!["backup", "update"].includes(action)) {
    return reply(
      "Gunakan:\n" +
      "• .githubsync backup — simpan snapshot file bot ke GitHub\n" +
      "• .githubsync update — ambil update terbaru dan restart bot\n" +
      "Alias: .ghbackup / .ghupdate"
    );
  }

  if (action === "backup") {
    await reply("⏳ Membuat backup file bot ke GitHub...");
    try {
      const result = await backupBotToGithub();
      return reply(
        result.changedFiles
          ? `✅ Backup selesai: ${result.changedFiles} perubahan tersimpan di branch *${result.branch}*.\nCommit: ${result.commitSha.slice(0, 7)}`
          : `✅ File bot sudah sama dengan GitHub. Branch *${result.branch}* tidak perlu perubahan baru.`
      );
    } catch (error) {
      console.error("[GITHUB SYNC] Backup gagal:", error.message);
      return reply(`❌ Backup gagal: ${error.message}`);
    }
  }

  await reply("⏳ Memeriksa dan mengambil update dari GitHub...");
  try {
    const result = await updateBotFromGithub();
    if (!result.changedFiles) {
      return reply(`✅ Bot sudah memakai versi terbaru dari branch *${result.branch}*.`);
    }
    await reply(
      `✅ ${result.changedFiles} file diperbarui dari branch *${result.branch}*.` +
      (result.dependenciesInstalled ? "\nDependency berhasil dipasang." : "") +
      "\nMenyiapkan restart bot..."
    );
    try {
      await scheduleRestart();
    } catch (error) {
      console.error("[GITHUB SYNC] Gagal memulai ulang bot:", error.message);
      return reply(`File sudah diperbarui, tetapi restart otomatis gagal: ${error.message}`);
    }
  } catch (error) {
    console.error("[GITHUB SYNC] Update gagal:", error.message);
    return reply(`❌ Update gagal: ${error.message}`);
  }
};

handler.help = ["githubsync backup", "githubsync update", "ghbackup", "ghupdate"];
handler.tags = ["owner"];
handler.command = ["githubsync", "ghbackup", "ghupdate"];
handler.owner = true;

export default handler;

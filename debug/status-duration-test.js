const { execFileSync } = await import("node:child_process");
const { existsSync, mkdtempSync, readFileSync, rmSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const sendStatusDurationTests = async ({
  conn = global.conn,
  durations = [30, 60],
  audience = [m?.sender].filter(Boolean)
} = {}) => {
  if (!conn?.sendMessage || !conn?.user?.id) {
    throw new Error("Client WhatsApp belum siap untuk mengirim Status.");
  }
  if (!Array.isArray(audience) || audience.length === 0) {
    throw new Error("Daftar penerima uji Status kosong.");
  }
  if (
    !Array.isArray(durations) ||
    durations.length === 0 ||
    durations.some(duration =>
      !Number.isInteger(duration) || duration < 1 || duration > 60
    )
  ) {
    throw new Error("Durasi uji harus berupa angka bulat dari 1 sampai 60 detik.");
  }

  const ffmpegModule = await import("@ffmpeg-installer/ffmpeg");
  const ffmpegPath = ffmpegModule.default?.path;
  if (!ffmpegPath || !existsSync(ffmpegPath)) {
    throw new Error("Binary FFmpeg tidak ditemukan.");
  }
  const results = [];

  for (const [index, duration] of durations.entries()) {
    const tempDir = mkdtempSync(join(tmpdir(), "status-duration-test-"));
    const videoPath = join(tempDir, `${duration}s.mp4`);

    try {
      execFileSync(ffmpegPath, [
        "-hide_banner",
        "-loglevel", "error",
        "-y",
        "-f", "lavfi",
        "-i", "testsrc2=size=720x1280:rate=25",
        "-f", "lavfi",
        "-i", "sine=frequency=440:sample_rate=44100",
        "-t", String(duration),
        "-map", "0:v:0",
        "-map", "1:a:0",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-b:a", "96k",
        "-ar", "44100",
        "-movflags", "+faststart",
        videoPath
      ], { stdio: "ignore" });

      const video = readFileSync(videoPath);
      const sent = await conn.sendMessage(
        "status@broadcast",
        { video, caption: `Tes durasi Status: ${duration} detik` },
        { statusJidList: audience }
      );
      results.push({
        duration,
        messageId: sent?.key?.id || null,
        videoBytes: video.length,
        sent: true
      });
    } catch (error) {
      results.push({
        duration,
        sent: false,
        error: error?.message || String(error)
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }

    if (index < durations.length - 1) await sleep(2000);
  }

  return results;
};

const results = await sendStatusDurationTests({ conn: global.conn || sock });
await reply(JSON.stringify(results, null, 2));

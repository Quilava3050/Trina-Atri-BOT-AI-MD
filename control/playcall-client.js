import axios from "axios";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import yts from "yt-search";

const MAX_QUEUE_SIZE = 10;
const MAX_AUDIO_BYTES = 64 * 1024 * 1024;
const VOLUME_STEP_DB = 2;
const MIN_VOLUME_DB = -18;
const MAX_VOLUME_DB = 6;
const FRAME_SAMPLES = 960;
const FRAME_BYTES = FRAME_SAMPLES * Float32Array.BYTES_PER_ELEMENT;
const MEDIA_CALL_DIR = path.join(process.cwd(), "mediaCall");
const AMBIENT_AUDIO_EXTENSIONS = new Set([
  ".aac",
  ".flac",
  ".m4a",
  ".mp3",
  ".oga",
  ".ogg",
  ".opus",
  ".wav"
]);
const YOUTUBE_HOSTS = new Set([
  "youtu.be",
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com"
]);
const sessions = new Map();
const sessionsByCallId = new Map();

export const hasActivePlaycall = () =>
  [...sessions.values()].some(session => !session.stopped);

let client = null;
let clientConnected = false;
let startupPromise = null;
let ffmpegPath = null;

const logError = (label, error) => {
  console.error(label, error?.message || error);
};

const sendNotice = async (session, text) => {
  try {
    await session.sock.sendMessage(session.groupJid, { text });
  } catch (error) {
    logError("[PLAYCALL] Gagal mengirim notifikasi grup:", error);
  }
};

const validateYoutubeUrl = value => {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    throw new Error("URL YouTube tidak valid.");
  }
  if (url.protocol !== "https:" || !YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error("Sumber lagu harus berupa URL HTTPS dari YouTube.");
  }
  return url.toString();
};

const resolveTrack = async query => {
  const input = String(query || "").trim();
  if (!input) throw new Error("Masukkan judul lagu atau URL YouTube.");

  if (/^https?:\/\//i.test(input)) {
    const url = validateYoutubeUrl(input);
    return { url, title: url };
  }

  const result = await yts(input);
  const video = result?.videos?.find(item => item?.url && item?.title);
  if (!video) throw new Error(`Lagu tidak ditemukan untuk "${input}".`);
  return {
    url: validateYoutubeUrl(video.url),
    title: video.title
  };
};

const downloadYoutubeAudio = async track => {
  const apiKey = String(global.zansxart || "").trim();
  if (!apiKey) throw new Error("API key Zansxart belum dikonfigurasi.");

  const response = await axios.get("https://api.zansxart.me/api/download/ytmp3", {
    params: { url: track.url },
    headers: { "X-API-Key": apiKey },
    responseType: "arraybuffer",
    timeout: 120_000,
    maxContentLength: MAX_AUDIO_BYTES,
    maxBodyLength: MAX_AUDIO_BYTES
  });
  const contentType = String(response.headers?.["content-type"] || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const buffer = Buffer.from(response.data || []);

  if (contentType.includes("json") || contentType.startsWith("text/")) {
    let payload;
    try {
      payload = JSON.parse(buffer.toString("utf8"));
    } catch {
      throw new Error("API Zansxart tidak mengembalikan file audio.");
    }
    throw new Error(
      `API Zansxart menolak unduhan: ${payload?.message || payload?.hint || "respons bukan audio"}.`
    );
  }
  if (!contentType.startsWith("audio/") && contentType !== "application/octet-stream") {
    throw new Error(`Tipe audio tidak didukung: ${contentType || "tidak diketahui"}.`);
  }
  if (!buffer.length) throw new Error("Audio hasil unduhan kosong.");
  if (buffer.length > MAX_AUDIO_BYTES) {
    throw new Error("Audio melebihi batas ukuran 64 MiB.");
  }

  const audioPath = path.join(os.tmpdir(), `trina-playcall-${randomUUID()}.audio`);
  await writeFile(audioPath, buffer);
  return audioPath;
};

const removeAudioFile = async track => {
  if (!track?.audioPath || track.isAmbient) return;
  const audioPath = track.audioPath;
  track.audioPath = null;
  try {
    await unlink(audioPath);
  } catch (error) {
    if (error.code !== "ENOENT") {
      logError("[PLAYCALL] Gagal menghapus file audio sementara:", error);
    }
  }
};

const loadAmbientTracks = async () => {
  await mkdir(MEDIA_CALL_DIR, { recursive: true });
  const entries = await readdir(MEDIA_CALL_DIR, { withFileTypes: true });
  return entries
    .filter(entry =>
      entry.isFile() &&
      AMBIENT_AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
    )
    .map(entry => ({
      title: entry.name,
      audioPath: path.join(MEDIA_CALL_DIR, entry.name),
      isAmbient: true
    }));
};

const shuffleTracks = tracks => {
  const shuffled = [...tracks];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }
  return shuffled;
};

const nextAmbientTrack = session => {
  const availableTracks = session.ambientLibrary.filter(
    track => !session.failedAmbientPaths.has(track.audioPath)
  );
  if (!availableTracks.length) return null;

  if (!session.ambientCycle.length) {
    session.ambientCycle = shuffleTracks(availableTracks);
    if (
      session.ambientCycle.length > 1 &&
      session.ambientCycle[0].audioPath === session.lastAmbientPath
    ) {
      [session.ambientCycle[0], session.ambientCycle[1]] =
        [session.ambientCycle[1], session.ambientCycle[0]];
    }
  }

  const track = session.ambientCycle.shift();
  session.lastAmbientPath = track.audioPath;
  return track;
};

const stopTranscoder = session => {
  if (session.pumpTimer) clearTimeout(session.pumpTimer);
  session.pumpTimer = null;
  const transcoder = session.transcoder;
  session.transcoder = null;
  if (transcoder && transcoder.exitCode === null && !transcoder.killed) {
    transcoder.kill();
  }
};

const setExternalAudioMode = (session, enabled) => {
  if (!session.callId || session.externalAudioMode === enabled) return;
  client.voip.setExternalAudioMode(session.callId, enabled);
  session.externalAudioMode = enabled;
};

const clearLiveAudio = session => {
  if (!session.externalAudioMode) return;
  setExternalAudioMode(session, false);
  setExternalAudioMode(session, true);
};

const deleteSession = async session => {
  if (sessions.get(session.groupJid) === session) sessions.delete(session.groupJid);
  if (session.callId) sessionsByCallId.delete(session.callId);
  session.stopped = true;
  session.playbackGeneration += 1;
  stopTranscoder(session);

  const tracks = [...session.queue];
  if (session.current) tracks.push(session.current);
  session.queue.length = 0;
  session.current = null;
  await Promise.all(tracks.map(removeAudioFile));

  if (session.externalAudioMode && session.callId) {
    try {
      setExternalAudioMode(session, false);
    } catch (error) {
      logError("[PLAYCALL] Gagal menutup mode audio panggilan:", error);
    }
  }
};

const schedulePump = session => {
  if (session.pumpTimer || session.paused) return;
  session.pumpTimer = setTimeout(() => {
    session.pumpTimer = null;
    session.pumpAudio?.();
  }, 20);
};

const feedAudioFrame = (session, callId, frame) => {
  const samples = new Float32Array(frame.buffer, frame.byteOffset, FRAME_SAMPLES);
  const gain = 10 ** (session.volumeDb / 20);

  if (session.volumeDb > 0) {
    for (let index = 0; index < samples.length; index += 1) {
      const sample = samples[index] * gain;
      const magnitude = Math.abs(sample);
      samples[index] = magnitude > 0.95
        ? Math.sign(sample) * (0.95 + 0.05 * Math.tanh((magnitude - 0.95) / 0.05))
        : sample;
    }
  } else if (session.volumeDb < 0) {
    for (let index = 0; index < samples.length; index += 1) {
      samples[index] *= gain;
    }
  }

  client.voip.feedLiveAudio(callId, samples);
};

const startTrackStream = (session, track, generation) => {
  const callId = session.callId;
  const transcoder = spawn(ffmpegPath, [
    "-hide_banner",
    "-loglevel", "error",
    "-re",
    "-i", track.audioPath,
    "-vn",
    "-af", "acompressor=threshold=0.125:ratio=2:attack=20:release=250:makeup=1.2,alimiter=limit=0.95:level=disabled",
    "-f", "f32le",
    "-ar", "16000",
    "-ac", "1",
    "pipe:1"
  ], { stdio: ["ignore", "pipe", "pipe"] });

  session.transcoder = transcoder;
  session.pendingPcm = Buffer.alloc(0);
  session.streamEnded = false;
  session.streamError = null;

  const isCurrent = () =>
    !session.stopped &&
    session.current === track &&
    session.playbackGeneration === generation;

  const finishTrack = async () => {
    if (!isCurrent()) return;
    if (session.finalizingTrack) return;
    session.finalizingTrack = true;
    session.current = null;
    session.transcoder = null;
    session.finalizingTrack = false;
    await removeAudioFile(track);
    clearLiveAudio(session);
    void startNextTrack(session);
  };

  const failTrack = async error => {
    if (!isCurrent()) return;
    session.playbackGeneration += 1;
    session.current = null;
    session.transcoder = null;
    stopTranscoder(session);
    await removeAudioFile(track);
    clearLiveAudio(session);
    logError(`[PLAYCALL] Gagal memutar "${track.title}":`, error);
    if (track.isAmbient) {
      session.failedAmbientPaths.add(track.audioPath);
      await sendNotice(session, `Musik latar gagal diputar dan dilewati: ${track.title}`);
    } else {
      await sendNotice(session, `Gagal memutar "${track.title}". Lagu berikutnya akan dicoba.`);
    }
    void startNextTrack(session);
  };

  const pumpAudio = () => {
    if (!isCurrent() || session.paused || session.pumpingAudio) return;
    session.pumpingAudio = true;
    try {
      const { pauseMs, resumeMs } = client.voip.getFeedWatermarksMs();
      const stdout = transcoder.stdout;

      while (
        session.pendingPcm.length >= FRAME_BYTES &&
        client.voip.getLiveBufferMs(callId) < pauseMs
      ) {
        const frame = session.pendingPcm.subarray(0, FRAME_BYTES);
        session.pendingPcm = session.pendingPcm.subarray(FRAME_BYTES);
        feedAudioFrame(session, callId, frame);
      }

      if (
        session.streamEnded &&
        session.pendingPcm.length > 0 &&
        client.voip.getLiveBufferMs(callId) < pauseMs
      ) {
        const finalFrame = Buffer.alloc(FRAME_BYTES);
        session.pendingPcm.copy(finalFrame);
        session.pendingPcm = Buffer.alloc(0);
        feedAudioFrame(session, callId, finalFrame);
      }

      const bufferedMs = client.voip.getLiveBufferMs(callId);
      if (bufferedMs >= pauseMs && !stdout.isPaused()) stdout.pause();
      if (
        bufferedMs <= resumeMs &&
        stdout.isPaused() &&
        !session.streamEnded
      ) {
        stdout.resume();
      }

      if (session.streamEnded && session.pendingPcm.length === 0) {
        if (bufferedMs <= 1) {
          void finishTrack();
          return;
        }
        schedulePump(session);
      } else if (
        bufferedMs >= pauseMs ||
        (stdout.isPaused() && bufferedMs > resumeMs)
      ) {
        schedulePump(session);
      }
    } catch (error) {
      void failTrack(error);
    } finally {
      session.pumpingAudio = false;
    }
  };

  session.pumpAudio = pumpAudio;
  transcoder.stdout.on("data", chunk => {
    if (!isCurrent()) return;
    session.pendingPcm = session.pendingPcm.length
      ? Buffer.concat([session.pendingPcm, chunk])
      : chunk;
    pumpAudio();
  });
  transcoder.stderr.on("data", chunk => {
    session.streamError = `${session.streamError || ""}${chunk.toString()}`.slice(-2048);
  });
  transcoder.on("error", error => {
    void failTrack(error);
  });
  transcoder.on("close", code => {
    if (!isCurrent()) return;
    if (code !== 0) {
      void failTrack(new Error(
        `FFmpeg keluar dengan kode ${code}: ${session.streamError || "tanpa detail"}`
      ));
      return;
    }
    session.streamEnded = true;
    pumpAudio();
  });

  if (session.paused) transcoder.stdout.pause();
};

const startNextTrack = async session => {
  if (
    session.stopped ||
    !session.active ||
    session.starting ||
    session.current ||
    session.paused
  ) return;

  session.starting = true;
  const generation = session.playbackGeneration;
  let track = session.queue.shift();

  if (!track) {
    try {
      if (!session.ambientLibraryLoaded) {
        session.ambientLibrary = await loadAmbientTracks();
        session.ambientLibraryLoaded = true;
        if (
          session.ambientLibrary.length > 0 &&
          session.ambientLibrary.length < 5 &&
          !session.ambientLibraryWarningSent
        ) {
          session.ambientLibraryWarningSent = true;
          await sendNotice(
            session,
            `Folder mediaCall berisi ${session.ambientLibrary.length} lagu. Disarankan menambahkan minimal 5 file audio berdurasi 1–5 menit.`
          );
        }
      }
      track = session.queue.shift() || nextAmbientTrack(session);
    } catch (error) {
      session.starting = false;
      session.ambientLibraryLoaded = false;
      logError("[PLAYCALL] Gagal membaca folder mediaCall:", error);
      await sendNotice(session, "Gagal membaca folder musik latar mediaCall.");
      return;
    }

    if (!track) {
      session.starting = false;
      if (!session.ambientUnavailableNoticeSent) {
        session.ambientUnavailableNoticeSent = true;
        await sendNotice(
          session,
          "Tidak ada musik latar yang bisa diputar. Tambahkan file audio ke folder mediaCall."
        );
      }
      return;
    }
  } else {
    session.ambientUnavailableNoticeSent = false;
  }
  session.current = track;

  try {
    if (!track.isAmbient && !track.audioPath) {
      track.audioPath = await downloadYoutubeAudio(track);
    }
    if (
      session.stopped ||
      session.current !== track ||
      session.playbackGeneration !== generation
    ) {
      await removeAudioFile(track);
      return;
    }

    session.starting = false;
    setExternalAudioMode(session, true);
    if (!track.isAmbient) {
      await sendNotice(session, `Memutar: ${track.title}`);
    }
    startTrackStream(session, track, generation);
  } catch (error) {
    if (
      session.stopped ||
      session.current !== track ||
      session.playbackGeneration !== generation
    ) {
      await removeAudioFile(track);
      return;
    }
    session.starting = false;
    session.current = null;
    await removeAudioFile(track);
    logError("[PLAYCALL] Gagal menyiapkan audio:", error);
    if (track.isAmbient) {
      session.failedAmbientPaths.add(track.audioPath);
      await sendNotice(session, `Musik latar gagal disiapkan dan dilewati: ${track.title}`);
    } else {
      await sendNotice(session, `Gagal menyiapkan "${track.title}": ${error.message}`);
    }
    void startNextTrack(session);
  }
};

const normalizeJid = value => String(value || "")
  .trim()
  .toLowerCase()
  .replace(/:\d+(?=@)/, "");

const prepareGroupCall = async (groupJid, track, sock) => {
  if ([...sessions.values()].some(session => !session.stopped)) {
    throw new Error("Bot sedang menjalankan Playcall di grup lain.");
  }

  const session = {
    groupJid,
    callId: null,
    sock,
    queue: track ? [track] : [],
    current: null,
    active: false,
    waitingForCall: true,
    volumeDb: 0,
    starting: false,
    paused: false,
    stopped: false,
    externalAudioMode: false,
    playbackGeneration: 0,
    transcoder: null,
    pendingPcm: Buffer.alloc(0),
    streamEnded: false,
    streamError: null,
    pumpTimer: null,
    ambientLibrary: [],
    ambientLibraryLoaded: false,
    ambientLibraryWarningSent: false,
    ambientUnavailableNoticeSent: false,
    ambientCycle: [],
    failedAmbientPaths: new Set(),
    lastAmbientPath: null
  };
  sessions.set(groupJid, session);
  return "Playcall siap. Mulai panggilan grup dari ponsel.";
};

const handlePlay = async (groupJid, query, sock) => {
  if (!query) throw new Error("Masukkan judul lagu atau URL YouTube.");
  const existing = sessions.get(groupJid);
  if (existing && existing.queue.length + (existing.current ? 1 : 0) >= MAX_QUEUE_SIZE) {
    throw new Error(`Antrean penuh (maksimal ${MAX_QUEUE_SIZE} lagu).`);
  }

  const track = await resolveTrack(query);
  if (existing && !existing.stopped) {
    if (existing.queue.length + (existing.current ? 1 : 0) >= MAX_QUEUE_SIZE) {
      throw new Error(`Antrean penuh (maksimal ${MAX_QUEUE_SIZE} lagu).`);
    }
    existing.queue.push(track);
    if (existing.current?.isAmbient) {
      const ambientTrack = existing.current;
      existing.playbackGeneration += 1;
      existing.current = null;
      existing.starting = false;
      existing.paused = false;
      stopTranscoder(existing);
      clearLiveAudio(existing);
      await removeAudioFile(ambientTrack);
    }
    if (existing.active) void startNextTrack(existing);
    return existing.current || existing.starting
      ? `Ditambahkan ke antrean: ${track.title}`
      : `Ditambahkan ke antrean. Diputar setelah panggilan tersambung: ${track.title}`;
  }

  track.audioPath = await downloadYoutubeAudio(track);
  try {
    return await prepareGroupCall(groupJid, track, sock);
  } catch (error) {
    await removeAudioFile(track);
    throw error;
  }
};

const handleStart = async (groupJid, sock) => {
  const existing = sessions.get(groupJid);
  if (existing && !existing.stopped) {
    if (existing.current?.isAmbient) {
      return "Musik latar mediaCall sudah sedang diputar di panggilan ini.";
    }
    if (existing.current || existing.starting) {
      return "Playcall sudah berjalan. Musik latar akan diputar otomatis setelah lagu request selesai.";
    }
    if (existing.waitingForCall) {
      return "Playcall sudah siap. Mulai panggilan grup dari ponsel agar bot bergabung.";
    }
    if (!existing.active) {
      return "Panggilan Playcall sedang menghubungkan. Musik latar mulai setelah ada anggota yang bergabung.";
    }

    void startNextTrack(existing);
    return "Musik dari folder mediaCall sedang disiapkan.";
  }

  return prepareGroupCall(groupJid, null, sock);
};

const getSession = groupJid => {
  const session = sessions.get(groupJid);
  if (!session || session.stopped) {
    throw new Error("Tidak ada Playcall aktif di grup ini.");
  }
  return session;
};

const adjustVolume = (session, direction) => {
  const nextVolumeDb = Math.max(
    MIN_VOLUME_DB,
    Math.min(MAX_VOLUME_DB, session.volumeDb + direction * VOLUME_STEP_DB)
  );
  session.volumeDb = nextVolumeDb;
  const volumePercent = Math.round(100 * 10 ** (nextVolumeDb / 20));
  const decibels = `${nextVolumeDb > 0 ? "+" : ""}${nextVolumeDb} dB`;
  const boundMessage = nextVolumeDb === MAX_VOLUME_DB && direction > 0
    ? " (batas maksimum)"
    : nextVolumeDb === MIN_VOLUME_DB && direction < 0
      ? " (batas minimum)"
      : "";
  return `Volume: ${volumePercent}% (${decibels})${boundMessage}.`;
};

const pausePlayback = session => {
  if (!session.current) throw new Error("Tidak ada lagu yang sedang diputar.");
  if (session.paused) throw new Error("Lagu sudah dijeda.");
  session.paused = true;
  session.transcoder?.stdout?.pause();
};

const resumePlayback = session => {
  if (!session.paused) throw new Error("Lagu tidak sedang dijeda.");
  session.paused = false;
  if (session.transcoder?.stdout) session.transcoder.stdout.resume();
  session.pumpAudio?.();
  if (!session.current && session.active) void startNextTrack(session);
};

const skipPlayback = async session => {
  const track = session.current || session.queue.shift();
  if (!track) throw new Error("Tidak ada lagu yang bisa dilewati.");
  session.playbackGeneration += 1;
  session.current = null;
  session.starting = false;
  session.paused = false;
  stopTranscoder(session);
  await removeAudioFile(track);
  clearLiveAudio(session);
  await sendNotice(session, `Dilewati: ${track.title}`);
  if (session.active) void startNextTrack(session);
};

const stopPlayback = async session => {
  const callId = session.callId;
  await deleteSession(session);
  if (!callId) return "Playcall dibatalkan.";
  await client.voip.leaveCall(callId);
  return "Playcall dihentikan. Bot keluar dari panggilan grup.";
};

export const handlePlaycallCommand = async (groupJid, input, sock) => {
  if (!clientConnected) await startPlaycallClient();
  if (!client || !clientConnected) {
    throw new Error("Client Playcall belum tersambung. Periksa status koneksi dan penautan Playcall.");
  }

  const value = String(input || "").trim();
  const match = value.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  const firstWord = match?.[1]?.toLowerCase() || "";
  const rest = match?.[2]?.trim() || "";
  const action = [
    "play", "start", "queue", "nowplaying", "pause", "resume", "skip", "stop",
    "volup", "voldown"
  ]
    .includes(firstWord)
    ? firstWord
    : "play";
  const query = action === "play" && firstWord !== "play"
    ? value
    : rest;

  if (action === "play") return handlePlay(groupJid, query, sock);
  if (action === "start") return handleStart(groupJid, sock);

  const session = getSession(groupJid);
  if (action === "volup") return adjustVolume(session, 1);
  if (action === "voldown") return adjustVolume(session, -1);
  if (action === "queue" || action === "nowplaying") {
    const lines = [];
    const volumePercent = Math.round(100 * 10 ** (session.volumeDb / 20));
    lines.push(`Volume: ${volumePercent}%`);
    if (session.current) {
      const state = session.starting
        ? "Sedang menyiapkan"
        : session.paused
          ? "Dijeda"
          : session.current.isAmbient
            ? "Musik latar"
            : "Sedang diputar";
      lines.push(`${state}: ${session.current.title}`);
    } else if (session.waitingForCall) {
      lines.push("Menunggu panggilan grup dimulai dari ponsel.");
    } else if (!session.active) {
      lines.push("Menunggu panggilan grup tersambung.");
    }
    session.queue.forEach((track, index) => {
      lines.push(`${index + 1}. ${track.title}`);
    });
    return lines.join("\n") || "Antrean Playcall kosong.";
  }
  if (action === "pause") {
    pausePlayback(session);
    return "Lagu dijeda. Gunakan `.playcall resume` untuk melanjutkan.";
  }
  if (action === "resume") {
    resumePlayback(session);
    return "Lagu dilanjutkan.";
  }
  if (action === "skip") {
    await skipPlayback(session);
    return "Lagu dilewati.";
  }
  return stopPlayback(session);
};

export const startPlaycallClient = async () => {
  if (clientConnected) return client;
  if (startupPromise) return startupPromise;

  startupPromise = (async () => {
    const [
      { createStore, WaClient },
      { createSqliteStore },
      { voipPlugin }
    ] = await Promise.all([
      import("zapo-js"),
      import("@zapo-js/store-sqlite"),
      import("@zapo-js/voip")
    ]);
    const ffmpegModule = await import("@ffmpeg-installer/ffmpeg");
    ffmpegPath = ffmpegModule.default?.path;
    if (!ffmpegPath) {
      throw new Error("Binary FFmpeg tidak ditemukan untuk memutar audio panggilan.");
    }

    const authPath = path.join(process.cwd(), "data", "playcall.sqlite");
    await mkdir(path.dirname(authPath), { recursive: true });
    const store = createStore({
      backends: { sqlite: createSqliteStore({ path: authPath, driver: "auto" }) },
      providers: {
        auth: "sqlite",
        signal: "sqlite",
        preKey: "sqlite",
        session: "sqlite",
        identity: "sqlite",
        senderKey: "sqlite",
        appState: "sqlite",
        privacyToken: "sqlite",
        messages: "none",
        threads: "none",
        contacts: "none"
      }
    });
    const nextClient = new WaClient({
      store,
      sessionId: "playcall",
      connectTimeoutMs: 15_000,
      deviceBrowser: "Chrome",
      deviceOsDisplayName: "Windows",
      plugins: [voipPlugin({
        maxConcurrentCalls: 1,
        logLevel: "warn",
        mlowRed: true
      })]
    });
    const pairingNumber = String(
      global.pairing?.number || global.conn?.user?.id || ""
    ).replace(/\D/g, "");
    let pairingCodeRequested = false;
    let pairingError = null;
    let rejectConnectionWait = null;

    const requestPairingCode = async () => {
      if (pairingCodeRequested) return;
      pairingCodeRequested = true;
      if (!pairingNumber) {
        pairingError = new Error("Nomor Playcall tidak tersedia di global.pairing.number.");
        logError("[PLAYCALL] Tidak bisa meminta kode penautan:", pairingError);
        rejectConnectionWait?.(pairingError);
        return;
      }

      try {
        const code = await nextClient.auth.requestPairingCode(pairingNumber);
        console.log(`[PLAYCALL] Kode penautan: ${code}`);
        console.log("[PLAYCALL] Masukkan kode melalui WhatsApp > Perangkat tertaut > Tautkan dengan nomor telepon.");
      } catch (error) {
        pairingError = error;
        logError("[PLAYCALL] Gagal meminta kode penautan:", error);
        rejectConnectionWait?.(pairingError);
      }
    };

    nextClient.on("auth_qr", () => {
      void requestPairingCode();
    });
    nextClient.on("auth_pairing_required", () => {
      void requestPairingCode();
    });
    nextClient.on("auth_paired", ({ credentials }) => {
      console.log(`[PLAYCALL] Perangkat tertaut: ${credentials.meJid || "akun WhatsApp"}`);
    });
    nextClient.on("connection", event => {
      clientConnected = event.status === "open";
      console.log(`[PLAYCALL] Koneksi ${event.status}.`);
    });
    nextClient.on("voip_call_incoming", async call => {
      const session = [...sessions.values()].find(item =>
        !item.stopped &&
        item.waitingForCall &&
        normalizeJid(item.groupJid) === normalizeJid(call.groupJid)
      );
      if (!session) return;

      session.waitingForCall = false;
      session.callId = call.callId;
      sessionsByCallId.set(call.callId, session);
      console.log("[PLAYCALL] Panggilan masuk di grup Playcall.", {
        groupJid: call.groupJid,
        callId: call.callId,
        isGroupCall: call.isGroupCall
      });

      try {
        await nextClient.voip.acceptCall(call.callId);
        await sendNotice(
          session,
          "Panggilan diterima. Menunggu koneksi aktif."
        );
      } catch (error) {
        logError("[PLAYCALL] Gagal bergabung ke panggilan masuk:", error);
        await deleteSession(session);
        await sendNotice(
          session,
          `Bot gagal bergabung ke panggilan: ${error.message || error}`
        );
      }
    });
    nextClient.on("voip_call_state", call => {
      const session = sessionsByCallId.get(call.callId) ||
        [...sessions.values()].find(item =>
          !item.waitingForCall &&
          normalizeJid(item.groupJid) === normalizeJid(call.groupJid)
        );
      if (!session || session.stopped) return;
      session.callId = call.callId;
      sessionsByCallId.set(call.callId, session);
      if (call.stateData.state === "active" && !session.active) {
        session.active = true;
        void sendNotice(session, "Panggilan aktif.");
        void startNextTrack(session);
      }
    });
    nextClient.on("voip_call_ended", async call => {
      const session = sessionsByCallId.get(call.callId);
      if (!session || session.stopped) return;
      await deleteSession(session);
      await sendNotice(
        session,
        `Panggilan berakhir${call.stateData.endReason ? ` (${call.stateData.endReason})` : ""}.`
      );
    });
    nextClient.on("voip_call_error", error => {
      logError("[PLAYCALL] Kesalahan panggilan:", error);
    });

    client = nextClient;
    await nextClient.connect();
    if (!clientConnected) {
      await new Promise((resolve, reject) => {
        const onConnection = event => {
          if (event.status !== "open") return;
          nextClient.off("connection", onConnection);
          rejectConnectionWait = null;
          resolve();
        };
        rejectConnectionWait = error => {
          nextClient.off("connection", onConnection);
          rejectConnectionWait = null;
          reject(error);
        };
        nextClient.on("connection", onConnection);
        if (pairingError) {
          rejectConnectionWait(pairingError);
        } else if (clientConnected) {
          nextClient.off("connection", onConnection);
          rejectConnectionWait = null;
          resolve();
        }
      });
    }
    return nextClient;
  })().catch(error => {
    client = null;
    clientConnected = false;
    startupPromise = null;
    throw error;
  });

  return startupPromise;
};

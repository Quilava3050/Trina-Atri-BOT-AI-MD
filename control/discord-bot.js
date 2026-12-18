import axios from "axios";
import chalk from "chalk";
import { spawn } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { Readable } from "node:stream";
import { delimiter, dirname, extname, join, resolve } from "node:path";
import { saveMediaCallAudio } from "./media-call.js";

let discordStartPromise = null;
let voiceApiPromise = null;
let ffmpegPath = null;
const musicSessions = new Map();
const MAX_MUSIC_QUEUE = 10;
const MAX_RADIO_SEARCH_RESULTS = 10;
const RADIO_PREFETCH_THRESHOLD = 3;
const MAX_AUDIO_DOWNLOAD_BYTES = 64 * 1024 * 1024;
const VOLUME_STEP_DB = 2;
const MIN_VOLUME_DB = -18;
const MAX_VOLUME_DB = 6;
const MEDIA_CALL_DIR = join(process.cwd(), "mediaCall");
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
  "www.youtube.com",
  "youtube.com",
  "m.youtube.com",
  "music.youtube.com"
]);

const logDiscordError = (label, error) => {
  const status = error?.response?.status ? `HTTP ${error.response.status}` : "";
  const code = error?.code || "";
  const message = error?.message || String(error);
  console.error(
    label,
    [status, code, message].filter(Boolean).join(" "),
    error?.stack || ""
  );
};

const logDiscordCommand = interaction => {
  const discordColor = chalk.hex("#5865F2");
  const query = interaction.options?.data?.find(option => option.name === "query")?.value;
  console.log(
    "\n",
    discordColor.bold("[DISCORD] COMMAND DETECTED"),
    "\n" + chalk.gray("──────────────────────────────"),
    "\n" + chalk.white("› Command   :"),
    discordColor(`/${interaction.commandName}`),
    "\n" + chalk.white("› Server    :"),
    chalk.cyan(interaction.guild?.name || "Direct Message"),
    "\n" + chalk.white("› Channel   :"),
    chalk.blue(interaction.channel?.name || interaction.channelId || "-"),
    "\n" + chalk.white("› User      :"),
    chalk.magenta(interaction.user?.tag || interaction.user?.username || "Unknown"),
    ...(query ? ["\n" + chalk.white("› Query     :"), chalk.cyan(String(query))] : []),
    "\n" + chalk.gray("──────────────────────────────\n")
  );
};

const validateYoutubeUrl = value => {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    throw new Error("Masukkan URL video YouTube yang valid.");
  }
  if (url.protocol !== "https:" || !YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error("Sumber audio harus berupa URL HTTPS dari YouTube.");
  }
  return url.toString();
};

const resolveYoutubeTrack = async query => {
  const input = String(query || "").trim();
  if (!input) throw new Error("Masukkan judul lagu atau URL YouTube.");

  if (/^https?:\/\//i.test(input)) {
    return { url: validateYoutubeUrl(input), title: input };
  }

  const { default: yts } = await import("yt-search");
  const results = await yts(input);
  const video = results?.videos?.find(item => item?.url && item?.title);
  if (!video) throw new Error(`Tidak menemukan hasil YouTube untuk "${input}".`);
  return {
    url: validateYoutubeUrl(video.url),
    title: video.title
  };
};

let radioTools = null;

const readLimitedStream = async (stream, maxBytes) => {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maxBytes) {
      stream.destroy();
      throw new Error("Respons preview API terlalu besar.");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
};

const readAudioBuffer = async stream => {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > MAX_AUDIO_DOWNLOAD_BYTES) {
      stream.destroy();
      throw new Error("Audio melebihi batas ukuran unduhan 64 MiB.");
    }
    chunks.push(chunk);
  }
  if (!size) throw new Error("Zansxart mengembalikan stream audio kosong.");
  return Buffer.concat(chunks);
};

const requestYoutubeAudioOnce = async youtubeUrl => {
  const apiKey = String(global.zansxart || "").trim();
  if (!apiKey) throw new Error("API key Zansxart belum dikonfigurasi.");

  const response = await axios.get("https://api.zansxart.me/api/download/ytmp3", {
    params: { url: youtubeUrl },
    headers: { "X-API-Key": apiKey },
    responseType: "stream",
    timeout: 120000,
    maxRedirects: 5
  });

  const contentType = String(response.headers["content-type"] || "")
    .split(";")[0]
    .trim()
    .toLowerCase();

  if (contentType.includes("json") || contentType.startsWith("text/")) {
    const body = await readLimitedStream(response.data, 128 * 1024);
    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new Error("API tidak mengembalikan stream audio.");
    }
    const hint = payload?.hint || payload?._downloadHint || payload?.message;
    throw new Error(
      `API mengembalikan preview, bukan audio.${hint ? ` ${String(hint)}` : ""}`
    );
  }

  if (
    !contentType.startsWith("audio/") &&
    contentType !== "application/octet-stream"
  ) {
    response.data.destroy();
    throw new Error(`Tipe respons API tidak didukung: ${contentType || "tidak diketahui"}.`);
  }

  return readAudioBuffer(response.data);
};

const downloadYoutubeAudio = async youtubeUrl => {
  try {
    return await requestYoutubeAudioOnce(youtubeUrl);
  } catch (error) {
    const retryableCodes = new Set([
      "ECONNABORTED",
      "ECONNRESET",
      "ETIMEDOUT",
      "ERR_STREAM_PREMATURE_CLOSE"
    ]);
    const isRetryable =
      retryableCodes.has(error?.code) ||
      /aborted|socket hang up|premature close/i.test(error?.message || "");
    if (!isRetryable) throw error;

    console.warn("[DISCORD AUDIO] Stream terputus saat diunduh; mencoba ulang sekali.");
    await new Promise(resolveRetry => setTimeout(resolveRetry, 1000));
    try {
      return await requestYoutubeAudioOnce(youtubeUrl);
    } catch (retryError) {
      throw new Error(
        `Stream Zansxart tetap terputus setelah dicoba ulang: ${retryError?.message || retryError}`
      );
    }
  }
};

const requestYoutubeAudio = async youtubeUrl =>
  Readable.from([await downloadYoutubeAudio(youtubeUrl)]);

const createNormalizedPcmStream = audioStream => {
  const transcoder = spawn(ffmpegPath, [
    "-hide_banner",
    "-loglevel", "error",
    "-i", "pipe:0",
    "-vn",
    "-af", "highpass=f=35,acompressor=threshold=0.125:ratio=2:attack=20:release=250:makeup=1.2,alimiter=limit=0.95:level=disabled,loudnorm=I=-16:TP=-1.5:LRA=11",
    "-ar", "48000",
    "-ac", "2",
    "-f", "s16le",
    "pipe:1"
  ], {
    stdio: ["pipe", "pipe", "pipe"]
  });
  let stderr = "";

  transcoder.stderr.on("data", chunk => {
    stderr = `${stderr}${chunk.toString()}`.slice(-4096);
  });
  transcoder.stdin.on("error", error => {
    if (error.code !== "EPIPE") {
      logDiscordError("[DISCORD AUDIO] FFmpeg input error:", error);
    }
  });
  transcoder.on("error", error => {
    transcoder.stdout.destroy(error);
  });
  transcoder.on("close", code => {
    if (code !== 0 && !transcoder.stdout.destroyed) {
      transcoder.stdout.destroy(
        new Error(`FFmpeg gagal memproses audio (${code}): ${stderr.trim() || "tanpa detail"}`)
      );
    }
  });
  audioStream.on("error", error => {
    if (!transcoder.stdin.destroyed) transcoder.stdin.destroy(error);
    if (!transcoder.stdout.destroyed) transcoder.stdout.destroy(error);
  });
  audioStream.pipe(transcoder.stdin);
  return { stream: transcoder.stdout, process: transcoder };
};

const loadAmbientTracks = async () => {
  await mkdir(MEDIA_CALL_DIR, { recursive: true });
  const entries = await readdir(MEDIA_CALL_DIR, { withFileTypes: true });
  return entries
    .filter(entry =>
      entry.isFile() &&
      AMBIENT_AUDIO_EXTENSIONS.has(extname(entry.name).toLowerCase())
    )
    .map(entry => ({
      title: entry.name,
      audioPath: join(MEDIA_CALL_DIR, entry.name),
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

const nextAmbientTrack = async session => {
  if (!session.ambientLibraryLoaded) {
    session.ambientLibrary = await loadAmbientTracks();
    session.ambientLibraryLoaded = true;
  }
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

const loadVoiceApi = async () => {
  if (!voiceApiPromise) {
    voiceApiPromise = (async () => {
      const voice = await import("@discordjs/voice");
      await import("opusscript");

      const ffmpegModule = await import("@ffmpeg-installer/ffmpeg");
      ffmpegPath = ffmpegModule.default?.path;
      if (!ffmpegPath || !existsSync(ffmpegPath)) {
        throw new Error("Binary FFmpeg tidak ditemukan untuk memproses stream audio.");
      }

      console.log("[DISCORD AUDIO] Normalisasi loudness, inline volume, dan Opus FEC aktif.");

      const ffmpegDirectory = dirname(ffmpegPath);
      const pathEntries = String(process.env.PATH || "").split(delimiter);
      if (!pathEntries.includes(ffmpegDirectory)) {
        process.env.PATH = [ffmpegDirectory, ...pathEntries].filter(Boolean).join(delimiter);
      }
      return voice;
    })().catch(error => {
      voiceApiPromise = null;
      throw error;
    });
  }
  return voiceApiPromise;
};

const sendMusicNotice = async (session, text) => {
  if (!session.textChannel?.send) return;
  try {
    await session.textChannel.send({
      content: text,
      allowedMentions: { parse: [] }
    });
  } catch (error) {
    logDiscordError("[DISCORD MUSIC] Gagal mengirim notifikasi:", error);
  }
};

const stopCurrentAudio = session => {
  session.currentStream?.destroy();
  session.currentStream = null;
  session.currentResource = null;
  if (
    session.currentTranscoder &&
    session.currentTranscoder.exitCode === null &&
    !session.currentTranscoder.killed
  ) {
    session.currentTranscoder.kill();
  }
  session.currentTranscoder = null;
};

const destroyMusicSession = session => {
  if (musicSessions.get(session.guildId) !== session) return;
  musicSessions.delete(session.guildId);
  session.playbackGeneration++;
  stopCurrentAudio(session);
  session.connection.destroy();
};

const startNextTrack = async session => {
  if (
    musicSessions.get(session.guildId) !== session ||
    session.starting ||
    session.player.state.status !== session.voice.AudioPlayerStatus.Idle
  ) return;

  session.starting = true;
  const playbackGeneration = session.playbackGeneration;
  let track;
  try {
    track = session.radio
      ? await radioTools.getNextRadioTrack(session)
      : session.queue.shift() || await nextAmbientTrack(session);
    if (!session.radio && session.queue.length) {
      track = session.queue.shift();
    }
  } catch (error) {
    if (
      musicSessions.get(session.guildId) !== session ||
      session.playbackGeneration !== playbackGeneration
    ) return;
    session.starting = false;
    if (session.radio) {
      const radioTitle = session.radio.title;
      logDiscordError("[DISCORD RADIO] Radio berhenti:", error);
      session.radio = null;
      session.radioFailures = 0;
      await sendMusicNotice(
        session,
        `Radio${radioTitle ? ` "${radioTitle}"` : ""} dihentikan karena gagal mencari track. Musik latar akan dilanjutkan.`
      );
      void startNextTrack(session);
    } else {
      logDiscordError("[DISCORD MUSIC] Gagal membaca folder mediaCall:", error);
      await sendMusicNotice(session, "Gagal membaca folder mediaCall.");
    }
    return;
  }
  if (
    musicSessions.get(session.guildId) !== session ||
    session.playbackGeneration !== playbackGeneration
  ) return;
  if (!track) {
    session.starting = false;
    if (session.radio) {
      const radioTitle = session.radio.title;
      session.radio = null;
      session.radioFailures = 0;
      await sendMusicNotice(
        session,
        `Radio "${radioTitle}" selesai. Musik latar akan dilanjutkan.`
      );
      void startNextTrack(session);
      return;
    }
    if (session.ambientUnavailableNoticeSent) return;
    session.ambientUnavailableNoticeSent = true;
    await sendMusicNotice(session, "Tidak ada musik latar yang bisa diputar dari mediaCall.");
    return;
  }

  session.pendingTrack = track;
  try {
    const audioStream = track.isAmbient
      ? createReadStream(track.audioPath)
      : await requestYoutubeAudio(track.url);
    if (
      musicSessions.get(session.guildId) !== session ||
      session.playbackGeneration !== playbackGeneration
    ) {
      audioStream.destroy();
      return;
    }

    session.pendingTrack = null;
    session.radioFailures = 0;
    session.current = track;
    session.currentErrorHandled = false;
    session.currentStream = audioStream;
    const audioSource = createNormalizedPcmStream(audioStream);
    session.currentTranscoder = audioSource.process;
    const resource = session.voice.createAudioResource(audioSource.stream, {
      inputType: session.voice.StreamType.Raw,
      inlineVolume: true
    });
    resource.volume?.setVolume(10 ** (session.volumeDb / 20));
    resource.encoder?.setBitrate(128000);
    resource.encoder?.setFEC(true);
    resource.encoder?.setPLP(0.03);
    session.currentResource = resource;
    session.player.play(resource);
    session.starting = false;
    session.ambientUnavailableNoticeSent = false;
    if (!track.isAmbient) {
      const upcomingTrack = session.radio
        ? radioTools.getUpcomingTracks(session)[0]
        : null;
      const notice = session.radio
        ? `Radio: **${session.radio.title}**\nMemutar: **${track.title}**\nBerikutnya: **${upcomingTrack?.title || "tidak tersedia"}**`
        : `Memutar: **${track.title}**`;
      await sendMusicNotice(session, notice);
    }
    if (session.radio) void radioTools.fillRadioTracks(session);
  } catch (error) {
    if (
      musicSessions.get(session.guildId) !== session ||
      session.playbackGeneration !== playbackGeneration
    ) return;
    session.starting = false;
    session.pendingTrack = null;
    session.current = null;
    stopCurrentAudio(session);
    logDiscordError("[DISCORD MUSIC] Gagal memuat audio:", error);
    await sendMusicNotice(
      session,
      track.isAmbient
        ? `Musik latar gagal diputar dan dilewati: ${track.title}`
        : "Gagal memutar audio. Periksa log bot."
    );
    if (track.isAmbient) session.failedAmbientPaths.add(track.audioPath);
    if (session.radio) {
      session.radioFailures++;
      if (session.radioFailures >= session.radio.tracks.length) {
        const radioTitle = session.radio.title;
        session.radio = null;
        session.radioFailures = 0;
        await sendMusicNotice(
          session,
          `Tidak ada track Radio "${radioTitle}" yang bisa diputar. Musik latar akan dilanjutkan.`
        );
        void startNextTrack(session);
        return;
      }
    }
    void startNextTrack(session);
  }
};

const createMusicSession = async (interaction, voice, permissionFlags) => {
  const guild = interaction.guild;
  if (!guild) throw new Error("Perintah musik hanya bisa digunakan di server.");

  const member = await guild.members.fetch(interaction.user.id);
  const voiceChannel = member.voice.channel;
  if (!voiceChannel) throw new Error("Masuk ke voice channel terlebih dahulu.");

  const botPermissions = voiceChannel.permissionsFor(guild.members.me);
  if (
    !botPermissions?.has(permissionFlags.Connect) ||
    !botPermissions.has(permissionFlags.Speak)
  ) {
    throw new Error("Bot perlu izin Connect dan Speak di voice channel tersebut.");
  }

  let session = musicSessions.get(guild.id);
  if (session && session.voiceChannelId !== voiceChannel.id) {
    throw new Error("Bot sedang memutar audio di voice channel lain.");
  }

  if (!session) {
    const connection = voice.joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: true
    });
    const player = voice.createAudioPlayer();
    connection.subscribe(player);
    session = {
      guildId: guild.id,
      voiceChannelId: voiceChannel.id,
      connection,
      player,
      queue: [],
      radio: null,
      current: null,
      currentResource: null,
      pendingTrack: null,
      currentStream: null,
      currentTranscoder: null,
      volumeDb: 0,
      starting: false,
      playbackGeneration: 0,
      radioFailures: 0,
      currentErrorHandled: false,
      ambientLibrary: [],
      ambientLibraryLoaded: false,
      ambientCycle: [],
      failedAmbientPaths: new Set(),
      lastAmbientPath: null,
      ambientUnavailableNoticeSent: false,
      textChannel: interaction.channel,
      voice
    };
    musicSessions.set(guild.id, session);

    player.on(voice.AudioPlayerStatus.Idle, () => {
      session.current = null;
      stopCurrentAudio(session);
      void startNextTrack(session);
    });
    player.on("error", error => {
      if (
        musicSessions.get(session.guildId) !== session ||
        !session.current ||
        session.currentErrorHandled
      ) return;
      session.currentErrorHandled = true;
      logDiscordError(
        `[DISCORD MUSIC] Audio player error (${session.current.title}):`,
        error
      );
      if (session.current.isAmbient) {
        session.failedAmbientPaths.add(session.current.audioPath);
      }
      session.current = null;
      session.pendingTrack = null;
      stopCurrentAudio(session);
      session.starting = false;
      void sendMusicNotice(session, "❌ Terjadi error saat memutar audio.");
      if (session.radio) {
        session.radioFailures++;
        if (session.radioFailures >= session.radio.tracks.length) {
          const radioTitle = session.radio.title;
          session.radio = null;
          session.radioFailures = 0;
          void sendMusicNotice(
            session,
            `Tidak ada track Radio "${radioTitle}" yang bisa diputar. Musik latar akan dilanjutkan.`
          );
        }
      }
      void startNextTrack(session);
    });
  } else {
    session.textChannel = interaction.channel;
  }

  try {
    await voice.entersState(session.connection, voice.VoiceConnectionStatus.Ready, 20000);
  } catch (error) {
    destroyMusicSession(session);
    throw new Error(`Bot gagal tersambung ke voice channel: ${error.message}`);
  }
  return session;
};

const startDiscordBotOnce = async () => {
  const envPath = resolve(process.cwd(), ".env");
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }

  const token = process.env.DISCORD_TOKEN?.trim();
  if (!token) {
    console.log("[DISCORD] DISCORD_TOKEN belum diatur; koneksi Discord dilewati.");
    return null;
  }

  const {
    AttachmentBuilder,
    Client,
    Events,
    GatewayIntentBits,
    MessageFlags,
    PermissionFlagsBits,
    SlashCommandBuilder
  } = await import("discord.js");
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
    rest: {
      makeRequest: (url, options) => globalThis.fetch(url, options)
    }
  });

  let commands = [];
  let commandHandler = null;
  const registerGuildCommands = async guild => {
    try {
      await guild.commands.set(commands);
      console.log(`[DISCORD] Slash commands terdaftar di server "${guild.name}".`);
    } catch (error) {
      logDiscordError(`[DISCORD] Gagal mendaftarkan slash commands di "${guild.name}":`, error);
    }
  };

  const reloadCommands = async () => {
    const commandModule = await import(
      `./discord/commands.js?reload=${Date.now()}`
    );
    const radioModule = await import(
      `./discord/radio.js?reload=${Date.now()}`
    );
    const nextRadioTools = radioModule.createRadioTools({
      logDiscordError,
      maxSearchResults: MAX_RADIO_SEARCH_RESULTS,
      prefetchThreshold: RADIO_PREFETCH_THRESHOLD,
      validateYoutubeUrl,
      youtubeHosts: YOUTUBE_HOSTS
    });
    const nextCommands = commandModule.getDiscordCommands(
      SlashCommandBuilder,
      PermissionFlagsBits
    );
    const nextHandler = commandModule.createDiscordInteractionHandler({
      axios,
      client,
      commands: nextCommands,
      AttachmentBuilder,
      createMusicSession,
      destroyMusicSession,
      getUpcomingTracks: nextRadioTools.getUpcomingTracks,
      loadVoiceApi,
      logDiscordError,
      maxMusicQueue: MAX_MUSIC_QUEUE,
      MessageFlags,
      musicSessions,
      PermissionFlagsBits,
      reloadCommands,
      resolveYoutubeRadio: nextRadioTools.resolveYoutubeRadio,
      resolveYoutubeTrack,
      downloadYoutubeAudio,
      saveMediaCallAudio,
      sendMusicNotice,
      stopCurrentAudio,
      startNextTrack,
      volumeStepDb: VOLUME_STEP_DB,
      minVolumeDb: MIN_VOLUME_DB,
      maxVolumeDb: MAX_VOLUME_DB
    });

    await Promise.all(
      [...client.guilds.cache.values()].map(guild =>
        guild.commands.set(nextCommands)
      )
    );
    commands = nextCommands;
    radioTools = nextRadioTools;
    commandHandler = nextHandler;
    console.log("[DISCORD] Modul command berhasil dimuat ulang.");
  };

  await reloadCommands();

  client.once(Events.ClientReady, async readyClient => {
    console.log(`[DISCORD] Terhubung sebagai ${readyClient.user.tag}.`);
    const guilds = [...readyClient.guilds.cache.values()];
    if (!guilds.length) {
      console.error("[DISCORD] Bot belum tergabung di server mana pun; slash commands belum didaftarkan.");
      return;
    }
    await Promise.all(guilds.map(registerGuildCommands));
  });

  client.on(Events.GuildCreate, guild => {
    if (client.isReady()) void registerGuildCommands(guild);
  });

  client.on(Events.InteractionCreate, interaction => {
    if (!interaction.isChatInputCommand()) return;
    logDiscordCommand(interaction);
    if (commandHandler) void commandHandler(interaction);
  });

  await client.login(token);
  return client;
};

export const startDiscordBot = () => {
  if (!discordStartPromise) {
    discordStartPromise = startDiscordBotOnce().catch(error => {
      discordStartPromise = null;
      throw error;
    });
  }
  return discordStartPromise;
};

export const getDiscordCommands = (SlashCommandBuilder, PermissionFlagsBits) => [
  new SlashCommandBuilder()
    .setName("menu")
    .setDescription("Lihat daftar fitur dan perintah bot."),
  new SlashCommandBuilder()
    .setName("ping")
    .setDescription("Cek koneksi bot Discord."),
  new SlashCommandBuilder()
    .setName("cekapi")
    .setDescription("Cek status API Zansxart."),
  new SlashCommandBuilder()
    .setName("invite")
    .setDescription("Buat tautan untuk mengundang bot ke server lain."),
  new SlashCommandBuilder()
    .setName("reload")
    .setDescription("Muat ulang fitur Discord tanpa memutus koneksi.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  new SlashCommandBuilder()
    .setName("play")
    .setDescription("Cari lagu YouTube dan kirim file audio ke kanal.")
    .addStringOption(option =>
      option.setName("query")
        .setDescription("Judul lagu atau URL video YouTube")
        .setRequired(true)
    ),
  new SlashCommandBuilder()
    .setName("addmediacall")
    .setDescription("Unduh audio YouTube dan simpan ke folder mediaCall.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption(option =>
      option.setName("query")
        .setDescription("Judul lagu atau URL video YouTube")
        .setRequired(true)
    ),
  new SlashCommandBuilder()
    .setName("playcall")
    .setDescription("Putar atau antrekan lagu YouTube di voice channel.")
    .addStringOption(option =>
      option.setName("query")
        .setDescription("Judul lagu atau URL video YouTube")
        .setRequired(true)
    ),
  new SlashCommandBuilder()
    .setName("start")
    .setDescription("Masuk voice channel dan putar musik latar dari mediaCall."),
  new SlashCommandBuilder()
    .setName("radio")
    .setDescription("Cari lagu YouTube dan tambahkan track baru otomatis.")
    .addStringOption(option =>
      option.setName("query")
        .setDescription("Judul lagu, URL video, atau URL playlist YouTube")
        .setRequired(true)
    ),
  new SlashCommandBuilder()
    .setName("queue")
    .setDescription("Lihat antrean musik."),
  new SlashCommandBuilder()
    .setName("nowplaying")
    .setDescription("Lihat lagu yang sedang dan akan diputar."),
  new SlashCommandBuilder()
    .setName("skip")
    .setDescription("Lewati audio yang sedang diputar."),
  new SlashCommandBuilder()
    .setName("pause")
    .setDescription("Jeda audio."),
  new SlashCommandBuilder()
    .setName("resume")
    .setDescription("Lanjutkan musik yang dijeda oleh /pause."),
  new SlashCommandBuilder()
    .setName("stop")
    .setDescription("Hentikan musik dan kosongkan antrean."),
  new SlashCommandBuilder()
    .setName("volup")
    .setDescription("Naikkan volume musik 2 dB."),
  new SlashCommandBuilder()
    .setName("voldown")
    .setDescription("Turunkan volume musik 2 dB.")
].map(command => command.toJSON());

export const createDiscordInteractionHandler = dependencies => {
  const {
    AttachmentBuilder,
    axios,
    commands,
    destroyMusicSession,
    getUpcomingTracks,
    loadVoiceApi,
    logDiscordError,
    maxMusicQueue,
    MessageFlags,
    musicSessions,
    PermissionFlagsBits,
    reloadCommands,
    resolveYoutubeRadio,
    resolveYoutubeTrack,
    downloadYoutubeAudio,
    saveMediaCallAudio,
    stopCurrentAudio,
    startNextTrack,
    createMusicSession,
    volumeStepDb,
    minVolumeDb,
    maxVolumeDb
  } = dependencies;

  return async interaction => {
    if (!interaction.isChatInputCommand()) return;

    let commandStage = "memproses perintah";
    try {
      if (interaction.commandName === "menu") {
        const commandList = commands.map(command => {
          const options = (command.options || []).map(option => `<${option.name}>`).join(" ");
          return `• \`/${command.name}${options ? ` ${options}` : ""}\` — ${command.description}`;
        });
        await interaction.reply({
          content: `**Fitur Discord yang tersedia**\n\n${commandList.join("\n")}`,
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      if (interaction.commandName === "ping") {
        await interaction.reply("Pong! Bot Discord terhubung.");
        return;
      }

      if (interaction.commandName === "reload") {
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
          throw new Error("Hanya admin server yang dapat memuat ulang fitur Discord.");
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await reloadCommands();
        await interaction.editReply("✅ Fitur Discord dimuat ulang tanpa memutus koneksi bot.");
        return;
      }

      if (interaction.commandName === "cekapi") {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const apiKey = String(global.zansxart || "").trim();
        if (!apiKey) throw new Error("API key Zansxart belum dikonfigurasi.");
        const response = await axios.get("https://api.zansxart.me/api/tools/checkkey", {
          headers: { "X-API-Key": apiKey },
          timeout: 12000
        });
        const result = response.data?.result;
        if (!response.data?.status || !result) {
          await interaction.editReply("Zansxart API merespons, tetapi status key tidak valid.");
          return;
        }
        const limit = result.remaining !== undefined && result.limit !== undefined
          ? ` Sisa limit: ${result.remaining}/${result.limit}.`
          : "";
        await interaction.editReply(`✅ Zansxart API aktif.${limit}`);
        return;
      }

      if (interaction.commandName === "invite") {
        const permissions =
          PermissionFlagsBits.ViewChannel |
          PermissionFlagsBits.SendMessages |
          PermissionFlagsBits.Connect |
          PermissionFlagsBits.Speak;
        const inviteUrl = new URL("https://discord.com/oauth2/authorize");
        inviteUrl.searchParams.set("client_id", interaction.client.user.id);
        inviteUrl.searchParams.set("scope", "bot applications.commands");
        inviteUrl.searchParams.set("permissions", permissions.toString());
        await interaction.reply({
          content: `Minta admin server tujuan membuka tautan ini untuk mengundang bot:\n${inviteUrl.toString()}`,
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] }
        });
        return;
      }

      if (interaction.commandName === "play") {
        commandStage = "mencari lagu";
        await interaction.deferReply();
        const track = await resolveYoutubeTrack(interaction.options.getString("query", true));
        commandStage = "mengunduh audio";
        const audio = await downloadYoutubeAudio(track.url);
        const filename = `${track.title
          .replace(/[\\/:*?"<>|]+/g, "")
          .trim()
          .slice(0, 100) || "audio"}.mp3`;
        commandStage = "mengirim file audio";
        await interaction.editReply({
          content: `**${track.title}**\n${track.url}`,
          files: [new AttachmentBuilder(audio, { name: filename })],
          allowedMentions: { parse: [] }
        });
        return;
      }

      if (interaction.commandName === "addmediacall") {
        commandStage = "mencari lagu";
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const track = await resolveYoutubeTrack(interaction.options.getString("query", true));
        commandStage = "mengunduh audio";
        const audio = await downloadYoutubeAudio(track.url);
        commandStage = "menyimpan audio ke mediaCall";
        const saved = await saveMediaCallAudio(track.title, audio);
        await interaction.editReply(
          `Berhasil menambahkan **${track.title}** ke \`mediaCall/${saved.fileName}\` (${saved.size} byte).`
        );
        return;
      }

      if (interaction.commandName === "playcall") {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const track = await resolveYoutubeTrack(interaction.options.getString("query", true));
        const voice = await loadVoiceApi();
        const session = await createMusicSession(interaction, voice, PermissionFlagsBits);
        const replacingRadio = Boolean(session.radio);
        const replacingAmbient = Boolean(
          session.current?.isAmbient || session.pendingTrack?.isAmbient
        );
        if (replacingRadio) {
          session.radio = null;
          session.queue.length = 0;
          session.playbackGeneration++;
          session.starting = false;
          session.pendingTrack = null;
          stopCurrentAudio(session);
          session.current = null;
        }
        if (session.queue.length >= maxMusicQueue) {
          throw new Error(`Antrean sudah penuh (maksimal ${maxMusicQueue} lagu).`);
        }
        const wasIdle = !session.current && !session.starting && session.queue.length === 0;
        session.queue.push({ ...track, requestedBy: interaction.user.id });
        if (replacingAmbient) {
          session.playbackGeneration++;
          session.starting = false;
          session.pendingTrack = null;
          session.current = null;
          stopCurrentAudio(session);
        }
        if (
          (replacingRadio || replacingAmbient) &&
          session.player.state.status !== voice.AudioPlayerStatus.Idle
        ) {
          session.player.stop(true);
        }
        await interaction.editReply(
          wasIdle || replacingAmbient || replacingRadio
            ? "Memulai pemutaran audio..."
            : `Audio ditambahkan ke antrean (#${session.queue.length + (session.current ? 1 : 0)}).`
        );
        if (wasIdle || replacingRadio || replacingAmbient) void startNextTrack(session);
        return;
      }

      if (interaction.commandName === "start") {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const voice = await loadVoiceApi();
        const session = await createMusicSession(interaction, voice, PermissionFlagsBits);
        if (session.radio) {
          throw new Error("Radio sedang berjalan. Hentikan atau gantikan dengan /playcall terlebih dahulu.");
        }
        if (session.current || session.pendingTrack || session.starting || session.queue.length) {
          await interaction.editReply("Musik sudah berjalan atau sedang disiapkan.");
          return;
        }
        void startNextTrack(session);
        await interaction.editReply("Musik latar dari mediaCall mulai disiapkan.");
        return;
      }

      if (interaction.commandName === "radio") {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const radio = await resolveYoutubeRadio(
          interaction.options.getString("query", true)
        );
        const voice = await loadVoiceApi();
        const session = await createMusicSession(interaction, voice, PermissionFlagsBits);
        session.radio = {
          title: radio.title,
          tracks: radio.tracks,
          nextIndex: 0,
          mode: radio.mode,
          searchQuery: radio.searchQuery,
          seenVideoIds: new Set(radio.tracks.map(track => track.videoId)),
          searchQueries: new Set(),
          searchAttempts: 0,
          searching: false,
          searchTask: null,
          exhausted: false
        };
        session.radioFailures = 0;
        session.queue.length = 0;
        session.playbackGeneration++;
        session.starting = false;
        session.pendingTrack = null;
        stopCurrentAudio(session);
        session.current = null;
        if (session.player.state.status !== voice.AudioPlayerStatus.Idle) {
          session.player.stop(true);
        }
        const radioModeMessage = radio.mode === "playlist"
          ? `${radio.tracks.length} lagu playlist; playlist diputar berulang.`
          : `${radio.tracks.length} track awal; lagu baru akan dicari otomatis.`;
        await interaction.editReply({
          content: `📻 Radio **${radio.title}** dimulai (${radioModeMessage}) Gunakan \`/nowplaying\` untuk melihat lagu berikutnya.`,
          allowedMentions: { parse: [] }
        });
        void startNextTrack(session);
        return;
      }

      const session = interaction.guild
        ? musicSessions.get(interaction.guild.id)
        : null;
      if (
        interaction.commandName === "volup" ||
        interaction.commandName === "voldown"
      ) {
        if (!session) throw new Error("Tidak ada sesi musik yang sedang berjalan.");
        const direction = interaction.commandName === "volup" ? 1 : -1;
        session.volumeDb = Math.max(
          minVolumeDb,
          Math.min(maxVolumeDb, session.volumeDb + direction * volumeStepDb)
        );
        const volumePercent = Math.round(100 * 10 ** (session.volumeDb / 20));
        session.currentResource?.volume?.setVolume(10 ** (session.volumeDb / 20));
        const decibels = `${session.volumeDb > 0 ? "+" : ""}${session.volumeDb} dB`;
        const atLimit =
          (direction > 0 && session.volumeDb === maxVolumeDb) ||
          (direction < 0 && session.volumeDb === minVolumeDb);
        await interaction.reply({
          content: `Volume: ${volumePercent}% (${decibels})${atLimit ? " (batas)" : ""}.`,
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      if (interaction.commandName === "queue" || interaction.commandName === "nowplaying") {
        if (
          !session ||
          (!session.radio && !session.current && !session.pendingTrack && !session.queue.length)
        ) {
          await interaction.reply({ content: "Antrean musik kosong.", flags: MessageFlags.Ephemeral });
          return;
        }
        const lines = [];
        const volumePercent = Math.round(100 * 10 ** (session.volumeDb / 20));
        lines.push(`Volume: ${volumePercent}%`);
        if (session.radio) lines.push(`📻 Radio: ${session.radio.title}`);
        const currentTrack = session.current || session.pendingTrack;
        if (currentTrack) {
          lines.push(
            `${session.pendingTrack ? "Sedang disiapkan" : "Sedang diputar"}: ${currentTrack.title}`
          );
        }
        const upcomingTracks = getUpcomingTracks(
          session,
          interaction.commandName === "queue" ? 10 : 1
        );
        upcomingTracks.forEach((track, index) => {
          lines.push(`${index + 1}. ${track.title}`);
        });
        if (session.radio && !upcomingTracks.length && !session.radio.exhausted) {
          lines.push("Mencari lagu berikutnya...");
        }
        await interaction.reply({
          content: lines.join("\n"),
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] }
        });
        return;
      }

      if (!session) throw new Error("Tidak ada sesi musik yang sedang berjalan.");

      if (interaction.commandName === "pause") {
        if (!session.player.pause()) throw new Error("Tidak ada audio yang sedang diputar.");
        await interaction.reply({
          content: "⏸️ Musik dijeda. Gunakan `/resume` untuk melanjutkan.",
          flags: MessageFlags.Ephemeral
        });
      } else if (interaction.commandName === "resume") {
        if (!session.player.unpause()) throw new Error("Audio tidak sedang dijeda.");
        await interaction.reply({ content: "▶️ Audio dilanjutkan.", flags: MessageFlags.Ephemeral });
      } else if (interaction.commandName === "skip") {
        if (!session.current) throw new Error("Tidak ada audio yang sedang diputar.");
        session.player.stop(true);
        await interaction.reply({ content: "⏭️ Audio dilewati.", flags: MessageFlags.Ephemeral });
      } else if (interaction.commandName === "stop") {
        session.queue.length = 0;
        session.radio = null;
        destroyMusicSession(session);
        session.player.stop(true);
        await interaction.reply({
          content: "⏹️ Musik dihentikan dan antrean dikosongkan.",
          flags: MessageFlags.Ephemeral
        });
      }
    } catch (error) {
      logDiscordError(
        `[DISCORD] Gagal menjalankan /${interaction.commandName} saat ${commandStage}:`,
        error
      );
      const content = `Gagal menjalankan perintah: ${error.message}`;
      try {
        if (interaction.deferred || interaction.replied) {
          await interaction.editReply({ content });
        } else {
          await interaction.reply({ content, flags: MessageFlags.Ephemeral });
        }
      } catch (replyError) {
        logDiscordError("[DISCORD] Gagal mengirim pesan error command:", replyError);
      }
    }
  };
};

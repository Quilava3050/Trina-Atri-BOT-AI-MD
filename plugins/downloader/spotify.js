import axios from "axios";
import { generateWAMessageFromContent } from "@whiskeysockets/baileys";
import { createHash } from "node:crypto";

const getApiConfig = () => {
  const apiKey = String(global.btc || "").trim();
  if (!apiKey) throw new Error("API key Botcahx belum dikonfigurasi.");

  const apiBase = String(global.APIs?.btc || "https://api.botcahx.eu.org").replace(/\/+$/, "");
  return { apiKey, apiBase };
};

const getSpotifyTrackUrl = value => {
  try {
    const url = new URL(value);
    if (url.hostname !== "open.spotify.com") return null;
    const match = url.pathname.match(/(?:^|\/)track\/([A-Za-z0-9]+)/i);
    return match ? `https://open.spotify.com/track/${match[1]}${url.search}` : null;
  } catch {
    return null;
  }
};

const downloadTrack = async (m, sock, trackUrl) => {
  const normalizedUrl = getSpotifyTrackUrl(trackUrl);
  if (!normalizedUrl) {
    return sock.sendMessage(m.chat, {
      text: "URL Spotify tidak valid. Kirim URL track Spotify atau cari dengan judul lagu."
    }, { quoted: m });
  }

  const { apiKey, apiBase } = getApiConfig();
  const { data } = await axios.get(`${apiBase}/api/download/spotify2`, {
    params: { apikey: apiKey, url: normalizedUrl },
    timeout: 60000
  });
  const track = data?.result?.data;
  if (!track?.url) throw new Error(data?.message || "URL audio tidak ditemukan.");

  const requestedTrackId = normalizedUrl.match(/\/track\/([A-Za-z0-9]+)/i)?.[1] || null;
  const downloadUrl = new URL(track.url);
  if (downloadUrl.protocol !== "https:") {
    throw new Error("URL hasil unduhan bukan HTTPS.");
  }
  const mediaTrackId = downloadUrl.pathname.match(/\/tracks\/([A-Za-z0-9]+)_\d+\.mp3$/i)?.[1] || null;
  if (requestedTrackId && mediaTrackId && requestedTrackId !== mediaTrackId) {
    throw new Error(`ID audio (${mediaTrackId}) tidak cocok dengan track yang diminta (${requestedTrackId}).`);
  }

  const audioResponse = await axios.get(downloadUrl.href, {
    responseType: "arraybuffer",
    timeout: 60000,
    headers: { "User-Agent": "Mozilla/5.0" }
  });
  const contentType = String(audioResponse.headers?.["content-type"] || "").split(";")[0];
  if (/^(text\/|application\/json)/i.test(contentType)) {
    throw new Error(`URL unduhan mengembalikan ${contentType}, bukan file audio.`);
  }
  const audio = Buffer.from(audioResponse.data);
  if (!audio.length) throw new Error("File audio yang diunduh kosong.");

  const title = String(track.title || "Spotify audio").replace(/[\\/:*?"<>|]+/g, "").slice(0, 100);
  console.log("[Spotify Download]", {
    requestedUrl: normalizedUrl,
    requestedTrackId,
    title: track.title || null,
    artist: track.artist || null,
    mediaTrackId,
    downloadUrl: downloadUrl.href,
    bytes: audio.length,
    sha256: createHash("sha256").update(audio).digest("hex")
  });
  await sock.sendMessage(m.chat, {
    audio,
    mimetype: "audio/mpeg",
    fileName: `${title || "Spotify audio"}.mp3`,
    ptt: false
  }, { quoted: m });
};

const sendSearchResults = async (m, sock, results, usedPrefix) => {
  const rows = results.slice(0, 10)
    .filter(track => getSpotifyTrackUrl(track?.url))
    .map(track => {
      const title = String(track.title || "Judul tidak tersedia");
      const details = [
        track.artist ? String(track.artist) : null,
        track.duration ? `Durasi ${track.duration}` : null
      ].filter(Boolean).join(" | ");

      return {
        title: title.slice(0, 24),
        description: details.slice(0, 72),
        id: `${usedPrefix}spotifyget ${getSpotifyTrackUrl(track.url)}`
      };
    });

  if (!rows.length) {
    return sock.sendMessage(m.chat, { text: "Lagu tidak ditemukan." }, { quoted: m });
  }

  const message = generateWAMessageFromContent(m.chat, {
    interactiveMessage: {
      body: { text: "Pilih lagu untuk mengunduh dan mengirim MP3." },
      footer: { text: "Spotify" },
      nativeFlowMessage: {
        buttons: [{
          name: "single_select",
          buttonParamsJson: JSON.stringify({
            title: "Hasil pencarian",
            sections: [{ title: "Pilih lagu", rows }]
          })
        }],
        messageParamsJson: "{}",
        messageVersion: 1
      }
    }
  }, { quoted: m });

  await sock.relayMessage(m.chat, message.message, { messageId: message.key.id });
};

const handler = async (m, { sock, text, usedPrefix, command }) => {
  const query = text?.trim();
  const isDownload = Boolean(
    command === "spotifyget" || getSpotifyTrackUrl(query)
  );

  if (!query) {
    return sock.sendMessage(m.chat, {
      text: `Gunakan:\n${usedPrefix}spotifysearch <judul lagu>\n${usedPrefix}spotify <URL track Spotify>`
    }, { quoted: m });
  }

  try {
    if (isDownload) return await downloadTrack(m, sock, query);

    const { apiKey, apiBase } = getApiConfig();
    const { data } = await axios.get(`${apiBase}/api/search/spotify`, {
      params: { apikey: apiKey, query },
      timeout: 30000
    });

    const results = data?.result?.data;
    if (!Array.isArray(results) || results.length === 0) {
      throw new Error(data?.message || "Lagu tidak ditemukan.");
    }

    await sendSearchResults(m, sock, results, usedPrefix);
  } catch (error) {
    console.error(isDownload ? "[Spotify Download]" : "[Spotify Search]", {
      status: error.response?.status || null,
      message: error.message
    });
    await sock.sendMessage(m.chat, {
      text: isDownload
        ? "Pengunduhan Spotify gagal. Periksa API Botcahx atau coba lagi nanti."
        : "Pencarian Spotify gagal. Periksa API Botcahx atau coba lagi nanti."
    }, { quoted: m });
  }
};

handler.help = ["spotifysearch <judul lagu>", "spotify <URL track>"];
handler.tags = ["downloader"];
handler.command = ["spotify", "spoti", "spotifysearch", "spotifyseacrh", "spotifyget", "spotidl"];
handler.limit = true;

export default handler;

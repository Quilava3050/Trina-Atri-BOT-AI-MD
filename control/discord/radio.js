export const createRadioTools = ({
  logDiscordError,
  maxSearchResults,
  prefetchThreshold,
  validateYoutubeUrl,
  youtubeHosts,
  searchYoutube = async query => {
    const { default: yts } = await import("yt-search");
    return yts(query);
  }
}) => {
  const getYoutubePlaylistId = value => {
    let url;
    try {
      url = new URL(String(value || "").trim());
    } catch {
      throw new Error("Masukkan URL playlist YouTube yang valid.");
    }
    if (
      url.protocol !== "https:" ||
      !youtubeHosts.has(url.hostname.toLowerCase())
    ) {
      throw new Error("Playlist harus menggunakan URL HTTPS dari YouTube.");
    }
    const playlistId = url.searchParams.get("list");
    if (!playlistId || !/^[\w-]+$/.test(playlistId)) {
      throw new Error("URL tersebut tidak berisi ID playlist YouTube.");
    }
    return playlistId;
  };

  const getYoutubeVideoId = value => {
    const url = new URL(validateYoutubeUrl(value));
    const videoId = url.hostname === "youtu.be"
      ? url.pathname.split("/").filter(Boolean)[0]
      : url.searchParams.get("v") || url.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)/)?.[1];
    if (!videoId || !/^[\w-]{11}$/.test(videoId)) {
      throw new Error("URL YouTube harus berisi video yang valid.");
    }
    return videoId;
  };

  const toTrack = (url, title) => {
    const validatedUrl = validateYoutubeUrl(url);
    return {
      url: validatedUrl,
      title,
      videoId: getYoutubeVideoId(validatedUrl)
    };
  };

  const resolveYoutubePlaylist = async url => {
    const playlistId = getYoutubePlaylistId(url);
    const playlist = await searchYoutube({ listId: playlistId });
    const tracks = [...new Map(
      (playlist?.videos || [])
        .filter(video => video?.url && video?.title)
        .map(video => {
          const track = toTrack(video.url, video.title);
          return [track.videoId, track];
        })
    ).values()];
    if (!tracks.length) {
      throw new Error("Playlist tidak memiliki video publik yang dapat diputar.");
    }
    return {
      title: playlist.title || "Lofi Radio",
      tracks
    };
  };

  const resolveYoutubeRadio = async query => {
    const input = String(query || "").trim();
    if (!input) throw new Error("Masukkan judul, URL video, atau URL playlist YouTube.");

    if (/^https?:\/\//i.test(input)) {
      const url = validateYoutubeUrl(input);
      if (new URL(url).searchParams.has("list")) {
        const playlist = await resolveYoutubePlaylist(url);
        return { ...playlist, mode: "playlist", searchQuery: null };
      }

      const seedTrack = await searchYoutube({ videoId: getYoutubeVideoId(url) });
      if (!seedTrack?.title) {
        throw new Error("Tidak bisa membaca judul dari video YouTube tersebut.");
      }
      const results = await searchYoutube(seedTrack.title);
      const tracks = [
        toTrack(url, seedTrack.title),
        ...(results?.videos || [])
          .filter(video => video?.url && video?.title)
          .map(video => toTrack(video.url, video.title))
      ];
      return {
        title: seedTrack.title,
        tracks: [...new Map(tracks.map(track => [track.videoId, track])).values()]
          .slice(0, maxSearchResults),
        mode: "search",
        searchQuery: seedTrack.title
      };
    }

    const results = await searchYoutube(input);
    const tracks = (results?.videos || [])
      .filter(video => video?.url && video?.title)
      .slice(0, maxSearchResults)
      .map(video => toTrack(video.url, video.title));
    const uniqueTracks = [...new Map(tracks.map(track => [track.videoId, track])).values()];
    if (!uniqueTracks.length) {
      throw new Error(`Tidak menemukan hasil YouTube untuk "${input}".`);
    }
    return { title: input, tracks: uniqueTracks, mode: "search", searchQuery: input };
  };

  const getUpcomingTracks = (session, limit = 1) => {
    if (session.radio?.mode === "playlist" && session.radio.tracks.length) {
      return Array.from({ length: limit }, (_, index) => {
        const trackIndex = (session.radio.nextIndex + index) % session.radio.tracks.length;
        return session.radio.tracks[trackIndex];
      });
    }
    if (session.radio) {
      return session.radio.tracks.slice(
        session.radio.nextIndex,
        session.radio.nextIndex + limit
      );
    }
    return session.queue.slice(0, limit);
  };

  const fillRadioTracks = session => {
    const radio = session.radio;
    if (
      !radio ||
      radio.mode !== "search" ||
      radio.searching ||
      radio.exhausted ||
      radio.tracks.length - radio.nextIndex > prefetchThreshold
    ) return radio?.searchTask || Promise.resolve();

    radio.searching = true;
    radio.searchTask = (async () => {
      try {
        const currentTitle = session.current?.title || radio.lastTrackTitle || radio.searchQuery;
        const queryCandidates = [
          `${radio.searchQuery} similar to ${currentTitle}`,
          `${radio.searchQuery} mix`,
          `${currentTitle} similar songs`
        ];
        let foundNewTracks = false;

        for (const searchQuery of queryCandidates) {
          const normalizedQuery = searchQuery.toLowerCase();
          if (radio.searchQueries.has(normalizedQuery)) continue;
          radio.searchQueries.add(normalizedQuery);
          radio.searchAttempts++;
          const results = await searchYoutube(searchQuery);
          const newTracks = (results?.videos || [])
            .filter(video => video?.url && video?.title)
            .map(video => toTrack(video.url, video.title))
            .filter(track => !radio.seenVideoIds.has(track.videoId))
            .slice(0, maxSearchResults);

          if (!newTracks.length) continue;
          for (const track of newTracks) radio.seenVideoIds.add(track.videoId);
          radio.tracks.push(...newTracks);
          radio.searchError = null;
          foundNewTracks = true;
          break;
        }

        if (!foundNewTracks && radio.searchAttempts >= 30) {
          radio.exhausted = true;
        }
      } catch (error) {
        logDiscordError("[DISCORD RADIO] Gagal mencari track tambahan:", error);
        radio.searchError = error?.message || String(error);
        radio.searchAttempts++;
        if (radio.searchAttempts >= 30) radio.exhausted = true;
      } finally {
        radio.searching = false;
        radio.searchTask = null;
      }
    })();
    return radio.searchTask;
  };

  const getNextRadioTrack = async session => {
    const radio = session.radio;
    if (!radio) return null;

    if (radio.nextIndex >= radio.tracks.length && radio.mode === "search") {
      await fillRadioTracks(session);
    }
    if (radio.mode === "playlist" && radio.tracks.length) {
      const track = radio.tracks[radio.nextIndex++ % radio.tracks.length];
      radio.lastTrackTitle = track.title;
      return track;
    }

    const track = radio.tracks[radio.nextIndex];
    if (track) {
      radio.nextIndex++;
      radio.lastTrackTitle = track.title;
      return track;
    }
    if (radio.searchError) {
      throw new Error(`Pencarian lagu radio gagal: ${radio.searchError}`);
    }
    return null;
  };

  return {
    getNextRadioTrack,
    getUpcomingTracks,
    fillRadioTracks,
    resolveYoutubeRadio
  };
};

import axios from "axios";

const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

const weatherDescriptions = new Map([
  [0, "Cerah"],
  [1, "Cerah berawan"],
  [2, "Berawan sebagian"],
  [3, "Berawan"],
  [45, "Berkabut"],
  [48, "Kabut tebal"],
  [51, "Gerimis ringan"],
  [53, "Gerimis sedang"],
  [55, "Gerimis lebat"],
  [56, "Gerimis beku ringan"],
  [57, "Gerimis beku lebat"],
  [61, "Hujan ringan"],
  [63, "Hujan sedang"],
  [65, "Hujan lebat"],
  [66, "Hujan beku ringan"],
  [67, "Hujan beku lebat"],
  [71, "Salju ringan"],
  [73, "Salju sedang"],
  [75, "Salju lebat"],
  [77, "Butiran salju"],
  [80, "Hujan lokal ringan"],
  [81, "Hujan lokal sedang"],
  [82, "Hujan lokal lebat"],
  [85, "Hujan salju lokal ringan"],
  [86, "Hujan salju lokal lebat"],
  [95, "Badai petir"],
  [96, "Badai petir dengan hujan es ringan"],
  [99, "Badai petir dengan hujan es lebat"]
]);

const normalizeLocation = value => String(value || "")
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ")
  .trim();

const findLocation = async query => {
  const { data } = await axios.get(GEOCODING_URL, {
    params: {
      name: query,
      count: 10,
      language: "id",
      format: "json"
    },
    timeout: 15000
  });
  const results = Array.isArray(data.results) ? data.results : [];
  if (!results.length) return null;

  const normalizedQuery = normalizeLocation(query);
  return results.find(location =>
    location.country_code === "ID" &&
    normalizeLocation(location.name) === normalizedQuery
  ) || results.find(location => location.country_code === "ID") || results[0];
};

const getWeather = async location => {
  const { data } = await axios.get(FORECAST_URL, {
    params: {
      latitude: location.latitude,
      longitude: location.longitude,
      current: [
        "temperature_2m",
        "relative_humidity_2m",
        "apparent_temperature",
        "precipitation",
        "weather_code",
        "wind_speed_10m",
        "wind_direction_10m"
      ].join(","),
      daily: [
        "temperature_2m_max",
        "temperature_2m_min",
        "precipitation_probability_max"
      ].join(","),
      forecast_days: 1,
      timezone: "auto"
    },
    timeout: 15000
  });

  if (!data.current || !data.daily) {
    throw new Error("Penyedia cuaca tidak mengembalikan data kondisi saat ini.");
  }
  return data;
};

const formatNumber = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value))
  ? `${Number(value).toFixed(1).replace(/\.0$/, "")}`
  : "Tidak tersedia";

const getWindDirection = degrees => {
  if (degrees === null || degrees === undefined || degrees === "" || !Number.isFinite(Number(degrees))) {
    return "Tidak tersedia";
  }
  const directions = ["utara", "timur laut", "timur", "tenggara", "selatan", "barat daya", "barat", "barat laut"];
  return directions[Math.round(Number(degrees) / 45) % directions.length];
};

const formatLocalTime = value => {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!match) return String(value || "Tidak tersedia");
  return `${match[3]}-${match[2]}-${match[1]} pukul ${match[4]}.${match[5]}`;
};

const handler = async (m, { sock, text, usedPrefix, command }) => {
  const query = String(text || "").trim();
  if (!query) {
    return m.reply(`Masukkan nama kota atau daerah.\nContoh: ${usedPrefix + command} Jakarta`);
  }

  try {
    const location = await findLocation(query);
    if (!location) {
      return m.reply(`Lokasi "${query}" tidak ditemukan. Coba masukkan nama kota atau kabupaten yang lebih spesifik.`);
    }

    const data = await getWeather(location);
    const current = data.current;
    const daily = data.daily;
    const weatherCode = Number(current.weather_code);
    const description = weatherDescriptions.get(weatherCode) || `Kondisi cuaca (kode ${weatherCode})`;
    const locationParts = [
      location.name,
      location.admin2,
      location.admin1,
      location.country
    ].filter((part, index, list) => part && list.indexOf(part) === index);

    const message = [
      `Info cuaca: ${locationParts.join(", ")}`,
      `Waktu lokal: ${formatLocalTime(current.time)} (${data.timezone || location.timezone || "zona waktu setempat"})`,
      `Kondisi: ${description}`,
      `Suhu: ${formatNumber(current.temperature_2m)} °C`,
      `Terasa seperti: ${formatNumber(current.apparent_temperature)} °C`,
      `Kelembapan: ${formatNumber(current.relative_humidity_2m)}%`,
      `Curah hujan saat ini: ${formatNumber(current.precipitation)} mm`,
      `Angin: ${formatNumber(current.wind_speed_10m)} km/jam dari arah ${getWindDirection(current.wind_direction_10m)}`,
      `Perkiraan hari ini: ${formatNumber(daily.temperature_2m_min?.[0])}–${formatNumber(daily.temperature_2m_max?.[0])} °C`,
      `Peluang hujan tertinggi hari ini: ${formatNumber(daily.precipitation_probability_max?.[0])}%`,
      "",
      "Sumber: Open-Meteo"
    ].join("\n");

    await sock.sendMessage(m.chat, { text: message }, { quoted: m });
  } catch (error) {
    console.error("[CUACA] Gagal mengambil data:", error.message);
    await m.reply("Data cuaca sedang tidak dapat diambil. Coba lagi beberapa saat.");
  }
};

handler.command = ["cuaca", "weather"];
handler.help = ["cuaca <nama kota atau daerah>"];
handler.tags = ["info"];

export default handler;

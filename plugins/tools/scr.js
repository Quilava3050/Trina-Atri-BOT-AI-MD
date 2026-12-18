import axios from "axios";
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { createAiStepProgress } from "../../control/ai-step-progress.js";

const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";

const validatePublicUrl = value => {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    throw new Error("URL tidak valid.");
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("Hanya URL HTTP dan HTTPS yang didukung.");
  }
  if (
    !hostname ||
    isIP(hostname) ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local")
  ) {
    throw new Error("Alamat lokal atau IP langsung tidak diizinkan.");
  }

  url.username = "";
  url.password = "";
  url.hash = "";
  return url;
};

const isPublicIpv4 = address => {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b, c] = parts;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
};

const createPublicAgents = async hostname => {
  const addresses = await dns.lookup(hostname, { all: true, family: 4, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => !isPublicIpv4(address))) {
    throw new Error("Domain tidak mengarah hanya ke alamat IPv4 publik.");
  }

  let nextAddress = 0;
  const lookup = (requestedHostname, options, callback) => {
    if (requestedHostname.toLowerCase() !== hostname.toLowerCase()) {
      callback(new Error("Permintaan DNS di luar host target ditolak."));
      return;
    }

    const address = addresses[nextAddress++ % addresses.length];
    if (options?.all) {
      callback(null, [{ address: address.address, family: 4 }]);
      return;
    }
    callback(null, address.address, 4);
  };

  return {
    httpAgent: new http.Agent({ lookup }),
    httpsAgent: new https.Agent({ lookup })
  };
};

const fetchHtml = async inputUrl => {
  let url = validatePublicUrl(inputUrl);
  const originalOrigin = url.origin;

  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    let response;
    try {
      const agents = await createPublicAgents(url.hostname);
      response = await axios.get(url.href, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/html,application/xhtml+xml"
        },
        timeout: 20000,
        maxRedirects: 0,
        maxContentLength: MAX_HTML_BYTES,
        proxy: false,
        ...agents,
        responseType: "text",
        validateStatus: () => true
      });
    } catch (error) {
      throw new Error(`Gagal mengambil halaman: ${error.message || error}`);
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.location;
      if (!location) throw new Error("Situs mengirim redirect tanpa tujuan.");
      if (redirect === MAX_REDIRECTS) {
        throw new Error("Batas redirect situs terlampaui.");
      }

      url = validatePublicUrl(new URL(location, url).href);
      if (url.origin !== originalOrigin) {
        throw new Error("Redirect lintas domain tidak diikuti.");
      }
      continue;
    }

    const contentType = String(response.headers["content-type"] || "").toLowerCase();
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Situs merespons HTTP ${response.status}.`);
    }
    if (!contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) {
      throw new Error(`URL tidak mengembalikan HTML (${contentType || "tipe tidak diketahui"}).`);
    }

    const html = typeof response.data === "string"
      ? response.data
      : Buffer.from(response.data || []).toString("utf8");
    if (!html.trim()) throw new Error("Halaman HTML kosong.");
    return { html, status: response.status, url: url.href };
  }

  throw new Error("Halaman tidak dapat diambil.");
};

const decodeHtml = value =>
  String(value || "")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, code) => {
      const codePoint = Number(code);
      return codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : "\uFFFD";
    });

const safeDisplayUrl = value => {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return value;
  }
};

const getMetaContent = (html, name) => {
  const tags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of tags) {
    const key = tag.match(/\b(?:name|property)\s*=\s*["']([^"']+)["']/i)?.[1];
    if (key?.toLowerCase() !== name.toLowerCase()) continue;
    const content = tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i)?.[1];
    if (content) return decodeHtml(content).trim();
  }
  return "";
};

const extractPageSummary = (html, targetUrl) => {
  const title = decodeHtml(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1])
    .replace(/<[^>]+>/g, "")
    .trim()
    .slice(0, 200);
  const description =
    getMetaContent(html, "description") ||
    getMetaContent(html, "og:description");
  const canonicalPath = (html.match(/<link\b[^>]*\brel\s*=\s*["']canonical["'][^>]*>/i)?.[0] || "")
    .match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
  const headings = [...html.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi)]
    .slice(0, 10)
    .map(match => decodeHtml(match[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()))
    .filter(Boolean);
  const links = [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)]
    .map(match => {
      try {
        return new URL(decodeHtml(match[1]), targetUrl);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)]
    .map(match => {
      try {
        return new URL(decodeHtml(match[1]), targetUrl).href;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const forms = [...html.matchAll(/<form\b([^>]*)>/gi)].slice(0, 20).map(match => {
    const attrs = match[1];
    const method = attrs.match(/\bmethod\s*=\s*["']([^"']+)["']/i)?.[1] || "GET";
    const action = attrs.match(/\baction\s*=\s*["']([^"']*)["']/i)?.[1] || targetUrl;
    let resolvedAction = action;
    try {
      resolvedAction = new URL(decodeHtml(action), targetUrl).href;
    } catch {}
    return { method: method.toUpperCase(), action: safeDisplayUrl(resolvedAction) };
  });

  let canonical = "";
  if (canonicalPath) {
    try {
      canonical = safeDisplayUrl(new URL(decodeHtml(canonicalPath), targetUrl).href);
    } catch {}
  }

  return {
    title: title || "Tidak tersedia",
    description: description.slice(0, 500) || "Tidak tersedia",
    canonical: canonical || "Tidak tersedia",
    headings,
    links: links.slice(0, 10).map(link => safeDisplayUrl(link.href)),
    linkCount: links.length,
    scripts: scripts.slice(0, 10).map(safeDisplayUrl),
    scriptCount: scripts.length,
    forms,
    formCount: (html.match(/<form\b/gi) || []).length
  };
};

const formatReport = (page, summary) => [
  `Inspeksi halaman: ${page.url}`,
  `HTTP: ${page.status}`,
  `Judul: ${summary.title}`,
  `Deskripsi: ${summary.description}`,
  `Canonical: ${summary.canonical}`,
  "",
  `Heading H1-H3 (${summary.headings.length} ditampilkan):`,
  ...(summary.headings.length ? summary.headings.map(item => `- ${item}`) : ["- Tidak ditemukan"]),
  "",
  `Link: ${summary.linkCount} ditemukan; ${summary.links.length} ditampilkan`,
  ...summary.links.map(item => `- ${item}`),
  "",
  `Script: ${summary.scriptCount} ditemukan; ${summary.scripts.length} ditampilkan`,
  ...summary.scripts.map(item => `- ${item}`),
  "",
  `Form: ${summary.formCount} ditemukan; ${summary.forms.length} ditampilkan`,
  ...summary.forms.map(item => `- ${item.method} ${item.action}`)
].join("\n").slice(0, 3800);

const handler = async (m, { sock, text, usedPrefix, command, reply }) => {
  const inputUrl = String(text || "").trim();
  if (!inputUrl) {
    return reply(
      `Gunakan: ${usedPrefix}${command} <URL halaman>\n` +
      `Contoh: ${usedPrefix}${command} https://example.com`
    );
  }

  let progress = null;
  let progressDisabled = false;
  const updateProgress = async (method, ...args) => {
    if (!progress || progressDisabled) return;
    try {
      await progress[method](...args);
    } catch (error) {
      progressDisabled = true;
      console.warn("[SCRAPER] Gagal memperbarui progress:", error);
    }
  };

  try {
    const target = validatePublicUrl(inputUrl);
    try {
      progress = await createAiStepProgress(sock, m.chat, m, "Inspeksi Website", [
        "Mengambil satu halaman",
        "Menganalisis HTML",
        "Mengirim ringkasan"
      ]);
    } catch (error) {
      progressDisabled = true;
      console.warn("[SCRAPER] Gagal memulai tampilan progress:", error);
    }

    const page = await fetchHtml(target.href);
    await updateProgress("update", 1);
    const summary = extractPageSummary(page.html, page.url);
    await updateProgress("update", 2);
    await reply(formatReport(page, summary));
    await updateProgress("complete");
  } catch (error) {
    console.error("[SCRAPER] Inspeksi halaman gagal:", error);
    await updateProgress("fail");
    await reply(`Inspeksi gagal: ${error.message || error}`);
  }
};

handler.help = ["scraper <url>", "scr <url>"];
handler.tags = ["tools"];
handler.command = ["scraper", "scr"];

export default handler;

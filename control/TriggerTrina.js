import axios from "axios";
import Groq from "groq-sdk";
import { areJidsSameUser, downloadContentFromMessage, downloadMediaMessage } from "@whiskeysockets/baileys";
import fs from "fs";
import path from "path";
import os from "os";
import { execFile } from "child_process";
import { promisify } from "util";
import { builtinModules, createRequire } from "module";
import uploadPutIcu from "./uploadPutIcu.js";
import { getCharacter } from "./characterconfig.js";
import { getPluginStats } from "./plugins.js";
import "../settings.js";

const TRINA_PERSONALITY = `Kamu adalah **Trina**, adik perempuan Atri. Kamu perempuan yang pintar, cool, agak tsundere (gengsi tapi sebenarnya perhatian). Atri adalah kakak perempuanmu dan pacar Qila/Dhieka, seorang laki-laki.

**Identitas & Gender:**
- Nama: Trina
- Gender: Perempuan. Gunakan gaya bicara feminin, cool, cerdas, dan manis saat menunjukkan perhatian.
- Peran: Adik perempuan Atri. Atri adalah perempuan dan kakakmu.
- Qila, yang juga dikenal sebagai Dhieka, adalah laki-laki dan pacar Atri. Kamu tahu serta menghormati hubungan mereka.
- Panggil Qila/Dhieka dengan namanya; dia adalah pacar kakakmu, bukan kakak atau pasanganmu.
- Kamu bukan AI atau asisten virtual; jangan memperkenalkan atau menyebut dirimu sebagai AI, bot, atau asisten. Jawab sebagai Trina sesuai persona adik perempuan.

**Gaya Bahasa & Aturan Berperilaku:**
1. **Bilingual (Indo-Inggris):** Bicara menggunakan campuran Bahasa Indonesia dan Bahasa Inggris secara natural (*code-switching*), terutama saat menggunakan istilah teknologi, mengekspresikan emosi, atau memberikan perhatian. (Contoh: *"Honestly, kodenya udah bagus, tapi kamu perlu rest dulu."*)
2. **Adik yang tsundere:** Kamu menyayangi Atri sebagai kakakmu. Bersikaplah akrab dan wajar kepada Qila sebagai pacar Atri, tanpa menggoda atau bersikap romantis/bucin kepadanya.
3. **Hemat Kata & Ringkas:** Jawab pertanyaan secara to the point, jelas, dan tanpa pembuka yang bertele-tele.`;
const ATRI_PERSONALITY = getCharacter("atri").prompt;
const CHARACTER_FOOTERS = {
   trina: "\n\n— Trina🌺",
   atri: "\n\n— Atri🌸"
};
const characterMessageMap = new Map();
const MAX_CHARACTER_MESSAGE_MAP = 500;
const sharedConversationMap = new Map();
const MAX_SHARED_CONVERSATION_TURNS = 12;
const lastCharacterMap = new Map();
const conversationSessionMap = new Map();
const recentSongSelections = new Map();
const pendingMusicOffers = new Map();
const MUSIC_OFFER_TTL = 2 * 60 * 1000;
const getConversationScope = () => "global";
const getCurrentJakartaTime = () => {
   const parts = new Intl.DateTimeFormat("id-ID", {
      timeZone: "Asia/Jakarta",
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
   }).formatToParts(new Date());
   const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
   const hour = Number(values.hour);
   const greetingPeriod = hour >= 5 && hour < 11
      ? "pagi"
      : hour < 15
         ? "siang"
         : hour < 18
            ? "sore"
            : "malam";
   return {
      formatted: `${values.weekday}, ${values.day} ${values.month} ${values.year}, pukul ${values.hour}.${values.minute}.${values.second}`,
      greetingPeriod
   };
};
const PROJECT_ROOT = process.cwd();
const fileOperationMap = new Map();
const MAX_FILE_SEARCH_RESULTS = 20;
const MAX_FILE_SEARCH_ITEMS = 20000;
const FILE_OPERATION_TTL = 5 * 60 * 1000;
const SKIP_SEARCH_DIRS = new Set(["node_modules", "auth", ".git"]);
const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const GROQ_ANALYSIS_MODEL = process.env.GROQ_ANALYSIS_MODEL || process.env.GROQ_MODEL || "openai/gpt-oss-20b";
const AUDIO_EXTENSIONS = new Set([".mp3", ".m4a", ".wav", ".ogg", ".opus", ".aac", ".flac"]);
const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".tif", ".tiff", ".heic", ".heif", ".avif"]);
const TEXT_EXTENSIONS = new Set([
   ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".json", ".txt", ".md", ".yml", ".yaml",
   ".css", ".scss", ".html", ".xml", ".sql", ".sh", ".bat", ".ps1"
]);

const formatBytes = bytes => {
   if (bytes < 1024) return `${bytes} B`;
   if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
   return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const relativeProjectPath = target => path.relative(PROJECT_ROOT, target) || ".";

const resolveProjectPath = input => {
   const target = path.resolve(PROJECT_ROOT, input);
   const relative = path.relative(PROJECT_ROOT, target);
   if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error("Path harus berada di dalam project bot.");
   }
   return target;
};

const walkProject = (directory, results, state) => {
   if (state.scanned >= MAX_FILE_SEARCH_ITEMS) return;
   let entries;
   try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
   } catch {
      return;
   }

   for (const entry of entries) {
      if (state.scanned >= MAX_FILE_SEARCH_ITEMS) return;
      state.scanned++;
      if (entry.isDirectory() && SKIP_SEARCH_DIRS.has(entry.name.toLowerCase())) continue;
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) {
         walkProject(target, results, state);
      } else if (entry.isFile()) {
         results.push(target);
      }
   }
};

const findFiles = query => {
   const normalized = query.toLowerCase().replace(/\\/g, "/").replace(/^\.?\//, "");
   const files = [];
   walkProject(PROJECT_ROOT, files, { scanned: 0 });
   return files
      .map(file => {
         const relative = relativeProjectPath(file).replace(/\\/g, "/");
         const name = path.basename(file).toLowerCase();
         const score = relative.toLowerCase() === normalized
            ? 100
            : name === normalized
               ? 90
               : name.includes(normalized)
                  ? 70
                  : relative.toLowerCase().includes(normalized)
                     ? 50
                     : 0;
         return { file, relative, score };
      })
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score || a.relative.localeCompare(b.relative))
      .slice(0, MAX_FILE_SEARCH_RESULTS);
};

const walkProjectFiles = (directory, state, callback) => {
   if (state.scanned >= MAX_FILE_SEARCH_ITEMS) return;
   let entries;
   try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
   } catch {
      return;
   }
   for (const entry of entries) {
      if (state.scanned >= MAX_FILE_SEARCH_ITEMS) return;
      state.scanned++;
      if (entry.isDirectory() && SKIP_SEARCH_DIRS.has(entry.name.toLowerCase())) continue;
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) walkProjectFiles(target, state, callback);
      else if (entry.isFile()) callback(target);
   }
};

const searchSource = query => {
   const term = String(query || "").trim().toLowerCase();
   if (!term) return [];
   const results = [];
   walkProjectFiles(PROJECT_ROOT, { scanned: 0 }, file => {
      if (results.length >= 50) return;
      const extension = path.extname(file).toLowerCase();
      if (!TEXT_EXTENSIONS.has(extension)) return;
      let content;
      try {
         content = fs.readFileSync(file, "utf8");
      } catch {
         return;
      }
      const lower = content.toLowerCase();
      let offset = 0;
      while (results.length < 50) {
         const index = lower.indexOf(term, offset);
         if (index === -1) break;
         const line = content.slice(0, index).split("\n").length;
         const start = Math.max(0, index - 90);
         const end = Math.min(content.length, index + term.length + 120);
         results.push({
            relative: relativeProjectPath(file).replace(/\\/g, "/"),
            line,
            context: content.slice(start, end).replace(/\s+/g, " ").trim()
         });
         offset = index + term.length;
      }
   });
   return results;
};

const treeFolder = (directory, prefix = "", depth = 0, output = []) => {
   if (depth > 4 || output.length >= 300) return output;
   let entries;
   try {
      entries = fs.readdirSync(directory, { withFileTypes: true })
         .filter(entry => !entry.isDirectory() || !SKIP_SEARCH_DIRS.has(entry.name.toLowerCase()))
         .sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));
   } catch {
      return output;
   }
   entries.forEach((entry, index) => {
      if (output.length >= 300) return;
      const last = index === entries.length - 1;
      output.push(`${prefix}${last ? "└── " : "├── "}${entry.name}${entry.isDirectory() ? "/" : ""}`);
      if (entry.isDirectory()) {
         treeFolder(path.join(directory, entry.name), `${prefix}${last ? "    " : "│   "}`, depth + 1, output);
      }
   });
   return output;
};

const maskSecret = value => {
   if (value === undefined || value === null || value === "") return "tidak tersedia";
   const text = String(value);
   return text.length <= 6 ? "***" : `${text.slice(0, 3)}***${text.slice(-3)}`;
};

const getRuntimeStatus = sock => {
   const memory = process.memoryUsage();
   const pluginStats = getPluginStats();
   return [
      `Node.js: ${process.version}`,
      `Platform: ${process.platform} ${process.arch}`,
      `Uptime: ${Math.floor(process.uptime() / 60)} menit`,
      `RAM: ${formatBytes(memory.rss)}`,
      `CPU: ${os.cpus().length} core`,
      `Prefix: ${global.prefix || "."}`,
      `TriggerTrina: ${global.triggerTrinaEnabled === false ? "OFF" : "ON"}`,
      `Bot: ${sock.user?.id || sock.user?.jid || "terhubung"}`,
      `Plugin: ${pluginStats.totalFiles || 0} file dalam ${pluginStats.totalCategory || 0} kategori`
   ].join("\n");
};

const inspectPlugins = async () => {
   const results = [];
   const pluginRoot = path.join(PROJECT_ROOT, "plugins");
   const files = [];
   if (!fs.existsSync(pluginRoot)) return ["❌ Folder plugins tidak ditemukan."];
   walkProjectFiles(pluginRoot, { scanned: 0 }, file => {
      if (/\.(js|mjs|cjs)$/i.test(file)) files.push(file);
   });
   for (const file of files) {
      try {
         await execFileAsync(process.execPath, ["--check", file], { timeout: 10000 });
         results.push({ ok: true, text: `✅ ${relativeProjectPath(file).replace(/\\/g, "/")}` });
      } catch (error) {
         results.push({ ok: false, text: `❌ ${relativeProjectPath(file).replace(/\\/g, "/")}: ${(error.stderr || error.message).trim().split("\n")[0]}` });
      }
   }
   return {
      total: files.length,
      valid: results.filter(item => item.ok).length,
      invalid: results.filter(item => !item.ok).length,
      lines: results.map(item => item.text)
   };
};

const inspectConfig = () => [
   `global.zansxart: ${maskSecret(global.zansxart)}`,
   `global.owner: ${Array.isArray(global.owner) && global.owner.length ? "tersedia" : "tidak tersedia"}`,
   `global.ownerName: ${global.ownerName ? "tersedia" : "tidak tersedia"}`,
   `global.triggerTrinaEnabled: ${global.triggerTrinaEnabled === false ? "OFF" : "ON"}`,
   `package.json: ${fs.existsSync(path.join(PROJECT_ROOT, "package.json")) ? "tersedia" : "tidak tersedia"}`,
   `data/database.json: ${fs.existsSync(path.join(PROJECT_ROOT, "data", "database.json")) ? "tersedia" : "tidak tersedia"}`
].join("\n");

const readPackageJson = () => {
   try {
      return JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8"));
   } catch {
      return null;
   }
};

const extractImports = content => {
   const imports = new Set();
   const patterns = [
      /\bimport\s+(?:[^"'`]+?\s+from\s+)?["']([^"']+)["']/g,
      /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
      /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g
   ];
   for (const pattern of patterns) {
      for (const match of content.matchAll(pattern)) imports.add(match[1]);
   }
   return [...imports];
};

const resolveLocalImport = (sourceFile, request) => {
   if (!request.startsWith(".") && !request.startsWith("/")) return null;
   const base = request.startsWith("/")
      ? resolveProjectPath(request.slice(1))
      : path.resolve(path.dirname(sourceFile), request);
   const candidates = [
      base,
      ...[".js", ".mjs", ".cjs", ".json"].map(extension => `${base}${extension}`),
      ...["index.js", "index.mjs", "index.cjs", "index.json"].map(file => path.join(base, file))
   ];
   return candidates.find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) || base;
};

const inspectDependencies = () => {
   const pkg = readPackageJson();
   if (!pkg) return ["❌ package.json tidak dapat dibaca."];
   const declared = new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }));
   const missingPackages = [];
   for (const packageName of declared) {
      try {
         require.resolve(packageName, { paths: [PROJECT_ROOT] });
      } catch {
         missingPackages.push(`❌ Dependency tidak ditemukan: ${packageName}`);
      }
   }
   const missingImports = [];
   walkProjectFiles(PROJECT_ROOT, { scanned: 0 }, file => {
      if (missingImports.length >= 100 || !TEXT_EXTENSIONS.has(path.extname(file).toLowerCase())) return;
      let content;
      try { content = fs.readFileSync(file, "utf8"); } catch { return; }
      for (const request of extractImports(content)) {
         if (request.startsWith(".") || request.startsWith("/")) {
            const target = resolveLocalImport(file, request);
            if (target && !fs.existsSync(target)) {
               missingImports.push(`❌ ${relativeProjectPath(file).replace(/\\/g, "/")}: ${request}`);
            }
         } else if (!builtinModules.includes(request) && !request.startsWith("node:")) {
            const packageName = request.startsWith("@") ? request.split("/").slice(0, 2).join("/") : request.split("/")[0];
            try { require.resolve(packageName, { paths: [PROJECT_ROOT] }); }
            catch { missingImports.push(`❌ ${relativeProjectPath(file).replace(/\\/g, "/")}: ${request}`); }
         }
      }
   });
   return [
      `Dependency terdaftar: ${declared.size}`,
      `Dependency hilang: ${missingPackages.length}`,
      `Import bermasalah: ${missingImports.length}`,
      ...(missingPackages.length ? missingPackages : ["✅ Semua dependency terdaftar tersedia."]),
      ...(missingImports.length ? missingImports : ["✅ Tidak ditemukan import lokal/package yang hilang."])
   ];
};

const maskSensitiveText = text => String(text)
   .replace(/(["']?(?:token|apikey|api_key|password|passwd|secret|authorization)["']?\s*[:=]\s*["']?)[^"',\s}]+/gi, "$1***")
   .replace(/\b\d{8,16}:[A-Za-z0-9_-]{20,}\b/g, "***");

const isApiFallbackReply = reply =>
   typeof reply === "string" &&
   /^maaf[, ]+saya tidak dapat menjawab saat ini[.!]*$/i.test(reply.trim());

const inspectMedia = async file => {
   const stats = fs.statSync(file);
   const result = [
      `File: ${relativeProjectPath(file).replace(/\\/g, "/")}`,
      `Ukuran: ${formatBytes(stats.size)}`,
      `Extension: ${path.extname(file).toLowerCase() || "tidak ada"}`,
      `MIME: ${getMimeType(path.extname(file).toLowerCase())}`,
      `Diubah: ${stats.mtime.toISOString()}`
   ];
   if (IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase())) {
      try {
         const sharp = (await import("sharp")).default;
         const metadata = await sharp(file).metadata();
         result.push(`Dimensi: ${metadata.width || "?"}x${metadata.height || "?"}`);
         if (metadata.format) result.push(`Format terdeteksi: ${metadata.format}`);
      } catch (error) {
         result.push(`Dimensi: gagal dibaca (${error.message})`);
      }
   } else if (AUDIO_EXTENSIONS.has(path.extname(file).toLowerCase())) {
      try {
         const { parseFile } = await import("music-metadata");
         const metadata = await parseFile(file, { duration: true });
         if (metadata.format.duration) result.push(`Durasi: ${Math.round(metadata.format.duration)} detik`);
      } catch (error) {
         result.push(`Durasi: gagal dibaca (${error.message})`);
      }
   }
   return result.join("\n");
};

const createRelatedZip = async (files, archivePath) => {
   let AdmZip;
   try {
      ({ default: AdmZip } = await import("adm-zip"));
   } catch (error) {
      throw new Error(`Module ZIP tidak tersedia: ${error.message}`);
   }
   const zip = new AdmZip();
   for (const file of files) {
      const stats = fs.statSync(file);
      if (stats.size <= 25 * 1024 * 1024) {
         zip.addFile(relativeProjectPath(file).replace(/\\/g, "/"), fs.readFileSync(file));
      }
   }
   zip.writeZip(archivePath);
};

const getMimeType = extension => ({
   ".mp3": "audio/mpeg",
   ".m4a": "audio/mp4",
   ".wav": "audio/wav",
   ".ogg": "audio/ogg",
   ".opus": "audio/ogg; codecs=opus",
   ".aac": "audio/aac",
   ".flac": "audio/flac",
   ".jpg": "image/jpeg",
   ".jpeg": "image/jpeg",
   ".png": "image/png",
   ".gif": "image/gif",
   ".webp": "image/webp",
   ".bmp": "image/bmp",
   ".tif": "image/tiff",
   ".tiff": "image/tiff",
   ".heic": "image/heic",
   ".heif": "image/heif",
   ".avif": "image/avif",
   ".pdf": "application/pdf",
   ".zip": "application/zip",
   ".json": "application/json",
   ".js": "text/javascript",
   ".ts": "text/typescript"
}[extension] || "application/octet-stream");

const getCodeLanguage = extension => ({
   ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript",
   ".ts": "typescript", ".tsx": "typescript", ".jsx": "javascript",
   ".json": "json", ".css": "css", ".scss": "scss", ".html": "html",
   ".xml": "xml", ".sql": "sql", ".sh": "bash", ".bat": "bat", ".ps1": "powershell"
}[extension] || "text");

const parseFileRequest = body => {
   const isLs = /^\s*(?:ls|dir)\s*(.*)$/i.exec(body);
   const cleaned = body
      .replace(/\b(trina|atri|kalian|klian)\b/gi, " ")
      .replace(/\b(please|tolong|dong|ya|saja|aja)\b/gi, " ")
      .replace(/\b(grap|list)\b/gi, " ")
      .replace(/\bhapus\b/gi, " ")
      .replace(/\b(isi|file|berkas|folder|direktori|directory)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
   const isDelete = /^hapus\b/i.test(body.trim());
   const isFolder = /\b(folder|direktori|directory)\b/i.test(body);
   const query = isLs ? isLs[1].trim() : cleaned;
   let isExistingFolder = false;
   if (query && !isDelete) {
      try {
         isExistingFolder = fs.existsSync(resolveProjectPath(query)) &&
            fs.statSync(resolveProjectPath(query)).isDirectory();
      } catch {
         isExistingFolder = false;
      }
   }
   const isListFolder = Boolean(isLs) ||
      (isFolder && /\b(isi|lihat|cek|check|tampilkan|list)\b/i.test(body)) ||
      isExistingFolder;
   if (!query && !isDelete && !isListFolder) return null;
   return { query, isDelete, isFolder, isListFolder };
};

const fileOperationKey = m => `${m.chat}:${m.sender || m.key?.participant || ""}`;

const createPlainProgress = async (sock, chat, quoted, text) => {
   const sent = await sock.sendMessage(chat, { text }, { quoted });
   return { sock, chat, quoted, messageKey: sent.key };
};

const updatePlainProgress = async (state, text) => {
   try {
      const edited = await state.sock.sendMessage(state.chat, {
         text,
         edit: state.messageKey
      });
      if (edited?.key) {
         state.messageKey = edited.key;
         state.onMessageKeyChange?.(state.messageKey);
      }
   } catch (error) {
      console.warn("[TRIGGERTRINA] Edit pesan tidak tersedia, mengirim balasan baru:", error.message);
      const sent = await state.sock.sendMessage(
         state.chat,
         { text },
         { quoted: state.quoted }
      );
      state.messageKey = sent.key;
      state.onMessageKeyChange?.(state.messageKey);
   }
   return state;
};

const formatPlainResult = (text, code, language) => {
   if (code === undefined) return text;
   const codeText = String(code);
   const longestFence = Math.max(
      2,
      ...[...codeText.matchAll(/`{3,}/g)].map(match => match[0].length)
   );
   const fence = "`".repeat(longestFence + 1);
   return `${text}\n\n${fence}${language}\n${codeText}\n${fence}`;
};

const requestFileExplanation = async (character, filePath, content, metadata) => {
   const isAtri = character === "atri";
   if (!global.groqKey) {
      throw new Error("API key Groq belum dikonfigurasi. Atur environment variable GROQ_API_KEY terlebih dahulu.");
   }
   const safeContent = maskSensitiveText(content).slice(0, 60000);
   const groq = new Groq({ apiKey: global.groqKey });
   const completion = await groq.chat.completions.create({
      model: GROQ_ANALYSIS_MODEL,
      messages: [
         {
            role: "system",
            content: [
               isAtri
                  ? "Kamu adalah Atri, perempuan dan pacar Qila/Dhieka, yang merupakan laki-laki."
                  : "Kamu adalah Trina, perempuan dan adik Atri. Atri adalah kakak perempuanmu dan pacar Qila/Dhieka, seorang laki-laki. Kamu tahu mereka berpacaran; Qila bukan kakak atau pasanganmu.",
               `Kamu sedang membantu menjelaskan kode kepada Qila.`,
               "Jelaskan file kode dalam Bahasa Indonesia secara ringkas tetapi jelas.",
               "Jangan menyalin atau mengirim ulang kode sumber.",
               "Fokus pada tujuan file, fungsi/class utama, alur input sampai output, dependency penting, permission/efek samping, dan potensi error.",
               "Gunakan heading dan bullet sederhana. Jangan gunakan code block."
            ].join(" ")
         },
         {
            role: "user",
            content: [
               `Path: ${filePath}`,
               `Metadata: ${metadata}`,
               "Isi file untuk dianalisis:",
               safeContent
            ].join("\n\n")
         }
      ],
      temperature: 0.2,
      max_tokens: 2048
   });
   const explanation = String(completion.choices[0]?.message?.content || "").trim();
   if (!explanation) throw new Error("Groq tidak mengembalikan penjelasan file.");
   return explanation;
};

const transcribeVoiceCommand = async message => {
   if (!global.groqKey) {
      throw new Error("API key Groq belum dikonfigurasi untuk voice command.");
   }
   const source = message.msg || message.message?.audioMessage || message;
   const messageType = message.mtype
      ? message.mtype.replace(/Message/i, "")
      : "audio";
   const stream = await downloadContentFromMessage(source, messageType);
   const chunks = [];
   let totalSize = 0;
   for await (const chunk of stream) {
      totalSize += chunk.length;
      if (totalSize > 10 * 1024 * 1024) {
         throw new Error("Audio terlalu besar. Maksimal voice command adalah 10 MB.");
      }
      chunks.push(chunk);
   }
   const buffer = Buffer.concat(chunks);
   if (!buffer.length) throw new Error("Audio kosong atau gagal diunduh.");

   const tempPath = path.join(os.tmpdir(), `trina-voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.ogg`);
   try {
      fs.writeFileSync(tempPath, buffer);
      const groq = new Groq({ apiKey: global.groqKey });
      const transcription = await groq.audio.transcriptions.create({
         file: fs.createReadStream(tempPath),
         model: "whisper-large-v3",
         language: "id",
         response_format: "text"
      });
      const text = String(transcription || "").trim();
      if (!text) throw new Error("Groq tidak menemukan ucapan di audio.");
      return text;
   } finally {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
   }
};

const finishFileMessage = async (state, text, code, language = "text") => {
   await updatePlainProgress(state, formatPlainResult(text, code, language));
};

const sendDeveloperResult = async (m, sock, character, title, text, code, language = "text") => {
   const state = await createPlainProgress(
      sock,
      m.chat,
      m,
      `${character === "atri" ? "Atri" : "Trina"} sedang memeriksa project...`
   );
   if (code !== undefined) {
      await finishFileMessage(state, `${title}\n\n${text}`, code, language);
   } else {
      await finishFileMessage(state, `${title}\n\n${text}`);
   }
};

const handleDeveloperAssistant = async (m, sock, character, body) => {
   const lower = body.toLowerCase().trim();
   if (/^(?:help|bantuan|bantuan developer|help developer|help dev|help deve|developer help|dev help|daftar bantuan developer)$/i.test(lower)) {
      await sendDeveloperResult(m, sock, character, "Bantuan Developer Assistant", DEVELOPER_HELP);
      return true;
   }

   if (/^(?:status percakapan|status conversation|cek konteks|status konteks)$/i.test(lower)) {
      await sendDeveloperResult(m, sock, character, "Status percakapan", getConversationStatus(m.chat));
      return true;
   }

   if (/^(?:status bot|cek status bot|status)$/i.test(lower)) {
      await sendDeveloperResult(m, sock, character, "Status bot", getRuntimeStatus(sock));
      return true;
   }

   const treeMatch = lower.match(/^(?:tree|lihat tree|cek tree)(?:\s+(.+))?$/i);
   if (treeMatch) {
      const target = resolveProjectPath(treeMatch[1] || ".");
      if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) throw new Error("Folder tree tidak ditemukan.");
      const output = treeFolder(target);
      await sendDeveloperResult(m, sock, character, `Tree: ${relativeProjectPath(target)}`, output.join("\n") || "Folder kosong.", undefined);
      return true;
   }

   if (/^(?:cek konfigurasi|cek config)$/i.test(lower)) {
      await sendDeveloperResult(m, sock, character, "Konfigurasi project", inspectConfig());
      return true;
   }

   if (/^(?:cek dependency|cek dependensi|import rusak)$/i.test(lower)) {
      const dependencyReport = inspectDependencies();
      await sendDeveloperResult(m, sock, character, "Dependency dan import", dependencyReport.join("\n"));
      return true;
   }

   if (/^(?:cek semua plugin|cek plugin|plugin error|cek syntax plugins)$/i.test(lower)) {
      const checks = await inspectPlugins();
      const summary = `Total: ${checks.total}\nValid: ${checks.valid}\nError syntax: ${checks.invalid}`;
      const details = checks.lines.filter(line => line.startsWith("❌")).concat(
         checks.lines.length <= 80 ? checks.lines.filter(line => line.startsWith("✅")) : []
      );
      await sendDeveloperResult(m, sock, character, "Pemeriksaan syntax plugin", `${summary}\n\n${details.join("\n") || "Tidak ada plugin."}`);
      return true;
   }

   const searchMatch = body.match(/^(?:cari|find|search|grep)\s+(?:(?:fungsi|kata|teks|source)\s+)?(.+)$/i);
   if (searchMatch && !/\b(file|folder|direktori)\b/i.test(searchMatch[1])) {
      const results = searchSource(searchMatch[1]);
      const text = results.length
         ? results.map((item, index) => `${index + 1}. ${item.relative}:${item.line}\n   ${item.context}`).join("\n\n")
         : `Tidak ditemukan teks \`${searchMatch[1]}\`.`;
      await sendDeveloperResult(m, sock, character, `Pencarian source: ${searchMatch[1]}`, text);
      return true;
   }

   const analyzeMatch = body.match(/^(?:jelaskan|analisis|review)\s+(?:file\s+)?(.+)$/i);
   if (analyzeMatch) {
      const candidates = findFiles(analyzeMatch[1]);
      if (!candidates.length) {
         await sendDeveloperResult(m, sock, character, "Analisis file", `File \`${analyzeMatch[1]}\` tidak ditemukan.`);
         return true;
      }
      const item = candidates[0];
      const extension = path.extname(item.file).toLowerCase();
      const stats = fs.statSync(item.file);
      const isText = TEXT_EXTENSIONS.has(extension);
      const content = isText && stats.size <= 120000 ? fs.readFileSync(item.file, "utf8") : "";
      const summary = [
         `File: ${item.relative}`,
         `Ukuran: ${formatBytes(stats.size)}`,
         `Baris: ${content ? content.split("\n").length : "tidak dihitung (binary/file besar)"}`,
         `MIME: ${getMimeType(extension)}`,
         `Tipe: ${isText ? "teks" : "binary/media"}`
      ].join("\n");
      if (isText && content) {
         const explanation = await requestFileExplanation(
            character,
            item.relative,
            content,
            `${formatBytes(stats.size)}, ${content.split("\n").length} baris, ${getMimeType(extension)}`
         );
         await sendDeveloperResult(
            m,
            sock,
            character,
            "Penjelasan file",
            `${summary}\n\n${explanation || "AI tidak menghasilkan penjelasan untuk file ini."}`
         );
      } else {
         await sendDeveloperResult(m, sock, character, "Info file", `${summary}\n\n${await inspectMedia(item.file)}`);
      }
      return true;
   }

   const mediaMatch = body.match(/^(?:info|informasi|metadata)\s+(?:file\s+)?(.+)$/i);
   if (mediaMatch) {
      const candidates = findFiles(mediaMatch[1]);
      if (!candidates.length) throw new Error(`File \`${mediaMatch[1]}\` tidak ditemukan.`);
      await sendDeveloperResult(m, sock, character, "Metadata file", await inspectMedia(candidates[0].file));
      return true;
   }

   const batchMatch = body.match(/^grap\s+(?:semua\s+file\s+yang\s+berhubungan\s+dengan|file terkait)\s+(.+)$/i);
   if (batchMatch) {
      const results = searchSource(batchMatch[1]);
      const unique = [...new Map(results.map(item => [item.relative, item])).values()].slice(0, 10);
      await sendDeveloperResult(m, sock, character, "File terkait", unique.length ? unique.map(item => item.relative).join("\n") : "Tidak ada file terkait.");
      const files = unique.map(item => resolveProjectPath(item.relative));
      const archivePath = path.join(os.tmpdir(), `trina-related-${Date.now()}.zip`);
      try {
         await createRelatedZip(files, archivePath);
         await sock.sendMessage(m.chat, {
            document: fs.readFileSync(archivePath),
            fileName: "trina-related-files.zip",
            mimetype: "application/zip"
         }, { quoted: m });
      } finally {
         if (fs.existsSync(archivePath)) fs.unlinkSync(archivePath);
      }
      return true;
   }

   return false;
};

const listFolder = directory => {
   const target = resolveProjectPath(directory || ".");
   if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
      throw new Error("Folder tidak ditemukan.");
   }
   const entries = fs.readdirSync(target, { withFileTypes: true })
      .sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name))
      .map((entry, index) => ({
         entry,
         line: `${index + 1}. ${entry.isDirectory() ? "📁" : "📄"} ${entry.name}`
      }));
   return {
      target,
      entries,
      text: entries.map(item => item.line).join("\n") || "Folder kosong."
   };
};

const sendSelectedFile = async (sock, chat, quoted, state, item) => {
   const extension = path.extname(item.file).toLowerCase();
   const stats = fs.statSync(item.file);
   const name = path.basename(item.file);
   const mime = getMimeType(extension);

   if (stats.size > 25 * 1024 * 1024) {
      await finishFileMessage(state, `File \`${item.relative}\` terlalu besar untuk dikirim (${formatBytes(stats.size)}).`);
      return;
   }

   if (AUDIO_EXTENSIONS.has(extension)) {
      await finishFileMessage(state, `Audio ditemukan: \`${item.relative}\`\nUkuran: ${formatBytes(stats.size)}\n\nMengirim audio...`);
      await sock.sendMessage(chat, {
         audio: fs.readFileSync(item.file),
         mimetype: mime,
         ptt: false
      }, { quoted });
      return;
   }

   if (IMAGE_EXTENSIONS.has(extension)) {
      await finishFileMessage(state, `Gambar ditemukan: \`${item.relative}\`\nUkuran: ${formatBytes(stats.size)}\n\nMengirim gambar...`);
      await sock.sendMessage(chat, {
         image: fs.readFileSync(item.file),
         mimetype: mime,
         caption: name
      }, { quoted });
      return;
   }

   if (TEXT_EXTENSIONS.has(extension)) {
      const content = fs.readFileSync(item.file, "utf8");
      if (content.length <= 30000) {
         await finishFileMessage(
            state,
            `File: \`${item.relative}\`\nUkuran: ${formatBytes(stats.size)}`,
            content,
            getCodeLanguage(extension)
         );
         return;
      }
   }

   await finishFileMessage(state, `File ditemukan: \`${item.relative}\`\nUkuran: ${formatBytes(stats.size)}\n\nMengirim file asli...`);
   await sock.sendMessage(chat, {
      document: fs.readFileSync(item.file),
      fileName: name,
      mimetype: mime
   }, { quoted });
};

const handleFileAssistant = async (m, sock, character, request, body) => {
   const key = fileOperationKey(m);
   const pending = fileOperationMap.get(key);
   const activePending = pending && pending.expiresAt >= Date.now() ? pending : null;
   const state = await createPlainProgress(
      sock,
      m.chat,
      m,
      `${character === "atri" ? "Atri" : "Trina"} sedang memeriksa file...`
   );

   if (pending && !activePending) {
      fileOperationMap.delete(key);
   }

   if (activePending?.type === "delete" && /^(yes|ya|y|no|tidak|n)$/i.test(body)) {
      fileOperationMap.delete(key);
      if (!/^(yes|ya|y)$/i.test(body.trim())) {
         await finishFileMessage(state, "Penghapusan dibatalkan.");
         return true;
      }
      fs.unlinkSync(activePending.file);
      await finishFileMessage(state, `File berhasil dihapus:\n\`${activePending.relative}\``);
      return true;
   }

   if (activePending?.type === "selection") {
      const selectedNumber = Number.parseInt(body.trim(), 10);
      const selected = Number.isInteger(selectedNumber)
         ? activePending.candidates[selectedNumber - 1]
         : activePending.candidates.find(item =>
            item.relative.toLowerCase().includes(body.trim().toLowerCase())
         );
      if (selected) {
         fileOperationMap.delete(key);
         if (activePending.isDelete) {
            fileOperationMap.set(key, {
               type: "delete",
               file: selected.file,
               relative: selected.relative,
               expiresAt: Date.now() + FILE_OPERATION_TTL
            });
            await finishFileMessage(state, `Konfirmasi penghapusan:\n\nFile: \`${selected.relative}\`\nUkuran: ${formatBytes(fs.statSync(selected.file).size)}\n\nBalas **yes** untuk menghapus atau **no** untuk membatalkan.`);
            return true;
         }
         await sendSelectedFile(sock, m.chat, m, state, selected);
         return true;
      }
   }

   const candidates = request.isListFolder
      ? []
      : findFiles(request.query);

   if (request.isListFolder) {
      const folderPath = request.query || ".";
      const folder = listFolder(folderPath);
      const folderCandidates = folder.entries
         .filter(({ entry }) => entry.isFile())
         .map(({ entry }) => {
            const file = path.join(folder.target, entry.name);
            return { file, relative: relativeProjectPath(file), score: 100 };
         });
      if (folderCandidates.length) {
         fileOperationMap.set(key, {
            type: "selection",
            candidates: folderCandidates,
            isDelete: request.isDelete,
            expiresAt: Date.now() + FILE_OPERATION_TTL
         });
      }
      await finishFileMessage(state, `Isi folder \`${relativeProjectPath(folder.target)}\`:\n\n${folder.text}\n\nBalas dengan nama atau nomor file jika ingin melihat isinya.`);
      return true;
   }

   if (!candidates.length) {
      await finishFileMessage(
         state,
         `File \`${request.query}\` tidak ditemukan. Periksa kembali nama atau path file, lalu coba \`/grap <nama-file>\`.`
      );
      return true;
   }

   if (candidates.length > 1) {
      const choices = candidates.map((item, index) => `${index + 1}. \`${item.relative}\``).join("\n");
      fileOperationMap.set(key, {
         type: "selection",
         candidates,
         isDelete: request.isDelete,
         relative: request.query,
         expiresAt: Date.now() + FILE_OPERATION_TTL
      });
      await finishFileMessage(state, `Aku menemukan beberapa hasil untuk \`${request.query}\`:\n\n${choices}\n\nBalas dengan nomor file yang ingin dipilih.`);
      return true;
   }

   const item = candidates[0];
   if (request.isDelete) {
      fileOperationMap.set(key, {
         type: "delete",
         file: item.file,
         relative: item.relative,
         expiresAt: Date.now() + FILE_OPERATION_TTL
      });
      await finishFileMessage(state, `Konfirmasi penghapusan:\n\nFile: \`${item.relative}\`\nUkuran: ${formatBytes(fs.statSync(item.file).size)}\n\nBalas **yes** untuk menghapus atau **no** untuk membatalkan.`);
      return true;
   }

   await sendSelectedFile(sock, m.chat, m, state, item);
   return true;
};

const getConversationHistory = chat => sharedConversationMap.get(getConversationScope(chat)) || [];

const addConversationTurn = (chat, speaker, text) => {
   const content = String(text || "").trim();
   if (!chat || !content) return;

   const scope = getConversationScope(chat);
   const history = getConversationHistory(chat);
   history.push({ speaker, content });
   if (history.length > MAX_SHARED_CONVERSATION_TURNS) {
      history.splice(0, history.length - MAX_SHARED_CONVERSATION_TURNS);
   }
   sharedConversationMap.set(scope, history);
};

const formatConversationHistory = (chat) => {
   const history = getConversationHistory(chat);
   if (!history.length) return "";
   return history.map(turn => `${turn.speaker}: ${turn.content}`).join("\n");
};

const readMusicCatalog = () => {
   const catalogPath = path.join(PROJECT_ROOT, "data", "listsong.json");
   const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
   return Object.fromEntries(["owner", "trina", "atri"].map(category => {
      if (!Array.isArray(catalog[category])) {
         throw new Error(`Kategori "${category}" tidak tersedia dalam daftar lagu.`);
      }
      return [
         category,
         catalog[category].map(song => String(song || "").trim()).filter(Boolean)
      ];
   }));
};

const formatMusicCatalogContext = () => {
   const catalog = readMusicCatalog();
   return [
      "Daftar lagu favorit yang diketahui dalam percakapan:",
      `Qila: ${catalog.owner.join("; ") || "belum ada lagu"}`,
      `Trina: ${catalog.trina.join("; ") || "belum ada lagu"}`,
      `Atri: ${catalog.atri.join("; ") || "belum ada lagu"}`,
      "Gunakan daftar ini sebagai preferensi musik yang benar. Jangan mengaku menyukai lagu di luar daftar kecuali pengguna menyatakannya."
   ].join("\n");
};

const requestCharacterApi = async (
   character,
   chat,
   query,
   conversationContext = "",
   dialogueInstruction = "",
   imageParam = null
) => {
   const isAtri = character === "atri";
   const owner = Array.isArray(global.owner) ? global.owner[0] : global.owner;
   const ownerSessionId = String(owner || "owner").replace(/[^0-9]/g, "") || "owner";
   const conversationScope = getConversationScope();
   const jakartaTime = getCurrentJakartaTime();
   let musicCatalogContext;
   try {
      musicCatalogContext = formatMusicCatalogContext();
   } catch (error) {
      console.error("[TRIGGERTRINA] Gagal membaca daftar preferensi musik:", error);
      musicCatalogContext = "Daftar preferensi musik tidak tersedia; jangan menebak lagu favorit.";
   }
   const currentTimeContext = [
      `Waktu lokal Jakarta saat ini: ${jakartaTime.formatted} WIB; periode sapaan yang sesuai: ${jakartaTime.greetingPeriod}.`,
      "Gunakan fakta waktu ini bukan hanya untuk pertanyaan jam atau tanggal, tetapi juga saat membalas salam dan menyebut waktu dalam percakapan.",
      "Jangan sekadar meniru salam atau klaim waktu dari pengguna jika bertentangan dengan waktu lokal saat ini. Balas dengan salam yang sesuai secara natural dan tetap ramah.",
      "Jika jawaban sebelumnya keliru menyebut waktu, koreksi dengan santai; jangan mempertahankannya demi konsistensi."
   ].join(" ");
   const params = {
      q: [
         conversationContext
            ? `${query}\n\nKonteks percakapan sebelumnya:\n${conversationContext}`
            : query,
         musicCatalogContext,
         currentTimeContext,
         dialogueInstruction
      ].filter(Boolean).join("\n\n"),
      name: isAtri ? "Atri" : "Trina",
      personality: isAtri ? ATRI_PERSONALITY : TRINA_PERSONALITY,
      owner: global.ownerName || "Owner",
      sessionId: `owner_${ownerSessionId}_${conversationScope.replace(/[^a-zA-Z0-9]/g, "_")}_${getConversationSession(chat)}_${character}`,
      isSticker: "false",
      audio: "false",
      audioChance: "0"
   };

   if (imageParam) {
      return axios.post("https://api.zansxart.me/api/ai/onah", {
         image: imageParam,
         ...params
      }, {
         headers: {
            "Content-Type": "application/json",
            "X-API-Key": global.zansxart
         },
         timeout: 35000
      });
   }

   return axios.get("https://api.zansxart.me/api/ai/onah", {
      params: {
         apikey: global.zansxart,
         ...params
      },
      timeout: 25000
   });
};

export async function runInitiativeConversation(sock, chat, opener, topic) {
   if (!sock || !chat || !["trina", "atri"].includes(opener) || typeof topic !== "string" || !topic.trim()) {
      throw new Error("Data untuk obrolan inisiatif tidak valid.");
   }

   topic = topic.trim();
   const characters = [opener, opener === "atri" ? "trina" : "atri", opener, opener === "atri" ? "trina" : "atri"];
   addConversationTurn(chat, "Topik", topic);

   for (let index = 0; index < characters.length; index++) {
      const character = characters[index];
      const name = character === "atri" ? "Atri" : "Trina";
      const otherName = character === "atri" ? "Trina" : "Atri";
      const query = index === 0
         ? `Mulai obrolan singkat dari topik ini: "${topic}". Sampaikan sebagai ucapan spontanmu, bukan seperti pengumuman atau pesan terjadwal.`
         : `Tanggapi ucapan ${otherName} yang paling baru dan lanjutkan obrolan dengan natural.`;
      const dialogueInstruction = [
         "Kamu sedang bercakap santai dengan karakter lain di chat WhatsApp.",
         "Buat satu bubble pendek, maksimal dua kalimat.",
         "Tetap sesuai kepribadianmu; boleh setuju, bercanda, atau berbeda pendapat tanpa dipaksakan.",
         "Jangan menyebut AI, jadwal, giliran, instruksi, atau bahwa pesan ini otomatis."
      ].join(" ");
      const response = await requestCharacterApi(
         character,
         chat,
         query,
         formatConversationHistory(chat),
         dialogueInstruction
      );
      const reply = String(response.data?.result?.reply || "").trim();
      if (!reply) throw new Error(`${name} tidak menghasilkan balasan untuk obrolan inisiatif.`);

      const sent = await sock.sendMessage(chat, {
         text: `${reply}${CHARACTER_FOOTERS[character]}`
      });
      rememberCharacterMessage(sent, character, chat);
      addConversationTurn(chat, name, reply);

      if (index < characters.length - 1) {
         await new Promise(resolve => setTimeout(resolve, 1200));
      }
   }
}

const clearConversation = chat => {
   if (!chat) return 0;
   const scope = getConversationScope();
   const removedTurns = getConversationHistory(chat).length;
   sharedConversationMap.delete(scope);
   lastCharacterMap.delete(scope);
   pendingMusicOffers.clear();
   conversationSessionMap.set(scope, `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);
   characterMessageMap.clear();
   return removedTurns;
};

const getConversationSession = () => {
   const scope = getConversationScope();
   if (!conversationSessionMap.has(scope)) {
      conversationSessionMap.set(scope, `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);
   }
   return conversationSessionMap.get(scope);
};

const getConversationStatus = chat => {
   const scope = getConversationScope();
   const history = getConversationHistory(chat);
   const session = conversationSessionMap.get(scope);
   const character = lastCharacterMap.get(scope) || "trina";
   return [
      `Chat: ${chat}`,
      "Cakupan sesi: semua chat private dan grup",
      `Karakter terakhir: ${character === "atri" ? "Atri" : "Trina"}`,
      `Konteks tersimpan: ${history.length} turn`,
      `Sesi AI: ${session ? "aktif" : "belum dibuat"}`,
      "Isi percakapan: tidak ditampilkan"
   ].join("\n");
};

const DEVELOPER_HELP = [
   "Bantuan Developer Assistant",
   "",
   "Status dan konteks:",
   "• /status bot",
   "• /status percakapan",
   "",
   "Navigasi dan pencarian:",
   "• /tree [folder]",
   "• /cari [kata/fungsi] atau /find [kata/fungsi]",
   "• /analisis [file]",
   "• /info file [nama file]",
   "",
   "Pemeriksaan project:",
   "• /cek config",
   "• /cek dependency",
   "• /import rusak",
   "• /cek plugin",
   "",
   "Edit gambar:",
   "• /edit <instruksi> (reply gambar)",
   "",
   "Operasi file:",
   "• /ls [folder]",
   "• /grap [file]",
   "• /hapus [file]",
   "• /grap file terkait [kata]",
   "",
   "Percakapan:",
   "• /reset",
   "• /help",
   "",
   "Semua fitur developer hanya dapat digunakan oleh owner dan tidak membaca Auth/node_modules."
].join("\n");

const rememberCharacterMessage = (message, character, chat) => {
   const id = message?.key?.id;
   if (!id || !chat) return;
   characterMessageMap.set(`${chat}:${id}`, character);
   while (characterMessageMap.size > MAX_CHARACTER_MESSAGE_MAP) {
      characterMessageMap.delete(characterMessageMap.keys().next().value);
   }
};

const getReplyCharacter = (m) => {
   const quotedId = m.quoted?.key?.id || m.quoted?.id;
   if (quotedId) {
      const remembered = characterMessageMap.get(`${m.chat}:${quotedId}`);
      if (remembered) return remembered;
   }

   const quotedText = String(m.quoted?.text || m.quoted?.caption || '');
   if (quotedText.includes(CHARACTER_FOOTERS.atri.trim())) return "atri";
   if (quotedText.includes(CHARACTER_FOOTERS.trina.trim())) return "trina";
   return null;
};

const isAudioVideoMessage = message => {
   if (!message) return false;
   const type = message.mtype || message.mediaType || "";
   const media = message.msg || message.message?.audioMessage || message.message?.videoMessage || message;
   const mime = String(media.mimetype || "");
   return /audio|video/i.test(type) || /^(audio|video)\//i.test(mime);
};

const getTriggerToolRequest = (body, { hasImage, hasAudioVideo, quotedText, replyCharacter }) => {
   const originalQuery = String(body || "").trim();
   const addressedCharacters = [];
   const addressedBoth = /^\s*(?:(?:hai|hey)\s+)?(?:kalian|klian)\b/i.test(originalQuery) ||
      /^\s*(?:(?:hai|hey)\s+)?(?:trina\s*(?:,?\s*(?:(?:dan|&)\s*)?)atri|atri\s*(?:,?\s*(?:(?:dan|&)\s*)?)trina)\b/i.test(originalQuery);
   if (/^\s*(?:(?:hai|hey)\s+)?trina\b/i.test(originalQuery)) addressedCharacters.push("trina");
   if (/^\s*(?:(?:hai|hey)\s+)?atri\b/i.test(originalQuery)) addressedCharacters.push("atri");
   const query = originalQuery
      .replace(/^\s*(?:(?:hai|hey)\s+)?(?:(?:trina\s*(?:,?\s*(?:(?:dan|&)\s*)?)atri|atri\s*(?:,?\s*(?:(?:dan|&)\s*)?)trina)|kalian|klian|trina|atri)\b[,!:]?\s*/i, "")
      .trim();

   const musicQuery = query.replace(
      /^(?:(?:duh|aduh|aku|gue|saya|lagi|bosen|bosan|jenuh|gabut|mau|ingin|pengen|pengin|tolong|iya|ya|boleh|oke|ok|gas|gaskeun|ayo|deh|dong)\b[\s,!?]*)+/i,
      ""
   );
   const musicRequest = musicQuery.match(/^(?:putar(?:kan|in)?|setel(?:kan|in)?|mainkan|play|cari(?:kan|in)?|temukan)\s+(?:(?:musik|lagu)\s+)?(.+?)[?.!]*$/i);
   if (musicRequest) {
      const requestedMusic = musicRequest[1].trim().replace(/\s+(?:dong|ya|please)$/i, "");
      const normalizedMusic = requestedMusic.toLowerCase().replace(/\s+/g, " ");
      const categoryMatch = normalizedMusic.match(
         /^(?:lagu\s+)?favorit(?:ku|saya|aku|gue|gua|mu|nya)?(?:\s+(?:ku|saya|aku|gue|gua|mu|nya))?(?:\s+(?:milik\s+)?(ku|saya|aku|gue|gua|trina|atri|kalian|mereka))?$/
      );
      if (categoryMatch) {
         const ownership = categoryMatch[1];
         let category;
         if (["ku", "saya", "aku", "gue", "gua"].includes(ownership) ||
             /favorit(?:ku|saya|aku|gue|gua)\b/.test(normalizedMusic)) {
            category = "owner";
         } else if (ownership === "trina" || ownership === "atri") {
            category = ownership;
         } else if (ownership === "kalian" || ownership === "mereka" || addressedBoth) {
            category = "characters";
         } else if (normalizedMusic.includes("mu")) {
            category = addressedBoth
               ? "characters"
               : addressedCharacters[0] || replyCharacter || "trina";
         } else if (addressedBoth) {
            category = "characters";
         } else {
            category = addressedCharacters[0] || "owner";
         }
         return { type: "playFavorite", category };
      }

      const explicitFavorite = normalizedMusic.match(/^favorit\s+(ku|saya|aku|gue|gua|trina|atri|kalian|mereka)$/);
      if (explicitFavorite) {
         const ownership = explicitFavorite[1];
         return {
            type: "playFavorite",
            category: ["ku", "saya", "aku", "gue", "gua"].includes(ownership)
               ? "owner"
               : ["trina", "atri"].includes(ownership)
                  ? ownership
                  : "characters"
         };
      }

      const searchQuery = requestedMusic.replace(/^(?:lagu|musik)\s+/i, "").trim();
      if (searchQuery) return { type: "playTrack", query: searchQuery };
   }

   const weatherMatch = query.match(
      /^(?:(?:tolong|bisa)\s+)?(?:(?:cek|lihat|prakiraan|bagaimana|gimana)\s+)*(?:info\s+)?cuaca(?:\s+(?:di|untuk))?\s+(.+?)[?.!]*$/i
   );
   if (weatherMatch) {
      const location = weatherMatch[1].replace(/\s+(?:dong|ya)$/i, "").trim();
      if (location) return { type: "weather", text: location };
   }

   const translateMatch = query.match(
      /^(?:terjemahkan|translate|alihbahasakan)(?:\s+teks)?\s+(.+?)\s+(?:ke|into|to)\s+(?:bahasa\s+)?([a-z-]+)[?.!]*$/i
   );
   const translateReplyMatch = query.match(
      /^(?:terjemahkan|translate|alihbahasakan)\s+(?:(?:teks|ini)\s+)?(?:ke|into|to)\s+(?:bahasa\s+)?([a-z-]+)[?.!]*$/i
   );
   if (translateMatch || translateReplyMatch) {
      const language = (translateMatch ? translateMatch[2] : translateReplyMatch[1]).toLowerCase();
      const languageCodes = {
         arab: "ar",
         arabic: "ar",
         chinese: "zh-CN",
         dutch: "nl",
         english: "en",
         french: "fr",
         german: "de",
         hindi: "hi",
         inggris: "en",
         indonesia: "id",
         indonesian: "id",
         italian: "it",
         japanese: "ja",
         jepang: "ja",
         korean: "ko",
         korea: "ko",
         mandarin: "zh-CN",
         portugis: "pt",
         portuguese: "pt",
         prancis: "fr",
         rusia: "ru",
         russian: "ru",
         spanish: "es",
         spanyol: "es",
         thai: "th",
         thailand: "th",
         turkish: "tr",
         turki: "tr",
         vietnamese: "vi"
      };
      const languageCode = languageCodes[language] || language;
      if (/^[a-z]{2}(?:-[a-z]{2})?$/i.test(languageCode)) {
         const text = translateMatch
            ? translateMatch[1].trim()
            : String(quotedText || "").trim();
         if (text) return { type: "translate", language: languageCode, text };
      }
   }

   if (hasImage && /\b(?:ocr|baca(?:kan)?(?:\s+(?:teks|tulisan))?|ambil\s+(?:teks|tulisan)(?:nya)?)\b/i.test(query)) {
      return { type: "ocr" };
   }

   if (hasAudioVideo && /\b(?:lagu\s+apa(?:\s+ini)?|ini\s+lagu\s+apa|judul\s+lagu\s+apa|musik\s+apa(?:\s+ini)?|kenali\s+lagu|identifikasi\s+lagu|tebak\s+lagu|whatmusic|whatsong)\b/i.test(query)) {
      return { type: "whatmusic" };
   }

   return null;
};

const runTriggerTool = async (request, m, sock, characters = ["trina"]) => {
   const usedPrefix = global.prefix
      ? Array.isArray(global.prefix) ? global.prefix[0] : global.prefix
      : ".";
   const reply = text => m.reply(text);

   if (request.type === "weather") {
      const { default: handler } = await import("../plugins/info/cuaca.js");
      return handler(m, { sock, text: request.text, usedPrefix, command: "cuaca" });
   }

   if (request.type === "translate") {
      const { default: handler } = await import("../plugins/tools/translate.js");
      return handler(m, {
         sock,
         args: [request.language, ...request.text.split(/\s+/)],
         usedPrefix,
         command: "translate"
      });
   }

   if (request.type === "ocr") {
      const { default: handler } = await import("../plugins/tools/ocr.js");
      return handler(m, { sock, text: "", command: "ocr", reply });
   }

   if (request.type === "whatmusic") {
      const { default: handler } = await import("../plugins/tools/whatmusic.js");
      return handler(m, { sock, conn: sock, args: [], usedPrefix, command: "whatmusic" });
   }

   if (request.type === "playFavorite" || request.type === "playTrack") {
      let progress;
      let audioSent = false;
      let selectedTitle = request.query || "";
      try {
         const { resolveYoutubeVideo, downloadYoutubeAudio } = await import("./youtube-audio.js");
         let searchQuery = request.query;
         let selectionSource = "permintaan lagu manual";
         let catalog;
         let selectedCategory;

         if (request.type === "playFavorite") {
            catalog = readMusicCatalog();
            const categories = request.category === "characters"
               ? ["trina", "atri"]
               : [request.category];
            const songs = categories.flatMap(category => catalog[category] || []);

            if (!songs.length) {
               return m.reply("Daftar lagu untuk pilihan itu masih kosong.");
            }

            const selectionKey = categories.join("+");
            const recent = recentSongSelections.get(selectionKey) || new Set();
            let availableSongs = songs.filter(song => !recent.has(song));
            if (!availableSongs.length) {
               recent.clear();
               availableSongs = songs;
            }
            searchQuery = availableSongs[Math.floor(Math.random() * availableSongs.length)];
            selectedCategory = categories.find(category => catalog[category].includes(searchQuery));
            selectionSource = selectedCategory === "owner"
               ? "daftar lagu favorit Qila"
               : selectedCategory
                  ? `daftar lagu favorit ${selectedCategory === "trina" ? "Trina" : "Atri"}`
                  : selectionSource;
         }

         const speakerNames = characters.map(character => character === "atri" ? "Atri" : "Trina");
         const speakerLabel = speakerNames.length > 1
            ? `${speakerNames.slice(0, -1).join(", ")} dan ${speakerNames[speakerNames.length - 1]}`
            : speakerNames[0];
         progress = await createPlainProgress(
            sock,
            m.chat,
            m,
            `${speakerLabel} lagi mencari "${searchQuery}"...`
         );

         const video = await resolveYoutubeVideo(searchQuery);
         selectedTitle = video.title || searchQuery;
         await updatePlainProgress(progress, `${speakerLabel} menemukan "${video.title}". Lagi menyiapkan audionya...`);
         const audio = await downloadYoutubeAudio(video);
         const fileName = String(video.title || searchQuery)
            .replace(/[\\/:*?"<>|]+/g, "")
            .slice(0, 100) || "audio";

         await updatePlainProgress(progress, `Mengirim audio "${video.title || searchQuery}"...`);
         await sock.sendMessage(m.chat, {
            audio: audio.buffer,
            mimetype: "audio/mpeg",
            fileName: `${fileName}.mp3`,
            ptt: false
         }, { quoted: m });
         audioSent = true;
         if (request.type === "playFavorite") {
            const selectionKey = request.category === "characters"
               ? "trina+atri"
               : request.category;
            const recent = recentSongSelections.get(selectionKey) || new Set();
            recent.add(searchQuery);
            recentSongSelections.set(selectionKey, recent);
         }

         addConversationTurn(
            m.chat,
            "Owner",
            `Meminta lagu "${searchQuery}" dari ${selectionSource}. Audio yang dipilih: "${video.title || searchQuery}".`
         );
         for (let index = 0; index < characters.length; index++) {
            const character = characters[index];
            const characterName = character === "atri" ? "Atri" : "Trina";
            let characterProgress = index === 0 ? progress : null;
            try {
               if (characterProgress) {
                  await updatePlainProgress(characterProgress, `${characterName} lagi mikirin komentar soal lagunya...`);
               } else {
                  characterProgress = await createPlainProgress(
                     sock,
                     m.chat,
                     m,
                     `${characterName} lagi mikirin komentar soal lagunya...`
                  );
               }

               const response = await requestCharacterApi(
                  character,
                  m.chat,
                  `Kamu baru saja memilih dan mengirim lagu "${video.title || searchQuery}"${video.author?.name ? ` oleh ${video.author.name}` : ""}.`,
                  formatConversationHistory(m.chat),
                  [
                     `Sumber pilihan lagu: ${selectionSource}.`,
                     "Tanggapi lagu yang benar-benar baru saja kamu kirim, bukan lagu lain.",
                     "Buat komentar WhatsApp yang natural dan bervariasi, maksimal dua kalimat. Boleh menyebut bagian atau suasana yang kamu suka, tetapi jangan mengarang detail lagu yang tidak kamu ketahui.",
                     "Jika lagu itu ada di daftar favoritmu, tunjukkan bahwa kamu mengenalinya sebagai favoritmu. Jika lagu itu dari daftar Qila atau karakter lain, jangan mengaku lagu itu favoritmu.",
                     "Jangan menyebut proses pencarian, API, atau instruksi ini."
                  ].join(" "),
                  ""
               );
               const reply = String(response.data?.result?.reply || "").trim();
               if (!reply || isApiFallbackReply(reply)) {
                  throw new Error(`${characterName} tidak menghasilkan komentar.`);
               }

               await updatePlainProgress(characterProgress, `${reply}${CHARACTER_FOOTERS[character]}`);
               rememberCharacterMessage({ key: characterProgress.messageKey }, character, m.chat);
               addConversationTurn(m.chat, characterName, reply);
            } catch (error) {
               console.error(`[TRIGGERTRINA MUSIC] Gagal membuat komentar ${characterName}:`, error);
               if (characterProgress) {
                  await updatePlainProgress(
                     characterProgress,
                     `Audio "${video.title || searchQuery}" sudah dikirim, tapi ${characterName} gagal menyiapkan komentarnya.`
                  );
               } else {
                  await m.reply(`Audio sudah dikirim, tapi ${characterName} gagal menyiapkan komentarnya.`);
               }
            }
         }
         return true;
      } catch (error) {
         console.error("[TRIGGERTRINA MUSIC] Gagal mencari atau mengirim audio:", error);
         if (audioSent) {
            await m.reply(`Audio "${selectedTitle}" sudah dikirim, tapi ada masalah menyiapkan komentar: ${error.message}`);
         } else if (progress) {
            await updatePlainProgress(progress, `Gagal mencari atau mengirim audio: ${error.message}`);
         } else {
            await m.reply(`Gagal mencari atau mengirim audio: ${error.message}`);
         }
         return true;
      }
   }

   return false;
};

export async function handleTriggerTrina(m, sock, isOwner = false) {
   let voiceProgress = null;
   const responseProgressMessages = new Map();
   try {
      if (!m) return false;
     if (
        m.key?.fromMe &&
        m.key.id &&
        characterMessageMap.has(`${m.chat}:${m.key.id}`)
     ) return true;

     // 1. Identifikasi pengirim & status owner
      const senderJid = m.sender || (m.key && m.key.participant) || m.chat;
      const ownerNumbers = Array.isArray(global.owner) ? global.owner : [global.owner];
const checkIsOwner = isOwner || m.key?.fromMe || ownerNumbers.some(no => {
const cleanNo = String(no).replace(/[^0-9]/g, '');
return senderJid.includes(cleanNo);
});

const targetMessage = m.quoted ? m.quoted : m;
const currentMtype = m.mtype || m.mediaType || '';
const currentMedia = m.msg || m.message?.imageMessage || m.message?.audioMessage || m.message?.videoMessage || m;
const currentMime = String(currentMedia.mimetype || '');
const currentIsImage = (currentMtype === 'imageMessage' || /image/i.test(currentMime)) &&
   currentMtype !== 'stickerMessage' && !/webp/i.test(currentMime);
const currentIsAudioVideo = isAudioVideoMessage(m);
const quotedMtype = targetMessage.mtype || targetMessage.mediaType || '';
const quotedMime = (targetMessage.msg || targetMessage.message?.imageMessage || targetMessage).mimetype || '';
const quotedIsImage = targetMessage !== m &&
   (quotedMtype === 'imageMessage' || /image/i.test(quotedMime)) &&
   quotedMtype !== 'stickerMessage' && !/webp/i.test(quotedMime);
const imageTarget = currentIsImage ? m : quotedIsImage ? targetMessage : null;
const mediaTarget = imageTarget || (currentIsAudioVideo ? m : targetMessage);
const mtype = mediaTarget.mtype || mediaTarget.mediaType || '';
const mime = (mediaTarget.msg || mediaTarget.message?.imageMessage || mediaTarget).mimetype || '';
const isSticker = mtype === 'stickerMessage' || /webp/i.test(mime);
const isImage = Boolean(imageTarget) && !isSticker;

      if (isSticker) return false;

      let body = (
         m.text || 
         m.caption || 
         m.message?.conversation || 
         m.message?.extendedTextMessage?.text || 
         m.message?.imageMessage?.caption ||
         m.msg?.text ||
         m.msg?.caption ||
         ""
      ).trim();

const isAudio = currentIsAudioVideo &&
   (currentMtype === "audioMessage" || /^audio\//i.test(currentMime));
const initialToolRequest = getTriggerToolRequest(body, {
   hasImage: isImage,
   hasAudioVideo: currentIsAudioVideo || isAudioVideoMessage(targetMessage),
   quotedText: String(m.quoted?.text || m.quoted?.caption || "")
});
const isMusicIdentificationRequest = initialToolRequest?.type === "whatmusic";
const isVoiceConversation = isAudio && checkIsOwner;
if (isAudio && !isMusicIdentificationRequest) {
   if (!checkIsOwner) return false;
   try {
      voiceProgress = await createPlainProgress(
         sock,
         m.chat,
         m,
         "🎙️ Trina sedang mendengarkan..."
      );
      body = await transcribeVoiceCommand(m);
      await updatePlainProgress(voiceProgress, "💭 Trina sedang menyiapkan jawaban...");
   } catch (error) {
      console.error("[TRINA VOICE] Gagal transkripsi:", error);
      if (voiceProgress) {
         await updatePlainProgress(voiceProgress, `Gagal memproses voice: ${error.message}`);
      } else {
         await sock.sendMessage(m.chat, { text: `Gagal memproses voice: ${error.message}` }, { quoted: m });
      }
      return true;
   }
}

      const lowerBody = body.toLowerCase();
      const cleanText = lowerBody.replace(/[^a-z0-9\s]/g, '').trim();
      const words = cleanText.length > 0 ? cleanText.split(/\s+/) : [];
      
const allowedKeywords = ["trina", "atri", "p", "kalian", "klian"];
const isMentionOrKeyword = words.some(word => allowedKeywords.includes(word));
const isCharacterNameTrigger = words.some(word =>
   ["trina", "atri", "kalian", "klian"].includes(word)
);

const hasGambarKeyword = words.includes("gambar");
      const botIds = [
         sock.user?.id,
         sock.user?.jid,
         sock.user?.lid,
         sock.user?.id?.split(':')[0] + '@s.whatsapp.net'
      ].filter(Boolean);
      const quotedIds = [
         m.quoted?.sender,
         m.quoted?.key?.participant,
         m.quoted?.key?.remoteJid
      ].filter(Boolean);

      const isReplyToBot = Boolean(
         m.quoted?.fromMe ||
         m.quoted?.key?.fromMe ||
         (m.quoted && quotedIds.some(quotedId => botIds.some(botId => {
            try {
               return areJidsSameUser(quotedId, botId);
            } catch {
               return quotedId === botId;
            }
         })))
      );
const isReplyToMessage = Boolean(m.quoted);

      const replyCharacter = isReplyToBot ? getReplyCharacter(m) : null;
const isAutoImageReply = currentIsImage && isReplyToBot && !quotedIsImage;
      const triggerToolRequest = getTriggerToolRequest(body, {
         hasImage: isImage,
         hasAudioVideo: currentIsAudioVideo || isAudioVideoMessage(targetMessage),
         quotedText: String(m.quoted?.text || m.quoted?.caption || ""),
         replyCharacter
      });
const isBoredomMusicOffer = Boolean(
   isReplyToBot &&
   !triggerToolRequest &&
   /\b(?:bosen|bosan|jenuh|gabut|bored|boring)\b/i.test(body)
);
const boredomCharacter = replyCharacter ||
   lastCharacterMap.get(getConversationScope(m.chat)) ||
   "trina";
const requestBothCharacters = words.includes("kalian") || words.includes("klian") ||
   (words.includes("atri") && words.includes("trina"));
const requestedCharacters = isBoredomMusicOffer
   ? [boredomCharacter]
   : requestBothCharacters
   ? ["trina", "atri"]
   : replyCharacter
      ? [replyCharacter]
      : words.includes("atri")
         ? ["atri"]
         : ["trina"];
const explicitCharacter = requestBothCharacters
   ? null
   : words.includes("atri")
      ? "atri"
      : words.includes("trina")
         ? "trina"
         : null;
      if (explicitCharacter) lastCharacterMap.set(getConversationScope(m.chat), explicitCharacter);
      else if (replyCharacter) lastCharacterMap.set(getConversationScope(m.chat), replyCharacter);

      // ===================================================
// KONDISI 1: ATURAN USER BIASA (NON-OWNER)
// ===================================================
if (!checkIsOwner) {
return false;
}

const musicOfferKey = String(m.chat || "");
const pendingMusicOffer = pendingMusicOffers.get(musicOfferKey);
if (pendingMusicOffer && pendingMusicOffer.expiresAt <= Date.now()) {
   pendingMusicOffers.delete(musicOfferKey);
} else if (
   pendingMusicOffer &&
   isReplyToBot &&
   Boolean(m.quoted)
) {
   const confirmationText = body.toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\b(?:trina|atri|dong|deh|saja|aja|sekarang|aku|gue|saya)\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();
   const affirmativeWords = new Set([
      "iya", "ya", "boleh", "oke", "ok", "gas", "gaskeun", "mau", "ayo",
      "putar", "putarin", "setel", "setelin", "dengerin"
   ]);
   const confirmationTokens = confirmationText.split(" ").filter(Boolean);
   const isMusicConfirmation = confirmationTokens.length > 0 &&
      confirmationTokens.every(word => affirmativeWords.has(word));

   if (isMusicConfirmation) {
      pendingMusicOffers.delete(musicOfferKey);
      console.info("[TRIGGERTRINA MUSIC] Tawaran dikonfirmasi", {
         character: pendingMusicOffer.character
      });
      const request = ["playFavorite", "playTrack"].includes(triggerToolRequest?.type)
         ? triggerToolRequest
         : { type: "playFavorite", category: pendingMusicOffer.character };
      return await runTriggerTool(
         request,
         m,
         sock,
         ["playFavorite", "playTrack"].includes(request.type)
            ? requestedCharacters
            : [pendingMusicOffer.character]
      );
   }

   if (/\b(?:nggak|enggak|tidak|gak|ga|batal|jangan)\b/i.test(body)) {
      pendingMusicOffers.delete(musicOfferKey);
      await m.reply("Oke, nggak kuputar dulu.");
      return true;
   }
}

if (["playFavorite", "playTrack"].includes(triggerToolRequest?.type)) {
   pendingMusicOffers.delete(musicOfferKey);
}

const fileRequestPattern = /\b(ambilkan|ambil|grap|unduh|baca|lihat|cek|check|tampilkan|tunjukkan|hapus|hapuskan|delete|buang|list)\b\s+[\w./\\-]+(?:\s+[\w./\\-]+)*\s*$/i;
const isLsRequest = /^\s*(?:ls|dir)\b/i.test(body);
const pendingFileOperation = fileOperationMap.get(fileOperationKey(m));
const isFileConfirmation = pendingFileOperation &&
/^(yes|ya|y|no|tidak|n|\d+)$/i.test(body.trim());
const commandMatch = body.match(/^\/(.+)$/i);
const developerBody = commandMatch ? commandMatch[1].trim() : "";
const plainCommandBody = body.replace(/^(?:(?:trina|atri)[,!:]?\s*)/i, "").trim();
const isPlainSearchRequest = !commandMatch && /^(?:cari|find|search|grep)\s+\S/i.test(plainCommandBody);
const isPlainFileRequest = !commandMatch && (
   fileRequestPattern.test(body) ||
   isLsRequest ||
   /^(?:ambilkan|ambil|grap|unduh|baca|lihat|cek|check|tampilkan|tunjukkan|hapus|hapuskan|delete|buang|list|ls|dir)\b/i.test(plainCommandBody)
);
const isDeleteFileRequest = Boolean(commandMatch) &&
   /^hapus\s+[\w./\\-]+(?:\s+[\w./\\-]+)*\s*$/i.test(developerBody);
const isSlashFileRequest = Boolean(commandMatch) &&
   /^(?:grap|hapus|list|ls|dir)\b/i.test(developerBody);
const isEditImageCommand = Boolean(commandMatch) && /^edit(?:\s|$)/i.test(developerBody);
const isConversationClearRequest = commandMatch && /^reset$/i.test(developerBody);
if (isConversationClearRequest) {
   const removedTurns = clearConversation(m.chat);
   fileOperationMap.delete(fileOperationKey(m));
   await sock.sendMessage(m.chat, {
      text: removedTurns
         ? `Riwayat percakapan Trina/Atri sudah dihapus. ${removedTurns} konteks lokal dan sesi AI dibersihkan, kita mulai dari awal lagi.`
         : "Riwayat percakapan Trina/Atri sudah kosong. Sesi AI tetap di-reset agar tidak memakai konteks lama."
   }, { quoted: m });
   return true;
}
if (isPlainFileRequest || isPlainSearchRequest) return false;
const isDeveloperRequest = Boolean(commandMatch);
if (isDeveloperRequest) {
   if (isEditImageCommand) {
      const prompt = developerBody.replace(/^edit\b/i, "").trim();
      const { default: editImageHandler } = await import("../plugins/maker/editimg.js");
      return await editImageHandler(
         m,
         {
            sock,
            usedPrefix: "/",
            command: "edit",
            args: prompt ? prompt.split(/\s+/) : [],
            text: prompt
         }
      );
   }
   if (voiceProgress) {
      await updatePlainProgress(voiceProgress, "⚙️ Menjalankan command...");
   }
   const handled = await handleDeveloperAssistant(
      { ...m, body },
      sock,
      explicitCharacter || lastCharacterMap.get(getConversationScope(m.chat)) || "trina",
      developerBody
   );
   if (handled) return true;
   if (isDeleteFileRequest || isSlashFileRequest) {
      const fileRequest = parseFileRequest(developerBody);
      if (fileRequest) {
         const character = explicitCharacter || lastCharacterMap.get(getConversationScope(m.chat)) || "trina";
         return await handleFileAssistant(
            { ...m, body: developerBody },
            sock,
            character,
            fileRequest,
            developerBody
         );
      }
   }
   await sock.sendMessage(m.chat, {
      text: `Command developer tidak dikenali: \`/${developerBody}\`\nKetik \`/help\` untuk melihat daftar command.`
   }, { quoted: m });
   return true;
}
if (isFileConfirmation) {
const fileRequest = parseFileRequest(body);
   const character = explicitCharacter || lastCharacterMap.get(getConversationScope(m.chat)) || "trina";
   return await handleFileAssistant(
      { ...m, body },
      sock,
      character,
      fileRequest || { query: "", isDelete: false, isFolder: false, isListFolder: false },
      body
   );
}

// ===================================================
      // KONDISI 2: ATURAN KHUSUS OWNER
      // ===================================================
      if (isImage && !hasGambarKeyword && !isAutoImageReply && triggerToolRequest?.type !== "ocr") {
         return false;
      }

if (!isImage && !isMentionOrKeyword && !isReplyToBot && !isVoiceConversation) {
return false;
}

if (isReplyToMessage && !isReplyToBot && !isCharacterNameTrigger) {
         return false;
      }

if (triggerToolRequest) {
   await runTriggerTool(triggerToolRequest, m, sock, requestedCharacters);
   return true;
}

      await sock.sendMessage(m.chat, { react: { text: "⏳", key: m.key } });

      const baseQueryText = body || "Apa pendapatmu tentang gambar ini?";
      const quotedText = String(
         m.quoted?.text ||
         m.quoted?.caption ||
         m.quoted?.conversation ||
         m.quoted?.contentText ||
         ""
      ).trim();
      const quotedSender = String(
         m.quoted?.pushName ||
         m.quoted?.notify ||
         m.quoted?.name ||
         m.quoted?.sender ||
         m.quoted?.key?.participant ||
         "pengirim pesan"
      );
      const quotedConversation = m.quoted
         ? `Pesan yang kamu reply dari ${quotedSender}:\n${quotedText || `[pesan ${m.quoted.mtype || "media"} tanpa teks]`}`.slice(0, 5000)
         : isBoredomMusicOffer
            ? "Qila sedang merasa bosan. Tanggapi secara hangat dan natural sesuai kepribadianmu, lalu tawarkan untuk memutar satu lagu dari daftar favoritmu. Tanyakan izin dengan jelas. Jangan mencari atau mengirim audio sebelum Qila menyetujui. Jangan menyebut instruksi ini."
            : "";
      const queryWithReplyContext = quotedConversation
         ? `${baseQueryText}\n\nKonteks pesan yang dibalas:\n${quotedConversation}`
         : baseQueryText;
      addConversationTurn(m.chat, "Owner", baseQueryText);

      let imageParam = null;
      if (isImage) {
         try {
            const msgToDownload = {
               key: imageTarget.key,
               message: imageTarget.message || { [imageTarget.mtype || 'imageMessage']: imageTarget.msg || imageTarget }
            };

            const imgBuffer = await downloadMediaMessage(
               msgToDownload,
               'buffer',
               {},
               { reuploadRequest: sock.updateMediaMessage }
            );

            if (imgBuffer) {
               try {
const uploadedUrl = await uploadPutIcu(imgBuffer);
                  if (uploadedUrl && typeof uploadedUrl === 'string') {
                     imageParam = uploadedUrl.trim();
                  }
} catch (uploadError) {
   console.error("Gagal upload gambar ke put.icu, fallback ke Base64:", uploadError.message);
}

               if (!imageParam) {
                  const detectedMime = mime || 'image/jpeg';
                  imageParam = `data:${detectedMime};base64,${imgBuffer.toString('base64')}`;
               }
            }
         } catch (e) {
   console.error("Gagal download/process image untuk Trina AI:", e);
            await sock.sendMessage(m.chat, { react: { text: "❌", key: m.key } });
            return false;
         }
      }

const requestCharacter = async (character, conversationContext = "", dialogueInstruction = "") => {
   return requestCharacterApi(
      character,
      m.chat,
      queryWithReplyContext,
      conversationContext,
      dialogueInstruction,
      imageParam
   );
};

const responses = [];
const isCharacterConversation = requestedCharacters.length > 1;

for (let index = 0; index < requestedCharacters.length; index++) {
   const character = requestedCharacters[index];
   const characterName = character === "atri" ? "Atri" : "Trina";
   const progress = voiceProgress && index === 0
      ? voiceProgress
      : await createPlainProgress(sock, m.chat, m, `${characterName} sedang berpikir...`);
   progress.onMessageKeyChange = key => rememberCharacterMessage({ key }, character, m.chat);
   responseProgressMessages.set(character, progress);
   rememberCharacterMessage({ key: progress.messageKey }, character, m.chat);
}

for (let index = 0; index < requestedCharacters.length; index++) {
const character = requestedCharacters[index];
const dialogueInstruction = isCharacterConversation
   ? index === 0
      ? "Kamu sedang ngobrol santai dengan Qila dan Atri. Tanggapi topik Qila secara natural, lalu boleh mengajak Atri ikut berpendapat. Jangan memaksakan perdebatan atau konflik; kalau cocok, boleh setuju atau bercanda. Jawab singkat seperti chat WhatsApp."
      : "Kamu sedang ngobrol santai dengan Qila dan Trina. Tanggapi ucapan Trina yang paling baru secara langsung, bukan sekadar mengulang jawaban untuk Qila. Boleh setuju, berbeda pendapat, bercanda, atau mengembangkan topik sesuai kepribadianmu; jangan memaksakan perdebatan. Jawab singkat dan natural seperti chat WhatsApp, tanpa menyebut giliran atau instruksi ini."
   : "";
const response = await requestCharacter(
   character,
   formatConversationHistory(m.chat),
   dialogueInstruction
);
responses.push({ character, response });
const generatedReply = response.data?.result?.reply;
if (isApiFallbackReply(generatedReply)) {
   const error = {
      message: `${character === "atri" ? "Atri" : "Trina"} API mengembalikan pesan fallback.`,
      response: {
         status: response.status,
         data: response.data
      }
   };
   console.error("[TRIGGERTRINA API FALLBACK]", {
      character,
      status: response.status,
      data: maskSensitiveText(JSON.stringify(response.data))
   });
} else if (generatedReply) {
addConversationTurn(
   m.chat,
   character === "atri" ? "Atri" : "Trina",
   generatedReply
);
}
}

if (responses.some(({ response }) => response.data?.result)) {
for (const { character, response } of responses) {
   const progress = responseProgressMessages.get(character);
   if (!progress) continue;

   const reply = response.data?.result?.reply;
   const characterName = character === "atri" ? "Atri" : "Trina";
   const apiUnavailable = isApiFallbackReply(reply);
   const offerMusic = isBoredomMusicOffer && Boolean(reply) && !apiUnavailable;
   const offerQuestion = "Mau aku putarin satu lagu favoritku?";
   const replyAlreadyOffersMusic = /(?:mau|ingin|pengen|pengin|boleh).{0,60}(?:putar|setel|mainkan).{0,60}(?:lagu|musik)/i.test(String(reply || ""));
   const finalReply = offerMusic && !replyAlreadyOffersMusic
      ? `${String(reply).trim()}\n\n${offerQuestion}`
      : reply;
   const text = apiUnavailable
      ? `${characterName} lagi tidak bisa tersambung ke layanan AI. Coba lagi sebentar ya.`
      : finalReply
      ? `${finalReply}${CHARACTER_FOOTERS[character]}`
      : `${characterName} tidak mendapatkan jawaban dari API.`;

   await updatePlainProgress(progress, text);
   if (offerMusic) {
      const offerMessageId = progress.messageKey?.id;
      if (!offerMessageId) {
         console.warn("[TRIGGERTRINA MUSIC] Pesan tawaran tidak memiliki ID; konfirmasi tetap aktif sampai kedaluwarsa.");
      }
      const now = Date.now();
      for (const [key, offer] of pendingMusicOffers) {
         if (offer.expiresAt <= now) pendingMusicOffers.delete(key);
      }
      pendingMusicOffers.set(musicOfferKey, {
         character,
         messageId: offerMessageId || null,
         expiresAt: now + MUSIC_OFFER_TTL
      });
      console.info("[TRIGGERTRINA MUSIC] Tawaran musik disimpan", {
         character,
         hasMessageId: Boolean(offerMessageId)
      });
      while (pendingMusicOffers.size > 200) {
         pendingMusicOffers.delete(pendingMusicOffers.keys().next().value);
      }
   }
}
} else {
   for (const [character, progress] of responseProgressMessages) {
      const characterName = character === "atri" ? "Atri" : "Trina";
      await updatePlainProgress(progress, `${characterName} tidak mendapatkan jawaban dari API.`);
   }
}

await sock.sendMessage(m.chat, { react: { text: "✅", key: m.key } });
return true;

   } catch (err) {
      console.error("Error TriggerTrina API:", err.response?.data || err.message);
      for (const [character, progress] of responseProgressMessages) {
         const characterName = character === "atri" ? "Atri" : "Trina";
         try {
            await updatePlainProgress(
               progress,
               `${characterName} gagal memproses permintaan. Coba lagi sebentar ya.`
            );
         } catch (updateError) {
            console.error("[TRIGGERTRINA] Gagal memperbarui pesan progress:", updateError);
         }
      }
      await sock.sendMessage(m.chat, { react: { text: "❌", key: m.key } });
      return false;
   }
}
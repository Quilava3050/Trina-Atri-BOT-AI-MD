import fetch from 'node-fetch';
import uploadPutIcu from '../../control/uploadPutIcu.js';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const MAX_PROCESSED_AUDIO_BYTES = 64 * 1024 * 1024;

const normalizeAudioForWhatsApp = async buffer => {
   const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'trina-audioeffect-'));
   const inputPath = path.join(tempDir, `${randomUUID()}.input`);
   const outputPath = path.join(tempDir, `${randomUUID()}.mp3`);

   try {
      await fs.writeFile(inputPath, buffer);
      await execFileAsync(ffmpegInstaller.path, [
         '-hide_banner',
         '-loglevel', 'error',
         '-y',
         '-i', inputPath,
         '-vn',
         '-map', '0:a:0',
         '-codec:a', 'libmp3lame',
         '-b:a', '192k',
         '-ar', '44100',
         '-ac', '2',
         '-f', 'mp3',
         outputPath
      ], {
         timeout: 90_000,
         maxBuffer: 10 * 1024 * 1024
      });

      const mp3Buffer = await fs.readFile(outputPath);
      if (!mp3Buffer.length) throw new Error('Konversi menghasilkan file audio kosong.');
      if (mp3Buffer.length > MAX_PROCESSED_AUDIO_BYTES) {
         throw new Error('Audio hasil proses melebihi batas ukuran 64 MiB.');
      }
      return mp3Buffer;
   } catch (error) {
      const details = error.stderr?.trim();
      throw new Error(`Gagal menyiapkan audio agar bisa diputar: ${details || error.message}`);
   } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
   }
};

let handler = async (m, { sock, conn, text, usedPrefix, command }) => {
   const client = sock || conn;
   const apiKey = global.zansxart;

   if (!apiKey) {
      return m.reply('API Key belum dikonfigurasi di global.zansxart.');
   }

   const listEffect = ['slowed', 'slowed-reverb', 'nightcore', 'bassboost', 'chipmunk', 'robot', '8d', 'reverse'];

   const q = m.quoted ? m.quoted : m;
   const mime = (q.msg || q).mimetype || '';

   if (!/audio/.test(mime)) {
      return m.reply(
         `Balas (reply) audio atau vn yang ingin diubah dengan menyebutkan nama efek!\n\n` +
         `*Pilihan Efek:*\n${listEffect.map(v => `• ${v}`).join('\n')}\n\n` +
         `*Contoh Penggunaan:*\n` +
         `• Reply audio lalu ketik: *${usedPrefix + command} slowed-reverb*`
      );
   }

   const effect = (text || '').trim().toLowerCase();
   if (!effect || !listEffect.includes(effect)) {
      return m.reply(
         `Pilihan efek tidak valid!\n\n` +
         `Silakan pilih salah satu efek berikut:\n` +
         `${listEffect.map(v => `• *${usedPrefix + command} ${v}*`).join('\n')}`
      );
   }

   await m.reply(`Mengunduh media dan memproses efek *${effect}*...`);

   try {
      const audioBuffer = await q.download();
      if (!audioBuffer) {
         return m.reply('Gagal mengunduh audio dari WhatsApp.');
      }

      const audioUrl = await uploadPutIcu(audioBuffer);

      // Panggil API Audio Effect Zansxart
      const endpoint = `https://api.zansxart.me/api/tools/audioeffect?url=${encodeURIComponent(audioUrl)}&effect=${encodeURIComponent(effect)}`;
      
      const res = await fetch(endpoint, {
         method: 'GET',
         headers: {
            'X-API-Key': apiKey,
         },
      });

      if (!res.ok) {
         const errText = await res.text().catch(() => '');
         console.error('[audioeffect API Error]', res.status, errText);
         return m.reply(`Gagal memproses efek audio (HTTP Status: ${res.status}). Coba lagi beberapa saat.`);
      }

      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('application/json') || contentType.startsWith('text/')) {
         const responseText = await res.text();
         throw new Error(`API mengembalikan ${contentType}: ${responseText.slice(0, 300)}`);
      }

      const resultBuffer = await res.buffer();
      if (!resultBuffer.length) {
         throw new Error('API mengembalikan audio kosong.');
      }
      const playableBuffer = await normalizeAudioForWhatsApp(resultBuffer);

      await client.sendMessage(
         m.chat,
         {
            audio: playableBuffer,
            mimetype: 'audio/mpeg',
            fileName: `audio-${effect}.mp3`,
            ptt: false,
         },
         { quoted: m }
      );
   } catch (e) {
      console.error('[audioeffect error]', e);
      await m.reply('Terjadi kesalahan saat memproses audio: ' + (e?.message || e));
   }
};

handler.help = ['audioeffect <efek>', 'efekaudio <efek>'];
handler.tags = ['tools', 'audio'];
handler.command = ['soundeffect','efekaudio','audioeffect','sofect']

export default handler;
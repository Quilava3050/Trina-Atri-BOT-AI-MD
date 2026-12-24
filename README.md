<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:0ea5e9,50:38bdf8,100:a5f3fc&height=180&section=header&text=Atri%20x%20Trina&fontSize=52&fontColor=ffffff&animation=fadeIn&fontAlignY=38&desc=Bot%20WhatsApp%20dan%20Discord%2C%20teman%20ngobrol%20untuk%20anda&descAlignY=58&descSize=16" width="100%" alt="Atri dan Trina"/>

<img src="media/vid2gif.gif" width="720" alt="Atri di tepi laut"/>

<br/>

<a href="https://github.com/Quilava3050/Trina-Atri-BOT-AI-MD">
  <img src="https://readme-typing-svg.demolab.com?font=Fira+Code&weight=600&size=20&duration=2600&pause=900&color=0284C7&center=true&vCenter=true&width=560&lines=234+fitur+siap+dipakai;Download+YouTube%2C+TikTok%2C+Instagram;Chat+AI+bareng+Atri+%26+Trina;Game%2C+stiker%2C+tools%2C+islami;Plugin+auto-reload%2C+tanpa+restart" alt="Fitur Atri dan Trina"/>
</a>

<br/>

<img src="https://img.shields.io/badge/fitur-234-0ea5e9?style=for-the-badge" alt="234 fitur"/>
<img src="https://img.shields.io/badge/kategori-15-38bdf8?style=for-the-badge" alt="15 kategori"/>
<img src="https://img.shields.io/badge/platform-WhatsApp%20%2B%20Discord-0284c7?style=for-the-badge" alt="WhatsApp dan Discord"/>
<img src="https://img.shields.io/badge/node-%3E%3D18-0369a1?style=for-the-badge" alt="Node 18 ke atas"/>

</div>

## Tentang

**Atri x Trina** adalah bot WhatsApp dan Discord multi-fungsi berbasis plugin dengan 234 fitur dalam 15 kategori. Bot ini menghadirkan dua personality AI, Atri yang ceria dan ekspresif serta Trina yang kalem dan elegan, dilengkapi chat AI, downloader berbagai platform, maker stiker, tools, game, fitur islami, dan manajemen grup.

Sistem plugin mendukung format **ES Module (ESM)** dan **CommonJS (CJS)**, dan setiap plugin dapat diperbarui tanpa me-restart bot berkat auto-reload.

<div align="center">
  <img src="media/vid2gif-1.gif" width="640" alt="Atri"/>
</div>

## Fitur unggulan

- **Chat AI** — ngobrol dengan personality Atri dan Trina, termasuk analisis gambar dan pencarian.
- **Downloader** — YouTube, TikTok, Instagram, Facebook, Threads, Spotify, dan stiker Telegram (`.stele`).
- **Maker** — stiker, stiker teks, meme, quote, dan edit gambar.
- **Tools** — tourl, OCR, skiplink, translate, text-to-speech, dan utilitas lain. Tombol salin otomatis memakai AI Rich di chat pribadi dan tombol interaktif normal di grup.
- **Game dan fun** — kuis, tebak-tebakan, dan permainan grup.
- **Islami** — jadwal salat, Al-Qur'an, doa, dan pengingat.
- **Grup dan owner** — welcome, anti-link, broadcast, backup dan update langsung dari GitHub.
- **Plugin ESM dan CJS** — plugin dapat ditulis dalam format ES Module maupun CommonJS.
- **Plugin auto-reload** — file plugin yang berubah langsung aktif tanpa restart bot.

## Kategori fitur

| Kategori | Jumlah | Isi |
| --- | ---: | --- |
| owner | 51 | kontrol bot, backup, update, broadcast |
| groups | 34 | manajemen dan keamanan grup |
| fun | 27 | game dan hiburan |
| tools | 28 | tourl, OCR, translate, TTS |
| maker | 22 | stiker dan edit gambar |
| downloader | 16 | unduh media berbagai platform |
| asupan | 10 | konten hiburan |
| setbot | 8 | pengaturan bot |
| stalker | 8 | cek akun dan profil |
| aimenu | 7 | chat dan analisis AI |
| random | 7 | konten acak |
| Islamic | 6 | jadwal salat, Qur'an, doa |
| info | 5 | info bot dan pengguna |
| search | 4 | pencarian |
| command | 1 | perintah dasar |
| **Total** | **234** | |

## Menjalankan

Butuh Node.js 18 ke atas.

```bash
git clone https://github.com/Quilava3050/Trina-Atri-BOT-AI-MD.git
cd Trina-Atri-BOT-AI-MD
npm install
npm start
```

Saat pertama jalan, bot meminta pairing WhatsApp. Ikuti kode pairing yang muncul di terminal, lalu bot siap menerima perintah.

Fitur tertentu memakai API key lewat file `.env` di root proyek, misalnya:

```env
DISCORD_TOKEN=
GITHUB_TOKEN=
GROQ_MODEL=
PERPLEXITY_API_KEY=
```

Isi hanya yang dipakai. Jangan pernah commit `.env`, folder sesi/auth WhatsApp, atau token apa pun ke GitHub.

## Struktur proyek

```text
control/    otak bot: handler, plugin loader, personality, github sync
plugins/    234 fitur dalam 15 kategori, auto-reload saat berubah
data/       data runtime dan daftar lagu
media/      aset gambar dan animasi
event/      event handler
fitur/      fitur tambahan
debug/      skrip uji coba
index.js    titik masuk bot
handler.js  penangan pesan
```

## Backup dan update

Owner bisa menjalankan dua perintah langsung dari WhatsApp:

- `.ghbackup` — mencadangkan file server ke GitHub, lengkap dengan daftar file berubah dan statistik baris `[+]` ditambah, `[~]` diubah, `[-]` dihapus.
- `.ghupdate` — menarik versi terbaru dari GitHub ke server. Update plugin saja tidak me-restart bot karena auto-reload; perubahan di luar `plugins/` atau dependensi baru akan me-restart otomatis setelah selesai.

Folder sesi, `.env`, `settings.js`, dan file kredensial tidak ikut dicadangkan.

<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:a5f3fc,50:38bdf8,100:0ea5e9&height=120&section=footer" width="100%" alt="gelombang"/>

Atri x Trina — bot WhatsApp dan Discord berbasis plugin.

</div>

const fs = require("fs");
const crypto = require("crypto");
const { join } = require("path");
const { tmpdir } = require("os");
const { execFileSync } = require("child_process");
const { generateWAMessage } = await import("baileys");
 
const sleep = ms => new Promise(r => setTimeout(r, ms));
 
const findTag = (node, tag) => {
	if (!node || typeof node !== "object") return null;
	if (Array.isArray(node)) {
		for (const child of node) {
			const hit = findTag(child, tag);
			if (hit) return hit;
		}
		return null;
	}
	if (node.tag === tag) return node;
	return findTag(node.content, tag);
};
 
const SONG_ID = "712910459726731";
const TITLE = "Date a Live";
const ARTIST = "sweet ARMS";
const AUDIO_URL = "https://video.xx.fbcdn.net/o1/v/t2/f2/m69/AQOKY_XyUcoGk3a32ciK6pZJQw-3FZ877gvmr6qd6xdFeQQCoVQGIoFdWxgavMs97EhGmzw4c48sEb_3crzA2OGu.mp4?strext=1&_nc_cat=111&_nc_sid=ef5aa3&_nc_ht=video.xx.fbcdn.net&_nc_ohc=u9YaNcPYR1cQ7kNvwG9BLwl&efg=eyJ2ZW5jb2RlX3RhZyI6Inhwdl9wcm9ncmVzc2l2ZS5WSV9VU0VDQVNFX1BST0RVQ1RfVFlQRS4uQzMuMC5wcm9ncmVzc2l2ZV9hdWRpb19hYWNwXzQ4X2ZyYWdfMl9hdWRpbyIsInhwdl9hc3NldF9pZCI6MTEwODk4MTE0MDQxMTEyNCwiYXNzZXRfYWdlX2RheXMiOjE2MjAsInZpX3VzZWNhc2VfaWQiOjEwNTY4LCJkdXJhdGlvbl9zIjoyNzcsInVybGdlbl9zb3VyY2UiOiJ3d3cifQ%3D%3D&ccb=17-1&_nc_ss=7d289&_nc_zt=28&oh=00_AQQYmfI3rQwQdPUoGYWnxntwFXGQ-KL8NzkqT6OVOHi5xQ&oe=6B04985B";
const TARGET = "status@broadcast";
const AUDIENCE = ["isisendiri@s.whatsapp.net"];
 
const cover = fs.readFileSync("/home/container/media/menu.jpg");
 
const res = await fetch(AUDIO_URL, { headers: { "User-Agent": "Mozilla/5.0" } });
const audio = Buffer.from(await res.arrayBuffer());
 
const cdir = fs.mkdtempSync(join(tmpdir(), "raw-c-"));
const csrc = join(cdir, "in.img");
const cout = join(cdir, "art.jpg");
fs.writeFileSync(csrc, cover);
execFileSync("ffmpeg", ["-y", "-i", csrc, "-vf", "scale=480:480:force_original_aspect_ratio=increase,crop=480:480", "-frames:v", "1", "-q:v", "3", cout], { stdio: "ignore" });
const plain = fs.readFileSync(cout);
fs.rmSync(cdir, { recursive: true, force: true });
 
const mediaKey = crypto.randomBytes(32);
const expanded = Buffer.from(crypto.hkdfSync("sha256", mediaKey, Buffer.alloc(32), Buffer.from("WhatsApp Music Artwork Keys"), 112));
const iv = expanded.subarray(0, 16);
const cipherKey = expanded.subarray(16, 48);
const macKey = expanded.subarray(48, 80);
const cipher = crypto.createCipheriv("aes-256-cbc", cipherKey, iv);
const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
const mac = crypto.createHmac("sha256", macKey).update(iv).update(enc).digest().subarray(0, 10);
const ciphertext = Buffer.concat([enc, mac]);
const artToken = crypto.createHash("sha256").update(ciphertext).digest().toString("base64");
const shaPlain = crypto.createHash("sha256").update(plain).digest();
const shaEnc = crypto.createHash("sha256").update(ciphertext).digest();
 
const adir = fs.mkdtempSync(join(tmpdir(), "raw-a-"));
const afile = join(adir, "a.bin");
fs.writeFileSync(afile, audio);
const dur = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", afile]).toString().trim();
fs.rmSync(adir, { recursive: true, force: true });
const seconds = Math.min(25, Math.max(1, Math.floor(parseFloat(dur) || 25)));
 
const vdir = fs.mkdtempSync(join(tmpdir(), "raw-v-"));
const vcover = join(vdir, "v.jpg");
const vaudio = join(vdir, "a.bin");
const vout = join(vdir, "clip.mp4");
fs.writeFileSync(vcover, cover);
fs.writeFileSync(vaudio, audio);
execFileSync("ffmpeg", ["-y", "-loop", "1", "-i", vcover, "-i", vaudio, "-filter_complex", "[0:v]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,fps=25,format=yuv420p[v]", "-map", "[v]", "-map", "1:a", "-t", String(seconds), "-c:v", "libx264", "-preset", "veryfast", "-crf", "27", "-c:a", "aac", "-b:a", "96k", "-ar", "44100", "-movflags", "+faststart", vout], { stdio: "ignore" });
const video = fs.readFileSync(vout);
fs.rmSync(vdir, { recursive: true, force: true });
 
let art = null;
let lastStatus = 0;
for (let i = 0; i < 8 && !art; i++) {
	const mcRes = await global.conn.query({ tag: "iq", attrs: { type: "set", xmlns: "w:m", to: "s.whatsapp.net" }, content: [{ tag: "media_conn", attrs: {} }] });
	const mc = findTag(mcRes, "media_conn");
	const hosts = (mc.content || []).filter(n => n?.tag === "host").map(n => n.attrs.hostname);
	const host = hosts[i % hosts.length] || hosts[0];
	const url = "https://" + host + "/newsletter/newsletter-music-artwork/" + artToken + "?auth=" + encodeURIComponent(mc.attrs.auth) + "&token=" + artToken;
	const up = await fetch(url, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: ciphertext });
	const text = await up.text();
	lastStatus = up.status;
	if (up.status === 200) {
		let d = null;
		try { d = JSON.parse(text); } catch {}
		if (d?.direct_path) { art = d; break; }
	}
	await sleep(1500);
}
if (!art) return JSON.stringify({ ok: false, step: "artwork", lastStatus });
 
const messageId = "3EB0" + crypto.randomBytes(9).toString("hex").toUpperCase();
const msg = await generateWAMessage(TARGET, { video, caption: "" }, { upload: global.conn.waUploadToServer, userJid: global.conn.user?.id, messageId });
const node = msg.message.videoMessage;
 
node.contextInfo = {
	statusSourceType: 1,
	statusAttributions: [{
		type: 3,
		music: { authorName: ARTIST, songId: SONG_ID, title: TITLE, author: ARTIST, artistAttribution: "", isExplicit: false }
	}]
};
node.annotations = [{
	embeddedContent: {
		embeddedMusic: {
			songId: SONG_ID,
			author: ARTIST,
			title: TITLE,
			artistAttribution: "",
			isExplicit: false,
			musicSongStartTimeInMs: 0,
			derivedContentStartTimeInMs: 0,
			overlapDurationInMs: seconds * 1000,
			artworkDirectPath: art.direct_path,
			artworkUrl: art.url,
			artworkSha256: shaPlain,
			artworkEncSha256: shaEnc,
			artworkMediaKey: mediaKey
		}
	},
	embeddedAction: true
}];
 
await global.conn.relayMessage(TARGET, msg.message, { messageId, statusJidList: AUDIENCE });
return JSON.stringify({ ok: true, messageId, videoBytes: video.length, audioBytes: audio.length, seconds, artworkDirectPath: art.direct_path });
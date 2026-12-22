/**
 * Plugin: crm.js
 * Command: .crm (reply pesan)
 *          .crm -snipp (reply pesan)  -> kirim kode sebagai snippet rich message
 *
 * Fungsi:
 *  - .crm        : kirim kode pesan yang di-reply sebagai file .js
 *  - .crm -snipp : kirim kode sebagai rich response snippet
 *  - .cat        : tampilkan isi file .js atau .json dalam Rich viewer berpaginasi
 */

import { randomInt, randomUUID } from 'crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync, renameSync } from 'fs';
import path from 'path';
import { proto, generateForwardMessageContent, generateWAMessageFromContent } from '@whiskeysockets/baileys';
import { AIRich } from '../../control/MessageBuilderV4.7.js';

const CRM_DB_PATH = path.join(process.cwd(), 'data', 'crm.json');
const MAX_TEXT_OUTPUT = 50000;
const MAX_CAT_FILE_BYTES = 25 * 1024 * 1024;

function unwrap(content) {
	if (!content || typeof content !== 'object') return content;

	if (content.ephemeralMessage?.message) return unwrap(content.ephemeralMessage.message);
	if (content.viewOnceMessage?.message) return unwrap(content.viewOnceMessage.message);
	if (content.viewOnceMessageV2?.message) return unwrap(content.viewOnceMessageV2.message);
	if (content.viewOnceMessageV2Extension?.message) return unwrap(content.viewOnceMessageV2Extension.message);
	if (content.documentWithCaptionMessage?.message) return unwrap(content.documentWithCaptionMessage.message);

	return content;
}

function getQuotedPayload(m) {
	const payload = m.quoted?.fakeObj?.message ||
		m.quoted?.message ||
		m.msg?.contextInfo?.quotedMessage;
	return unwrap(payload);
}

function safeJson(value) {
	return JSON.stringify(value, (key, entry) => {
		if (Buffer.isBuffer(entry) || entry instanceof Uint8Array) {
			return { type: 'Buffer', base64: Buffer.from(entry).toString('base64') };
		}
		if (entry?.type === 'Buffer' && Array.isArray(entry.data)) {
			return { type: 'Buffer', base64: Buffer.from(entry.data).toString('base64') };
		}
		if (typeof entry === 'bigint') return entry.toString();
		return entry;
	}, 2);
}

function walkObject(value, callback, currentPath = '', depth = 0) {
	if (!value || typeof value !== 'object' || depth > 30) return;
	for (const [key, child] of Object.entries(value)) {
		const childPath = currentPath ? `${currentPath}.${key}` : key;
		callback(key, child, childPath);
		if (child && typeof child === 'object') {
			walkObject(child, callback, childPath, depth + 1);
		}
	}
}

function extractText(payload) {
	const parts = [];
	walkObject(payload, (key, value, keyPath) => {
		if (['conversation', 'text', 'caption', 'contentText', 'selectedDisplayText'].includes(key) &&
			typeof value === 'string' && value.trim()) {
			parts.push(`${keyPath}: ${value}`);
		}
	});
	return [...new Set(parts)].join('\n\n') || 'Pesan ini tidak memiliki teks yang dapat dibaca.';
}

function removeForwardMetadata(value, depth = 0) {
	if (!value || typeof value !== 'object' || depth > 30) return;
	if (value.contextInfo && typeof value.contextInfo === 'object') {
		delete value.contextInfo.isForwarded;
		delete value.contextInfo.forwardingScore;
		delete value.contextInfo.forwardedAiBotMessageInfo;
	}
	for (const child of Object.values(value)) {
		if (child && typeof child === 'object') removeForwardMetadata(child, depth + 1);
	}
}

function removeAllMessageMetadata(value, depth = 0) {
	if (!value || typeof value !== 'object' || depth > 30) return;
	delete value.contextInfo;
	delete value.messageContextInfo;
	delete value.deviceListMetadata;
	delete value.deviceListMetadataVersion;
	for (const child of Object.values(value)) {
		if (child && typeof child === 'object') removeAllMessageMetadata(child, depth + 1);
	}
}

function renderNodeTree(value, name = 'message', depth = 0) {
	const indent = '  '.repeat(depth);
	const escapeXml = input => String(input)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
	if (depth > 20) return `${indent}<${name}>[MaxDepth]</${name}>`;
	if (value === null || typeof value !== 'object') {
		return `${indent}<${name}>${escapeXml(value)}</${name}>`;
	}
	if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
		const bytes = Buffer.from(value);
		return `${indent}<${name} type="bytes" length="${bytes.length}">${bytes.toString('base64').slice(0, 96)}</${name}>`;
	}
	const entries = Array.isArray(value)
		? value.map((child, index) => [String(index), child])
		: Object.entries(value);
	if (!entries.length) return `${indent}<${name}/>`;
	return [
		`${indent}<${name}>`,
		...entries.map(([key, child]) => renderNodeTree(child, key.replace(/[^\w.-]/g, '_'), depth + 1)),
		`${indent}</${name}>`
	].join('\n');
}

function readCrmDatabase() {
	if (!existsSync(CRM_DB_PATH)) return { files: {} };
	let database;
	try {
		database = JSON.parse(readFileSync(CRM_DB_PATH, 'utf8'));
	} catch (error) {
		throw new Error(`Database CRM rusak atau tidak valid: ${error.message}`);
	}
	if (!database || typeof database !== 'object' || Array.isArray(database) ||
		!database.files || typeof database.files !== 'object' || Array.isArray(database.files)) {
		throw new Error('Struktur database CRM tidak valid.');
	}
	return database;
}

function writeCrmDatabase(database) {
	mkdirSync(path.dirname(CRM_DB_PATH), { recursive: true });
	const temporaryPath = `${CRM_DB_PATH}.${process.pid}.tmp`;
	try {
		writeFileSync(temporaryPath, JSON.stringify(database, null, 2), 'utf8');
		renameSync(temporaryPath, CRM_DB_PATH);
	} catch (error) {
		try {
			if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
		} catch (cleanupError) {
			throw new Error(`${error.message}; gagal membersihkan file sementara: ${cleanupError.message}`);
		}
		throw error;
	}
}

function getCommandRemainder(text, subcommand) {
	const input = String(text || '').trim();
	return input.slice(subcommand.length).trim();
}

function resolveCrmFile(name) {
	const normalized = String(name || '').replace(/\\/g, '/').trim();
	if (!normalized || normalized.startsWith('/') || normalized.split('/').some(part =>
		!part || part === '.' || part === '..' || !/^[\w.-]+$/.test(part)
	)) {
		throw new Error('Nama file tidak valid. Gunakan nama sederhana tanpa `..` atau path absolut.');
	}
	const relative = normalized.endsWith('.js') ? normalized : `${normalized}.js`;
	return { key: relative, filename: path.basename(relative), relative };
}

async function sendOutput(sock, m, text) {
	const output = String(text);
	if (output.length > MAX_TEXT_OUTPUT) {
		throw new Error('Output terlalu panjang untuk pesan. Gunakan `.crm json` atau `.crm js` agar dikirim sebagai file.');
	}
	await sock.sendMessage(m.chat, { text: output }, { quoted: m });
}

async function sendJsonFile(sock, m, payload, filename = 'crm-payload.json') {
	await sock.sendMessage(m.chat, {
		document: Buffer.from(safeJson(payload)),
		fileName: filename,
		mimetype: 'application/json'
	}, { quoted: m });
}

async function relayForward(sock, m, payload, forceForward = true) {
	const source = m.quoted?.fakeObj || {
		key: m.quoted?.key,
		message: payload
	};
	const forwardContent = await generateForwardMessageContent(source, forceForward);
	const generated = generateWAMessageFromContent(m.chat, forwardContent, {
		userJid: sock.user?.id
	});
	return sock.relayMessage(m.chat, generated.message, {
		messageId: generated.key.id
	});
}

async function getQuotedScript(m) {
	const quoted = m.quoted;
	if (!quoted) throw new Error('Reply teks atau file JavaScript yang akan disimpan.');
	if (quoted.mtype === 'documentMessage') {
		const filename = quoted.fileName || quoted.filename || '';
		if (!/\.js$/i.test(filename)) throw new Error('File yang di-reply harus berekstensi `.js`.');
		const buffer = await quoted.download();
		if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('File JavaScript kosong atau gagal diunduh.');
		if (buffer.length > 256 * 1024) throw new Error('Ukuran script maksimal 256 KB.');
		return buffer.toString('utf8');
	}
	const source = String(quoted.text || quoted.caption || '').trim();
	if (!source) throw new Error('Pesan yang di-reply tidak berisi kode.');
	if (Buffer.byteLength(source) > 256 * 1024) throw new Error('Ukuran script maksimal 256 KB.');
	return source;
}

function toJsLiteral(value, indent = 2, seen = new WeakSet(), depth = 0) {
	if (value === null) return 'null';
	if (value === undefined) return 'undefined';
	if (typeof value === 'string') return JSON.stringify(value);
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	if (typeof value === 'bigint') return value.toString();
	if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
		return JSON.stringify(Buffer.from(value).toString('base64'));
	}

	if (typeof value !== 'object') return JSON.stringify(value);

	if (depth > 40) return '"[MaxDepth]"';

	if (seen.has(value)) return '"[Circular]"';
	seen.add(value);

	const pad = ' '.repeat(indent);
	const padClose = ' '.repeat(Math.max(indent - 2, 0));

	let result;
	if (Array.isArray(value)) {
		if (!value.length) {
			result = '[]';
		} else {
			const items = value.map((v) => pad + toJsLiteral(v, indent + 2, seen, depth + 1));
			result = `[\n${items.join(',\n')}\n${padClose}]`;
		}
	} else {
		const keys = Object.keys(value).filter((k) => typeof value[k] !== 'function' && value[k] !== undefined);
		if (!keys.length) {
			result = '{}';
		} else {
			const lines = keys.map((k) => {
				const keyStr = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
				return `${pad}${keyStr}: ${toJsLiteral(value[k], indent + 2, seen, depth + 1)}`;
			});
			result = `{\n${lines.join(',\n')}\n${padClose}}`;
		}
	}

	seen.delete(value);
	return result;
}

const FRAMEWORK_DECORATED_KEYS = new Set([
	'mtype', 'id', 'chat', 'isBaileys', 'sender', 'fromMe', 'mentionedJid',
	'fakeObj', 'delete', 'copyNForward', 'download', 'key', 'participant',
	'text', 'body', 'name', 'pushName', 'viewonce', 'download1',
]);

function stripFrameworkProps(content) {
	if (!content || typeof content !== 'object') return content;
	const out = {};
	for (const k of Object.keys(content)) {
		if (FRAMEWORK_DECORATED_KEYS.has(k)) continue;
		if (typeof content[k] === 'function') continue;
		out[k] = content[k];
	}
	return out;
}

function buildReadableSendCode(content) {
	try {
		const clean = stripFrameworkProps(content);
		return `await sock.relayMessage(\n  m.chat,\n  ${toJsLiteral(clean)},\n  {}\n)`;
	} catch (err) {
		return `// Gagal generate relay_code: ${err?.message || err}`;
	}
}

function buildAirichExample(payload) {
	const richMessage = payload?.botForwardedMessage?.message?.richResponseMessage ||
		payload?.botForwardedMessage?.richResponseMessage ||
		payload?.richResponseMessage;
	if (richMessage) {
		return [
			`const rich = new AIRich(sock).loadFrom({ message: ${toJsLiteral(payload)} });`,
			'await rich.send(m.chat, { quoted: m });'
		].join('\n');
	}

	const text = extractText(payload);
	return [
		"const rich = new AIRich(sock)",
		"  .setTitle('CRM preview')",
		`  .addText(${JSON.stringify(text)});`,
		'await rich.send(m.chat, { quoted: m });'
	].join('\n');
}

async function sendAirichCode(sock, m, title, code) {
	if (code.length > 30000) {
		throw new Error('Cuplikan kode terlalu panjang untuk kartu Rich. Gunakan `.crm js` untuk mengirim file kode.');
	}
	const rich = new AIRich(sock)
		.setTitle(title)
		.addCode('javascript', code);
	return rich.send(m.chat, { quoted: m });
}

function typeNameFromContent(content) {
	const clean = stripFrameworkProps(content);
	const key = Object.keys(clean)[0] || 'UnknownMessage';
	return key.charAt(0).toUpperCase() + key.slice(1);
}

function buildRelayCodeFile(rawQuotedContent) {
	const dir = path.join(process.cwd(), 'temp');
	mkdirSync(dir, { recursive: true });

	const typeName = typeNameFromContent(rawQuotedContent);
	const code = buildReadableSendCode(rawQuotedContent);
	let filename;
	let filepath;
	for (let attempt = 0; attempt < 100; attempt++) {
		const suffix = String(randomInt(0, 10_000)).padStart(4, '0');
		filename = `${typeName}#${suffix}.js`;
		filepath = path.join(dir, filename);
		if (!existsSync(filepath)) break;
		filename = undefined;
		filepath = undefined;
	}

	if (!filename || !filepath) {
		throw new Error('Tidak bisa membuat nama file unik setelah beberapa percobaan.');
	}

	writeFileSync(filepath, code, 'utf-8');

	return { filepath, filename };
}


const makeCodeBlocks = (code) => {
	const blocks = [];

	const regex = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\b(?:const|let|var|function|return|class|static|new|async|await|if|else|for|while|do|switch|case|break|continue|try|catch|finally|throw|import|export|from|default|extends|typeof|instanceof|in|of|delete|void|yield)\b|\b(?:true|false|null|undefined)\b|\b\d+(?:\.\d+)?\b)/g;

	let lastIndex = 0;
	let match;

	while ((match = regex.exec(code)) !== null) {
		if (match.index > lastIndex) {
			blocks.push({
				highlightType: 0,
				codeContent: code.slice(lastIndex, match.index),
			});
		}

		const token = match[0];
		let highlightType = 0;

		if (/^(const|let|var|function|return|class|static|new|async|await|if|else|for|while|do|switch|case|break|continue|try|catch|finally|throw|import|export|from|default|extends|typeof|instanceof|in|of|delete|void|yield)$/.test(token)) {
			highlightType = 1;
		} else if (/^(true|false|null|undefined)$/.test(token)) {
			highlightType = 2;
		} else if (/^\d/.test(token)) {
			highlightType = 2;
		} else if (/^['"`]/.test(token)) {
			highlightType = 3;
		} else if (/^\/\//.test(token) || /^\/\*/.test(token)) {
			highlightType = 4;
		}

		blocks.push({
			highlightType,
			codeContent: token,
		});

		lastIndex = regex.lastIndex;
	}

	if (lastIndex < code.length) {
		blocks.push({
			highlightType: 0,
			codeContent: code.slice(lastIndex),
		});
	}

	return blocks;
};

async function sendSnippet(conn, m, rawQuoted) {
	const code = buildReadableSendCode(rawQuoted);

	await conn.relayMessage(
  m.chat,
  {
    messageContextInfo: {
      deviceListMetadata: {},
      deviceListMetadataVersion: 2,
      botMetadata: {
        messageDisclaimerText: "",
        botResponseId: "58fdc76c-f202-47a9-90d2-b089eac0ad2c",
        verificationMetadata: {
          proofs: [
            {
              version: 1,
              useCase: 1,
              signature: "TklYRUwuTWVzc2FnZUJ1aWxkZXJWNC43LVZlcmlmaWNhdGlvblNpZ25hdHVyZS5NZXRhZGF0YVhh6xH/dtA3Ag==",
              certificateChain: [
                "TklYRUwuTWVzc2FnZUJ1aWxkZXJWNC43LUNlcnRpZmljYXRlQ2hhaW4uTWV0YWRhdGH//zGpMImJh+iCc4A8KygG7r/xPdBGhrA6N0AvS8W5lck74PnLbHPY1k0Wc4ftBCswft7oHCfrCRKVgQBravQ2eyGrcksQUcrVwcp1DcsICX38+a323RnkJkl2J4qG1C2rGc+jg939PmKLhOOJG8cTh+0z1MpDXRiYj//NgkU0GBo3kv5hXXOZX33g1eQUZ9hTxlzWOOh7BRAIBHFHZIr0hohDvnpfgMADM1li3XIXFYlthNQUavirx/qUKx5iuJChV6LihLTfiVEVu3xABWDnuCGXhNaYBzYJZ1ia8T9ar5BHBT4EFCxuDj+qON7mV7bSJ6weZhmFX8FuKiCjeW4gJds24dPrdFBShOilZrcgJCMFdnctpQ1gSePHzQGIBCCPRzvxFhQksUmoPhg8bo9XU43+s5aCT/y38Swx1WWQjYORVnf8KPaBaohk6AAtoLxclC25nnRrdIdxza1Fi9fNG06OyZKf7F42k0pKH/mU9pzHkBUMIQ43xaFLY634VdJMCPmoTFgwDnuhRgTDS+aI7vtbOsPtCIkhR6R9E4u2wI9gd0bM4krsRKqEU8Jc/KD/4pfCEzuzTXOgJYWO+4hUebAg7XWr2F+LQYkOLG+OEhrEgq1GCsXcp9jH4V7NDoPMuBUH9MVk5CCvWnPtdw9rQKg8eRqeTNQtZIGYCKUzrehLEfE9Zz4UwVspnlnct4shtbHowNDMlBK4hq+/4Vt8GofGmkNFkOnZMD++1O4Ay1AmTlIZZPCSJxT4OLfTBhxPfREyFf7oRcChQo9aXiBKSUjo5UkD9lUojFxfpVZ+bl2CH8RV9b483Byk25vTqG1kg9GETqX/V5K1",
                "TklYRUwuTWVzc2FnZUJ1aWxkZXJWNC43LUNlcnRpZmljYXRlQ2hhaW4uTWV0YWRhdGFB+1trZnswR8m/c3Wcd0nxfYuZIyqLuWFIOOSUGu2/C7qVLRzuYaMM83KrQa+QipOAauPXOZr9WpCw6N3mB3FX/C6KcYu7flpq4S116PpzDDN5BNgPhmQVqMJ6skTr/vBknVfuznE2FVc0oJYASwjJEpC3K1UP5GqZbq7xxzmPCuQUlM4kpSpiGKEdG8cZOrDVXDW22ZZ3eZfWzZBxkhW8sZvn7Pv6FVaPwVPPWQfETOKH68iPGgzY21wY7fZ4JNJfBCsXrx8HgBiZ+C4/m0eU7OQoM0TkO3++L4Y5CGj+R8zRHkv1cnU1H2aeGqlglLH6ceAasnPDtc3gvNyVJF+lSh6V7cX2MkhdXakrK7SPigS5HITqDi5W6c9OwVUsJ4eAug8iyOgjD0qmoXZWijBIg7daBdOAew0akxDKm8F6U9N38I8SuvHrre6iiBK7+06ngtWB5d4phwc/xWhpdHsmwUQOakr8XRTocdDL/oQTUoDII5sFD3Wv+yrazeUtyx7Sq+28yKRL+FtjpPFibF8AuDW6HeyjORNdiirnJztVD8fFXs/d96GlMIvgiFYsCxGCUlQv998bYfwZ85s/PE00JwE3j2w7wRN9T+vgnGVfISy6I+0Wf5nw3ey1jkp+90kT26ZtaRRVY73/Q0A7kNebSs1bmRHwdiDHK33Z2ng7o/U7HwKdh1xnjEcYS1QwkWFprdQI0Ic70uRzfungu+KIKB7SGb/VEsESLhaxF0XP0zjn5clvRMxKGPPmuYjj0ojGqx20KJKLer3lW63qVJsNVWCkr9lpxX7vJXIjrDh1crcu1TMNipUCrmjhnm0yuG6TZtvrrCR7n3XQcxSqsQ8ZhiW5yb1SFpcQdanal2Ai0dBdxoJ7mBrPCUyjBG0j2MyfpgWD8GSk/xHVphEJYONnPGcFNIv0KsYWazBSLbgz+UNNcM45m9dofgWhg5YUrOLE/eQ076UsX1L7CH+AzbzKWsk/j4aabS0n9XNQxX3Kq89Gj1WJ8YtV6m48vHsNZZUjG/YkoTN12Gu9RUyhbBpoHM0vTTXjX9/7+uh/mn11wIGXRyTumbO7YVNtQtHgUl4UtuI2Uq1COxzZURvjeukO4a4kIBz9hmzRQ=="
              ]
            }
          ]
        }
      }
    },
    botForwardedMessage: {
      message: {
        richResponseMessage: {
          submessages: [
            {
              messageType: 2,
              messageText: `Halo kak. Berikut kode relay-nya. Klik tombol "Lihat kode", lalu ikon Salin untuk menyalin kodenya.`
            },
            {
              messageType: 5,
              codeMetadata: {
                codeLanguage: "javascript",
                codeBlocks: makeCodeBlocks(code)
              }
            }
          ],
          contextInfo: {
            forwardingScore: 1,
            isForwarded: true,
            forwardedAiBotMessageInfo: {
              botJid: "0@bot"
            },
            forwardOrigin: 4
          }
        }
      }
    }
  },
  {}
)
}

async function sendCat(sock, m) {
	const quoted = m.quoted;
	const filename = quoted?.fileName || quoted?.filename || '';
	const extension = path.extname(filename).toLowerCase();

	if (!quoted || quoted.mtype !== 'documentMessage' || !['.js', '.json'].includes(extension)) {
		await sock.sendMessage(
			m.chat,
			{ text: '❌ Reply file `.js` atau `.json` dengan perintah *.cat*.' },
			{ quoted: m }
		);
		return;
	}

	const buffer = await quoted.download();
	if (!Buffer.isBuffer(buffer) || !buffer.length) {
		throw new Error('File tidak dapat diunduh atau kosong.');
	}
	if (buffer.length > MAX_CAT_FILE_BYTES) {
		throw new Error(`File terlalu besar untuk Rich view ini (maksimal ${MAX_CAT_FILE_BYTES / 1024 / 1024} MB).`);
	}

	const content = buffer.toString('utf8');
	const richMessage = {
		botForwardedMessage: {
			message: {
				richResponseMessage: {
					messageType: 1,
					unifiedResponse: {
						data: Buffer.from(JSON.stringify({
							__typename: 'GenAIUnifiedResponse',
							response_id: randomUUID(),
							sections: [{
								__typename: 'GenAIUnifiedResponseSection',
								view_model: {
									__typename: 'GenAISingleLayoutViewModel',
									primitive: {
										__typename: 'GenAIMetadataTextPrimitive',
										text: 'Full source'
									},
								}
							}],
							embedded_screens: [{
								__typename: 'FOAUnifiedResponseEmbeddedScreen',
								title: 'Source code',
								content: [{
									__typename: 'FOAEmbeddedScreenContentTabbed',
									tabs: [{
										__typename: 'FOAUnifiedResponseTab',
										id: 'tab_0',
										tab_header: 'Steps',
										sections: [],
										step_entries: [{
											__typename: 'GenAIStepThoughtEntry',
											header: filename,
											body: content
										}]
									}]
								}]
							}]
						})).toString('base64')
					},
					contextInfo: {
						forwardingScore: 3,
						isForwarded: true,
						forwardOrigin: 4
					}
				}
			}
		}
	};
	await sock.relayMessage(m.chat, richMessage, {});
}

let handler = async (m, { sock, args, usedPrefix, command, text, reply }) => {
	if (command === 'cat') {
		try {
			await sendCat(sock, m);
		} catch (err) {
			console.error('[CAT] Gagal membaca file reply:', err);
			await sock.sendMessage(
				m.chat,
				{ text: `❌ Gagal membaca file: ${err?.message || err}` },
				{ quoted: m }
			);
		}
		return;
	}

	try {
		const input = String(text || '').trim();
		if (!input && command === 'crm') {
			return sendOutput(sock, m, [
				'*CRM — pilih mode (reply pesan target bila diperlukan)*',
				'',
				'• `.crm` — tampilkan menu ini',
				'• `.crm forward` — teruskan pesan target',
				'• `.crm clean` — kirim ulang tanpa metadata konteks',
				'• `.crm clone` / `.crm wrap` — salin tanpa penanda forward / bungkus view-once',
				'• `.crm genai` / `.crm snip` — kartu kode / kartu kode lalu teruskan pesan',
				'• `.crm show` / `.crm code` / `.crm rich` — lihat kode relay, kartu Baileys, atau contoh AIRich',
				'• `.crm js` / `.crm json` — ekspor payload sebagai file',
				'• `.crm header` / `.crm proto` / `.crm payload` / `.crm info` / `.crm keys` / `.crm text` / `.crm nodes` — inspeksi pesan',
				'• `.crm eval <kode>` — jalankan kode untuk pesan yang di-reply (owner saja)',
				'• `.crm addfile <nama>` — simpan kode dari pesan/file `.js` yang di-reply',
				'• `.crm listfile` / `.crm delfile <nama>` — kelola kode di database CRM',
				'• `.crm raw <json>` — relay payload JSON mentah ke chat ini; reply pesan tidak wajib',
				'',
				'*Contoh raw teks:*',
				'`.crm raw {"conversation":"Halo dari CRM raw"}`',
				'Payload harus berupa object JSON format pesan WhatsApp (`IMessage`), bukan object lengkap yang berisi `key` dan `message`.',
				'',
				'*Cara pakai proto:* reply pesan target, lalu kirim `.crm proto`. CRM akan menampilkan tipe pesan, hasil validasi protobuf, ukuran encoding, dan struktur hasil decode.',
				'',
				'`.crm nodes` menampilkan tree hasil decode Baileys; raw XML jaringan tidak tersedia setelah pesan didekode.'
			].join('\n'));
		}
		const mode = command === 'crmsnipp'
			? 'genai'
			: input.split(/\s+/, 1)[0]?.toLowerCase() === '-snipp'
				? 'genai'
				: input.split(/\s+/, 1)[0]?.toLowerCase() || 'forward';
		const remainder = mode === 'genai' && input.startsWith('-snipp')
			? input.slice('-snipp'.length).trim()
			: getCommandRemainder(input, mode);
		const payload = getQuotedPayload(m);

		if (mode === 'listfile') {
			const database = readCrmDatabase();
			const files = Object.keys(database.files).sort((a, b) => a.localeCompare(b));
			return sendOutput(sock, m, files.length
				? `File tersimpan di database CRM:\n${files.map(file => `• ${file}`).join('\n')}`
				: 'Belum ada file di database CRM.');
		}

		if (mode === 'addfile') {
			if (!remainder) throw new Error('Gunakan `.crm addfile <nama>` sambil reply kode atau file `.js`.');
			const { key, relative } = resolveCrmFile(remainder);
			const source = await getQuotedScript(m);
			const database = readCrmDatabase();
			if (Object.hasOwn(database.files, key)) {
				throw new Error(`File \`${relative}\` sudah ada. Hapus dulu dengan \`.crm delfile ${relative}\`.`);
			}
			database.files[key] = source;
			writeCrmDatabase(database);
			return reply(`✅ Script tersimpan di database CRM sebagai \`${relative}\`.`);
		}

		if (mode === 'delfile') {
			if (!remainder) throw new Error('Gunakan `.crm delfile <nama>`.');
			const { key, relative } = resolveCrmFile(remainder);
			const database = readCrmDatabase();
			if (!Object.hasOwn(database.files, key)) {
				throw new Error(`File \`${relative}\` tidak ditemukan di database CRM.`);
			}
			delete database.files[key];
			writeCrmDatabase(database);
			return reply(`✅ File \`${relative}\` dihapus dari database CRM.`);
		}

		if (mode === 'plugin') {
			throw new Error('Mode plugin Zapo tidak tersedia; CRM ini hanya memakai Baileys.');
		}

		if (mode === 'raw') {
			if (!remainder) {
				throw new Error('Gunakan `.crm raw {"conversation":"Halo"}`. Payload JSON akan dikirim ke chat ini; tidak perlu reply pesan.');
			}
			let rawPayload;
			try {
				rawPayload = JSON.parse(remainder);
			} catch (error) {
				throw new Error(`JSON tidak valid: ${error.message}`);
			}
			if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
				throw new Error('Payload harus berupa object JSON.');
			}
			if (Buffer.byteLength(remainder) > 256 * 1024) throw new Error('Payload maksimal 256 KB.');
			return sock.relayMessage(m.chat, rawPayload, {});
		}

		if (mode === 'help') {
			return sendOutput(sock, m, [
				'Mode CRM (reply pesan target bila diperlukan):',
				'forward, genai, clean, header, proto, text, nodes, eval, wrap, clone, snip, show, js, json, payload, info, keys, rich, code',
				'addfile <nama>, delfile <nama>, listfile, raw <json>',
				'Contoh raw teks: .crm raw {"conversation":"Halo"} (tidak perlu reply pesan).',
				'Untuk proto: reply pesan target lalu ketik .crm proto.',
				'.cat — tampilkan seluruh isi file .js/.json dalam Rich steps yang bisa di-scroll.'
			].join('\n'));
		}

		if (!payload || typeof payload !== 'object' || !Object.keys(payload).length) {
			throw new Error(`Reply pesan target, lalu gunakan \`${usedPrefix}crm${mode === 'forward' ? '' : ` ${mode}`}\`.`);
		}

		switch (mode) {
			case 'forward':
				return await relayForward(sock, m, payload, true);
			case 'clean': {
				const cleanPayload = structuredClone(payload);
				removeAllMessageMetadata(cleanPayload);
				return await sock.relayMessage(m.chat, cleanPayload, {});
			}
			case 'genai':
				return await sendSnippet(sock, m, payload);
			case 'snip':
				await sendSnippet(sock, m, payload);
				return await relayForward(sock, m, payload, true);
			case 'wrap':
				return await sock.relayMessage(m.chat, {
					viewOnceMessageV2: { message: structuredClone(payload) }
				}, {});
			case 'clone': {
				const clonedPayload = structuredClone(payload);
				removeForwardMetadata(clonedPayload);
				return await sock.relayMessage(m.chat, clonedPayload, {});
			}
			case 'header': {
				const contextInfo = [];
				walkObject(payload, (key, value, keyPath) => {
					if (key === 'contextInfo') contextInfo.push({ path: keyPath, value });
				});
				return sendOutput(sock, m, safeJson({
					key: m.quoted?.key || null,
					messageType: Object.keys(payload)[0],
					contextInfo
				}));
			}
			case 'proto': {
				const messageType = proto.Message;
				if (!messageType) throw new Error('Skema proto.Message tidak tersedia pada versi Baileys ini.');
				const normalized = typeof messageType.fromObject === 'function'
					? messageType.fromObject(payload)
					: payload;
				const validationError = typeof messageType.verify === 'function'
					? messageType.verify(normalized)
					: null;
				const encoded = typeof messageType.encode === 'function'
					? messageType.encode(normalized).finish()
					: null;
				const decoded = typeof messageType.toObject === 'function'
					? messageType.toObject(normalized, {
						bytes: 'base64',
						enums: String,
						longs: String
					})
					: normalized;
				return sendOutput(sock, m, safeJson({
					messageType: Object.keys(payload)[0],
					protobufValidation: typeof messageType.verify !== 'function'
						? 'unavailable: Baileys fork ini tidak menyediakan Message.verify'
						: validationError || 'valid',
					encodedBytes: encoded ? encoded.length : 'unavailable: Message.encode tidak tersedia',
					encodedBase64: encoded ? Buffer.from(encoded).toString('base64') : null,
					decoded
				}));
			}
			case 'text':
				return sendOutput(sock, m, extractText(payload));
			case 'nodes': {
				return sendOutput(sock, m, [
					'Node tree hasil rekonstruksi dari objek protobuf Baileys (bukan raw XML jaringan):',
					renderNodeTree(payload)
				].join('\n\n'));
			}
			case 'eval': {
				if (!remainder) throw new Error('Gunakan `.crm eval <kode>` sambil reply pesan target.');
				const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
				const result = await new AsyncFunction('sock', 'm', 'payload', 'reply', remainder)(
					sock, m, payload, reply
				);
				return sendOutput(sock, m, result === undefined ? 'Script selesai (undefined).' : toJsLiteral(result));
			}
			case 'show':
				return sendOutput(sock, m, buildReadableSendCode(payload));
			case 'code':
				return await sendAirichCode(sock, m, 'Baileys UI code', buildReadableSendCode(payload));
			case 'rich':
				return await sendAirichCode(sock, m, 'AIRich UI code', buildAirichExample(payload));
			case 'js': {
				const { filepath, filename } = buildRelayCodeFile(payload);
				try {
					return await sock.sendMessage(m.chat, {
						document: readFileSync(filepath),
						fileName: filename,
						mimetype: 'text/javascript',
						caption: `📄 ${filename}`
					}, { quoted: m });
				} finally {
					if (existsSync(filepath)) unlinkSync(filepath);
				}
			}
			case 'json':
				return await sendJsonFile(sock, m, payload, 'crm-message.json');
			case 'payload':
				return sendOutput(sock, m, safeJson(payload));
			case 'info': {
				const keys = [];
				walkObject(payload, (key, value, keyPath) => {
					const childKeys = value && typeof value === 'object' ? Object.keys(value) : [];
					if (!childKeys.length) {
						keys.push(`${keyPath}: ${Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value}`);
					}
				});
				return sendOutput(sock, m, keys.join('\n') || 'Tidak ada struktur terdalam.');
			}
			case 'keys': {
				const fields = new Set([
					'url', 'directPath', 'mediaKey', 'fileSha256', 'fileEncSha256',
					'mimetype', 'fileLength', 'mediaType', 'thumbnailDirectPath'
				]);
				const matches = [];
				walkObject(payload, (key, value, keyPath) => {
					if (fields.has(key)) {
						const output = Buffer.isBuffer(value) || value instanceof Uint8Array
							? Buffer.from(value).toString('base64')
							: value;
						matches.push(`${keyPath}: ${typeof output === 'object' ? safeJson(output) : String(output)}`);
					}
				});
				return sendOutput(sock, m, matches.join('\n') || 'Tidak ditemukan key media atau URL.');
			}
			default:
				throw new Error(`Mode \`${mode}\` tidak dikenal. Gunakan \`.crm help\` untuk daftar mode.`);
		}
	} catch (err) {
		console.error('[CRM] Gagal memproses command:', err?.message || err);
		await sock.sendMessage(
			m.chat,
			{ text: `❌ CRM: ${err?.message || err}` },
			{ quoted: m }
		);
	}
};

handler.command = ['crm', 'crmsnipp', 'cat'];
handler.help = [
	'crm (reply pesan)', 'crm genai', 'crm clean', 'crm header', 'crm proto',
	'crm text', 'crm nodes', 'crm eval <kode>', 'crm wrap', 'crm forward',
	'crm clone', 'crm snip', 'crm show', 'crm js', 'crm json', 'crm payload',
	'crm info', 'crm keys', 'crm rich', 'crm code', 'crm addfile <nama>',
	'crm delfile <nama>', 'crm listfile',
	'crm raw <json>', 'cat (reply file .js/.json)'
];
handler.tags = ['tools'];
handler.owner = true;

export default handler;
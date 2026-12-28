import { prepareWAMessageMedia, proto } from "@whiskeysockets/baileys";
import webp from "node-webpmux";
import { randomBytes } from "node:crypto";

const readVarint = (buffer, start) => {
  let value = 0;
  let multiplier = 1;
  let position = start;

  while (position < buffer.length && position - start < 10) {
    const byte = buffer[position++];
    value += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) return [value, position];
    multiplier *= 128;
  }

  throw new Error("Varint protobuf tidak valid.");
};

const findLengthDelimitedField = (buffer, requestedField) => {
  if (!buffer) return null;
  let position = 0;

  try {
    while (position < buffer.length) {
      const [tag, afterTag] = readVarint(buffer, position);
      position = afterTag;
      const field = Math.floor(tag / 8);
      const wireType = tag % 8;

      if (wireType === 0) {
        [, position] = readVarint(buffer, position);
      } else if (wireType === 1) {
        position += 8;
      } else if (wireType === 5) {
        position += 4;
      } else if (wireType === 2) {
        const [length, afterLength] = readVarint(buffer, position);
        const end = afterLength + length;
        if (end > buffer.length) return null;
        if (field === requestedField) return buffer.subarray(afterLength, end);
        position = end;
      } else {
        return null;
      }

      if (position > buffer.length) return null;
    }
  } catch {
    return null;
  }

  return null;
};

const hasFieldTag = (buffer, first, second) => {
  for (let index = 0; index + 1 < buffer.length; index += 1) {
    if (buffer[index] === first && buffer[index + 1] === second) return true;
  }
  return false;
};

const captureEncodedBytes = (input, length) => {
  if (input instanceof Uint8Array) {
    const end = Number.isInteger(length) ? Math.min(length, input.length) : input.length;
    return input.subarray(0, end);
  }

  if (input?.buf instanceof Uint8Array && Number.isInteger(input.pos)) {
    const start = input.pos;
    const readerEnd = Number.isInteger(input.len) ? input.len : input.buf.length;
    const end = Number.isInteger(length) ? start + length : readerEnd;
    if (end > start && end <= readerEnd) return input.buf.subarray(start, end);
  }

  return null;
};

const patchProtoInstance = protobuf => {
  const messageType = protobuf?.Message;
  if (!messageType) return;

  if (
    typeof messageType.encode !== "function" ||
    typeof messageType.FutureProofMessage?.encode !== "function" ||
    typeof messageType.AudioMessage?.encode !== "function" ||
    typeof messageType.StickerMessage?.encode !== "function" ||
    typeof messageType.decode !== "function" ||
    typeof messageType.StickerMessage.decode !== "function"
  ) {
    throw new Error("Struktur proto Baileys tidak mendukung Audio Sticker.");
  }

  if (!messageType.__audioStickerEncoderPatchedV3) {
    const stickerEncode = messageType.StickerMessage.encode;
    messageType.StickerMessage.encode = function (message, writer) {
      const audio = message?.audioMessage;
      if (audio && Object.hasOwn(message, "audioMessage")) {
        delete message.audioMessage;
      }
      const encoded = stickerEncode.call(this, message, writer);
      if (audio) {
        message.audioMessage = audio;
        messageType.AudioMessage.encode(audio, encoded.uint32(210).fork()).ldelim();
      }
      return encoded;
    };

    if (typeof messageType.StickerMessage.fromObject === "function") {
      const stickerFromObject = messageType.StickerMessage.fromObject;
      messageType.StickerMessage.fromObject = function (object) {
        const message = stickerFromObject.call(this, object);
        if (object?.audioMessage) {
          message.audioMessage = messageType.AudioMessage.fromObject
            ? messageType.AudioMessage.fromObject(object.audioMessage)
            : object.audioMessage;
        }
        return message;
      };
    }

    const messageEncode = messageType.encode;
    messageType.encode = function (message, writer) {
      const audioSticker = message?.audioStickerMessage;
      if (audioSticker) {
        if (Object.hasOwn(message, "stickerMessage")) delete message.stickerMessage;
        if (Object.hasOwn(message, "audioStickerMessage")) delete message.audioStickerMessage;
      }
      const encoded = messageEncode.call(this, message, writer);
      if (audioSticker) {
        message.audioStickerMessage = audioSticker;
        messageType.FutureProofMessage
          .encode(audioSticker, encoded.uint32(1074).fork())
          .ldelim();
      }
      return encoded;
    };

    if (typeof messageType.fromObject === "function") {
      const messageFromObject = messageType.fromObject;
      messageType.fromObject = function (object) {
        const message = messageFromObject.call(this, object);
        if (object?.audioStickerMessage) {
          const inner = object.audioStickerMessage.message || object.audioStickerMessage;
          message.audioStickerMessage = { message: inner };
          delete message.stickerMessage;
          if (inner) Object.setPrototypeOf(message, inner);
        }
        return message;
      };
    }

    messageType.__audioStickerEncoderPatchedV3 = true;
  }

  if (!messageType.StickerMessage.__audioStickerDecoderPatched) {
    const stickerDecode = messageType.StickerMessage.decode;
    messageType.StickerMessage.decode = function (...args) {
      const raw = captureEncodedBytes(args[0], args[1]);
      const message = stickerDecode.apply(this, args);
      if (message && !message.audioMessage && raw && hasFieldTag(raw, 0xd2, 0x01)) {
        const audio = findLengthDelimitedField(raw, 26);
        if (audio) message.audioMessage = messageType.AudioMessage.decode(audio);
      }
      return message;
    };
    messageType.StickerMessage.__audioStickerDecoderPatched = true;
  }

  if (!messageType.__audioStickerDecoderPatched) {
    const messageDecode = messageType.decode;
    messageType.decode = function (...args) {
      const raw = captureEncodedBytes(args[0], args[1]);
      const message = messageDecode.apply(this, args);
      if (message && !message.audioStickerMessage && raw && hasFieldTag(raw, 0xb2, 0x08)) {
        const wrapper = findLengthDelimitedField(raw, 134);
        const futureProof = findLengthDelimitedField(wrapper, 1);
        const innerMessage = findLengthDelimitedField(futureProof, 26);
        if (innerMessage) {
          message.audioStickerMessage = {
            message: {
              stickerMessage: messageType.StickerMessage.decode(innerMessage)
            }
          };
        }
      }
      return message;
    };
    messageType.__audioStickerDecoderPatched = true;
  }
};

export const ensureAudioStickerProtoPatched = () => patchProtoInstance(proto);

export const sendAudioSticker = async (client, chat, stickerBuffer, isAnimated, audioMessage) => {
  ensureAudioStickerProtoPatched();
  const prepared = await prepareWAMessageMedia(
    { sticker: stickerBuffer, isAnimated },
    { upload: client.waUploadToServer }
  );
  if (!prepared?.stickerMessage) {
    throw new Error("Gambar Audio Sticker gagal disiapkan.");
  }

  prepared.stickerMessage.isAnimated = Boolean(isAnimated);
  prepared.stickerMessage.premium = 0;
  prepared.stickerMessage.emojis = "🔊";
  if (audioMessage) audioMessage.ptt = false;
  prepared.stickerMessage.audioMessage = audioMessage;
  const payload = {
    __proto__: prepared,
    audioStickerMessage: { message: prepared },
    messageContextInfo: { messageSecret: randomBytes(32) }
  };
  await client.relayMessage(chat, payload, {});
};

export const updateStickerExif = async (webpBuffer, packname, author, emojis = [""]) => {
  if (
    !Buffer.isBuffer(webpBuffer) ||
    webpBuffer.length < 16 ||
    webpBuffer.toString("ascii", 0, 4) !== "RIFF" ||
    webpBuffer.toString("ascii", 8, 12) !== "WEBP"
  ) {
    throw new Error("Media stiker bukan WebP yang valid.");
  }

  const image = new webp.Image();
  const metadata = {
    "sticker-pack-id": randomBytes(16).toString("hex"),
    "sticker-pack-name": String(packname || ""),
    "sticker-pack-publisher": String(author || ""),
    emojis
  };
  const header = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00
  ]);
  const json = Buffer.from(JSON.stringify(metadata), "utf8");
  const exif = Buffer.concat([header, json]);
  exif.writeUIntLE(json.length, 14, 4);

  await image.load(webpBuffer);
  image.exif = exif;
  return image.save(null);
};

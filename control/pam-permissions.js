import fs from "node:fs";
import path from "node:path";

const permissionsPath = path.join(process.cwd(), "data", "pam.json");
const nonDelegableCommands = new Set([
  "pam",
  "delpam",
  "addowner",
  "addown",
  "delowner",
  "delown"
]);

export const normalizePamJid = value => {
  const raw = String(value || "").trim();
  if (!raw || raw.endsWith("@lid")) return null;

  const localPart = raw.includes("@") ? raw.slice(0, raw.indexOf("@")) : raw;
  const number = localPart.split(":")[0].replace(/\D/g, "");
  return /^\d{7,15}$/.test(number) ? `${number}@s.whatsapp.net` : null;
};

const readPermissions = () => {
  if (!fs.existsSync(permissionsPath)) return {};

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(permissionsPath, "utf8"));
  } catch (error) {
    throw new Error(`data/pam.json tidak dapat dibaca: ${error.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Format data/pam.json tidak valid.");
  }

  for (const [jid, commands] of Object.entries(parsed)) {
    if (!normalizePamJid(jid) || !Array.isArray(commands) ||
        commands.some(command => typeof command !== "string")) {
      throw new Error(`Entri izin pam tidak valid untuk ${jid}.`);
    }
  }
  return parsed;
};

const writePermissions = permissions => {
  fs.mkdirSync(path.dirname(permissionsPath), { recursive: true });
  const temporaryPath = `${permissionsPath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, `${JSON.stringify(permissions, null, 2)}\n`, "utf8");
    fs.renameSync(temporaryPath, permissionsPath);
  } catch (error) {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
    throw error;
  }
};

export const isDelegableOwnerCommand = command => {
  const normalized = String(command || "").trim().toLowerCase();
  return /^[a-z0-9_$=>-]+$/.test(normalized) && !nonDelegableCommands.has(normalized);
};

export const hasPamPermission = (senderIds, command) => {
  const normalizedCommand = String(command || "").trim().toLowerCase();
  if (!isDelegableOwnerCommand(normalizedCommand) || !Array.isArray(senderIds)) return false;

  const permissions = readPermissions();
  return senderIds.some(senderId => {
    const jid = normalizePamJid(senderId);
    return jid && permissions[jid]?.includes(normalizedCommand);
  });
};

export const grantPamPermission = (jid, command) => {
  const normalizedJid = normalizePamJid(jid);
  const normalizedCommand = String(command || "").trim().toLowerCase();
  if (!normalizedJid || !isDelegableOwnerCommand(normalizedCommand)) {
    throw new Error("Nomor atau command izin pam tidak valid.");
  }

  const permissions = readPermissions();
  const commands = permissions[normalizedJid] || [];
  if (commands.includes(normalizedCommand)) return false;
  permissions[normalizedJid] = [...commands, normalizedCommand];
  writePermissions(permissions);
  return true;
};

export const revokePamPermission = (jid, command) => {
  const normalizedJid = normalizePamJid(jid);
  const normalizedCommand = String(command || "").trim().toLowerCase();
  if (!normalizedJid || !normalizedCommand) {
    throw new Error("Nomor atau command izin pam tidak valid.");
  }

  const permissions = readPermissions();
  const commands = permissions[normalizedJid] || [];
  if (!commands.includes(normalizedCommand)) return false;

  const remaining = commands.filter(item => item !== normalizedCommand);
  if (remaining.length) permissions[normalizedJid] = remaining;
  else delete permissions[normalizedJid];
  writePermissions(permissions);
  return true;
};

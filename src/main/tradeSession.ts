import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { safeStorage } from "electron";
import type { SecretStore } from "../secrets/keyring.js";

const SESSION_NAME = "trade-session.enc";

export function sessionFilePath(userData: string): string {
  return path.join(userData, "reliquary", SESSION_NAME);
}

export async function loadPersistedSession(secrets: SecretStore, userData: string): Promise<string | null> {
  const fromKeyring = await secrets.get();
  if (fromKeyring) return fromKeyring;
  return loadEncryptedFile(sessionFilePath(userData));
}

export async function savePersistedSession(secrets: SecretStore, userData: string, jar: string): Promise<void> {
  if (await secrets.available()) await secrets.set(jar);
  saveEncryptedFile(sessionFilePath(userData), jar);
}

export async function clearPersistedSession(secrets: SecretStore, userData: string): Promise<void> {
  if (await secrets.available()) await secrets.clear();
  clearEncryptedFile(sessionFilePath(userData));
}

function loadEncryptedFile(file: string): string | null {
  if (!safeStorage.isEncryptionAvailable() || !existsSync(file)) return null;
  try {
    return safeStorage.decryptString(readFileSync(file));
  } catch {
    return null;
  }
}

function saveEncryptedFile(file: string, jar: string): void {
  if (!safeStorage.isEncryptionAvailable()) return;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, safeStorage.encryptString(jar), { mode: 0o600 });
}

function clearEncryptedFile(file: string): void {
  if (existsSync(file)) unlinkSync(file);
}

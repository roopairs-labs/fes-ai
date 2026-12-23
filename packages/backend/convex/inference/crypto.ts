// AES-GCM encryption for stored secrets. Each keyring has its own Convex env
// var holding 32 raw bytes, base64 encoded: `mcp` (MCP server headers and
// OAuth tokens) uses MCP_ENCRYPTION_KEY, `modelKeys` (users' own model API
// keys) uses MODEL_KEY_ENCRYPTION_KEY. Separate keys mean rotating one never
// locks out the other. Ciphertext is stored as "ivBase64:cipherBase64"; the
// plaintext is only ever reconstructed server-side, right before a request
// goes out. Runs on Web Crypto so it stays in Convex's default runtime (no
// Node), same as convex/clerk.ts.

const IV_BYTES = 12;
const KEY_BYTES = 32;

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export type SecretKeyring = "mcp" | "modelKeys";

const KEYRING_ENV: Record<SecretKeyring, string> = {
  mcp: "MCP_ENCRYPTION_KEY",
  modelKeys: "MODEL_KEY_ENCRYPTION_KEY",
};

/** Whether this deployment has the env key a keyring needs. */
export function isKeyringConfigured(keyring: SecretKeyring): boolean {
  return Boolean(process.env[KEYRING_ENV[keyring]]);
}

async function importKey(keyring: SecretKeyring): Promise<CryptoKey> {
  const envName = KEYRING_ENV[keyring];
  const keyB64 = process.env[envName];
  if (!keyB64) {
    throw new Error(
      `${envName} is not set. Add a 32-byte base64 key in the Convex dashboard.`,
    );
  }
  const raw = base64ToBytes(keyB64);
  if (raw.length !== KEY_BYTES) {
    throw new Error(
      `${envName} must decode to ${KEY_BYTES} bytes (got ${raw.length}).`,
    );
  }
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

/** Encrypt a secret into an "ivBase64:cipherBase64" blob. */
export async function encryptSecret(
  plain: string,
  keyring: SecretKeyring = "mcp",
): Promise<string> {
  const key = await importKey(keyring);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plain),
  );
  return `${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipher))}`;
}

/** Decrypt an "ivBase64:cipherBase64" blob back to its plaintext secret. */
export async function decryptSecret(
  blob: string,
  keyring: SecretKeyring = "mcp",
): Promise<string> {
  const key = await importKey(keyring);
  const [ivB64, cipherB64] = blob.split(":");
  if (!ivB64 || !cipherB64) {
    throw new Error("Malformed ciphertext.");
  }
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(ivB64) },
    key,
    base64ToBytes(cipherB64),
  );
  return new TextDecoder().decode(plain);
}

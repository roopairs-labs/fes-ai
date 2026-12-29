// AES-GCM encryption for stored secrets. Each keyring has its own Convex env
// var holding 32 raw bytes, base64 encoded: `mcp` (MCP server headers and
// OAuth tokens) uses MCP_ENCRYPTION_KEY, `modelKeys` (users' own model API
// keys) uses MODEL_KEY_ENCRYPTION_KEY, `aiPlans` (tokens of the AI plans
// people connect) uses AI_PLAN_ENCRYPTION_KEY. Separate keys mean rotating one
// never locks out the others. Ciphertext is stored as "ivBase64:cipherBase64"; the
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
/** Keyrings whose ciphers say what they belong to (encryptBoundSecret). */
export type BoundKeyring = "aiPlans";
type Keyring = SecretKeyring | BoundKeyring;

const KEYRING_ENV: Record<Keyring, string> = {
  mcp: "MCP_ENCRYPTION_KEY",
  modelKeys: "MODEL_KEY_ENCRYPTION_KEY",
  aiPlans: "AI_PLAN_ENCRYPTION_KEY",
};

/** Whether this deployment has the env key a keyring needs. */
export function isKeyringConfigured(keyring: Keyring): boolean {
  return Boolean(process.env[KEYRING_ENV[keyring]]);
}

async function importKey(keyring: Keyring): Promise<CryptoKey> {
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

/** The cipher settings. A blob made with `boundTo` only opens with the same. */
function aesGcm(iv: Uint8Array<ArrayBuffer>, boundTo: string | undefined): AesGcmParams {
  return {
    name: "AES-GCM",
    iv,
    ...(boundTo === undefined ? {} : { additionalData: new TextEncoder().encode(boundTo) }),
  };
}

async function encrypt(plain: string, keyring: Keyring, boundTo?: string): Promise<string> {
  const key = await importKey(keyring);
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(IV_BYTES)));
  const cipher = await crypto.subtle.encrypt(
    aesGcm(iv, boundTo),
    key,
    new TextEncoder().encode(plain),
  );
  return `${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipher))}`;
}

async function decrypt(blob: string, keyring: Keyring, boundTo?: string): Promise<string> {
  const key = await importKey(keyring);
  const [ivB64, cipherB64] = blob.split(":");
  if (!ivB64 || !cipherB64) {
    throw new Error("Malformed ciphertext.");
  }
  const plain = await crypto.subtle.decrypt(
    aesGcm(base64ToBytes(ivB64), boundTo),
    key,
    base64ToBytes(cipherB64),
  );
  return new TextDecoder().decode(plain);
}

/** Encrypt a secret into an "ivBase64:cipherBase64" blob. */
export async function encryptSecret(
  plain: string,
  keyring: SecretKeyring = "mcp",
): Promise<string> {
  return await encrypt(plain, keyring);
}

/** Decrypt an "ivBase64:cipherBase64" blob back to its plaintext secret. */
export async function decryptSecret(
  blob: string,
  keyring: SecretKeyring = "mcp",
): Promise<string> {
  return await decrypt(blob, keyring);
}

/** Like encryptSecret, for a secret that belongs to someone or something.
 *  `boundTo` names it, and a blob copied elsewhere no longer opens. */
export async function encryptBoundSecret(
  plain: string,
  keyring: BoundKeyring,
  boundTo: string,
): Promise<string> {
  return await encrypt(plain, keyring, boundTo);
}

export async function decryptBoundSecret(
  blob: string,
  keyring: BoundKeyring,
  boundTo: string,
): Promise<string> {
  return await decrypt(blob, keyring, boundTo);
}

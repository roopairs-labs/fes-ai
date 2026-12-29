import {
  decryptBoundSecret,
  encryptBoundSecret,
  isKeyringConfigured,
} from "../inference/crypto";
import type { ModelKeyProvider } from "../modelKeys/tables";

/* The only place that encrypts or decrypts a workspace model key. Each
   cipher is bound to its workspace and provider, so a row copied to another
   workspace, or read as a different provider, does not open. Same keyring
   material as a person's own key (MODEL_KEY_ENCRYPTION_KEY). */

const boundTo = (workspaceId: string, provider: ModelKeyProvider) =>
  JSON.stringify(["workspaceModelKey", workspaceId, provider]);

export const canStoreWorkspaceKeys = () => isKeyringConfigured("workspaceModelKeys");

export const sealWorkspaceKey = (
  workspaceId: string,
  provider: ModelKeyProvider,
  plain: string,
) => encryptBoundSecret(plain, "workspaceModelKeys", boundTo(workspaceId, provider));

export const openWorkspaceKey = (
  workspaceId: string,
  provider: ModelKeyProvider,
  cipher: string,
) => decryptBoundSecret(cipher, "workspaceModelKeys", boundTo(workspaceId, provider));

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";

/**
 * Chiffrement des secrets au repos (clé Garmin) en AES-256-GCM (D48).
 * Format : "v1:<iv base64>:<tag base64>:<chiffré base64>". La clé fait 32 octets (ENCRYPTION_KEY en base64).
 */
export function createSecretBox(keyBase64: string) {
  const key = Buffer.from(keyBase64, "base64");
  if (key.length !== 32) throw new RangeError("ENCRYPTION_KEY doit faire 32 octets encodés en base64");

  return {
    encrypt(plain: string): string {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      return [VERSION, iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(":");
    },

    /** Lève une erreur si le texte a été modifié ou chiffré avec une autre clé. */
    decrypt(sealed: string): string {
      const [version, iv, tag, data] = sealed.split(":");
      if (version !== VERSION || !iv || !tag || data === undefined) throw new Error("secret chiffré mal formé");
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
      decipher.setAuthTag(Buffer.from(tag, "base64"));
      return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
    },
  };
}

export type SecretBox = ReturnType<typeof createSecretBox>;

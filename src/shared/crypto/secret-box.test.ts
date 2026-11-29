import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSecretBox } from "./secret-box.js";

const key = randomBytes(32).toString("base64");

describe("secret-box (AES-256-GCM)", () => {
  it("chiffre et déchiffre, avec un IV différent à chaque fois", () => {
    const box = createSecretBox(key);
    const a = box.encrypt("clé-garmin-secrète");
    const b = box.encrypt("clé-garmin-secrète");
    expect(a).not.toBe(b);
    expect(a).not.toContain("garmin");
    expect(box.decrypt(a)).toBe("clé-garmin-secrète");
  });

  it("refuse un chiffré modifié", () => {
    const box = createSecretBox(key);
    const [v, iv, tag, data] = box.encrypt("secret").split(":");
    const tampered = [v, iv, tag, Buffer.from("autre").toString("base64")].join(":");
    expect(() => box.decrypt(tampered)).toThrow();
    const flipped = Buffer.from(data!, "base64");
    flipped[0]! ^= 0x01;
    expect(() => box.decrypt([v, iv, tag, flipped.toString("base64")].join(":"))).toThrow();
  });

  it("refuse une autre clé", () => {
    const sealed = createSecretBox(key).encrypt("secret");
    expect(() => createSecretBox(randomBytes(32).toString("base64")).decrypt(sealed)).toThrow();
  });

  it("refuse une clé qui ne fait pas 32 octets", () => {
    expect(() => createSecretBox(randomBytes(16).toString("base64"))).toThrow(RangeError);
  });
});

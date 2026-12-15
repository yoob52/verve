import { randomBytes } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export const ID_LENGTH = 24;
export const ID_PATTERN = /^[A-Za-z0-9]{24}$/;

/** 24 base62 chars ≈ 143 bits of entropy; rejection sampling keeps it unbiased. */
export function newShareId(): string {
  let id = "";
  while (id.length < ID_LENGTH) {
    for (const byte of randomBytes(32)) {
      if (byte < 248 && id.length < ID_LENGTH) id += ALPHABET[byte % 62];
    }
  }
  return id;
}

export function isShareId(value: string): boolean {
  return ID_PATTERN.test(value);
}

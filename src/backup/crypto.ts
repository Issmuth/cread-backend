/**
 * Backup encryption (Requirements 33.4, 39.2; decision I69): a Backup is readable only with the operator's
 * private key. Each file gets a fresh AES-256-GCM key, wrapped with the operator's RSA public key
 * (RSA-OAEP, SHA-256); the Worker holds the public key only, so it can write Backups but never read one.
 *
 * File layout: `CRDBK1\n`, the wrapped key's length (2 bytes, big-endian), the wrapped key, the 12-byte IV,
 * the ciphertext, and the 16-byte GCM tag last.
 */
import { constants, createCipheriv, createDecipheriv, privateDecrypt, publicEncrypt, randomBytes } from 'node:crypto';
import { Transform, type TransformCallback } from 'node:stream';

export const MAGIC = Buffer.from('CRDBK1\n', 'ascii');
const IV_BYTES = 12;
const TAG_BYTES = 16;
const OAEP = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' } as const;

/** A stream that encrypts what flows through it into the Backup file layout. */
export function encryptingStream(publicKeyPem: string): Transform {
  const key = randomBytes(32);
  const iv = randomBytes(IV_BYTES);
  const wrapped = publicEncrypt({ key: publicKeyPem, ...OAEP }, key);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(wrapped.length);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  let started = false;
  return new Transform({
    transform(chunk: Buffer, _encoding, done: TransformCallback) {
      if (!started) {
        started = true;
        this.push(Buffer.concat([MAGIC, length, wrapped, iv]));
      }
      done(null, cipher.update(chunk));
    },
    flush(done: TransformCallback) {
      if (!started) this.push(Buffer.concat([MAGIC, length, wrapped, iv]));
      this.push(cipher.final());
      done(null, cipher.getAuthTag());
    },
  });
}

/** Decrypts a whole Backup file with the operator's private key; throws if it was altered. */
export function decryptBackup(file: Buffer, privateKeyPem: string): Buffer {
  if (!file.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Not a Cread backup');
  let at = MAGIC.length;
  const wrappedLength = file.readUInt16BE(at);
  at += 2;
  const key = privateDecrypt({ key: privateKeyPem, ...OAEP }, file.subarray(at, at + wrappedLength));
  at += wrappedLength;
  const iv = file.subarray(at, at + IV_BYTES);
  at += IV_BYTES;
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(file.subarray(file.length - TAG_BYTES));
  return Buffer.concat([decipher.update(file.subarray(at, file.length - TAG_BYTES)), decipher.final()]);
}

/**
 * Encryption Utilities
 *
 * Uses AES-256-GCM for encrypting sensitive data (passwords, private keys)
 * The master key is random and stored wrapped under a scrypt key derived from the password
 * Uses scrypt hashing for master password verification
 *
 * ⚠️ SECURITY:
 * - The master key is only kept unwrapped in memory
 * - The wrapped master key and the password hash are stored in app_settings with their KDF parameters
 */

import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  pbkdf2,
  scrypt,
  scryptSync,
  type ScryptOptions,
} from 'crypto';
import { promisify } from 'util';

/**
 * Encryption/Decryption parameters
 */
const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH = 32; // 256 bits
const IV_LENGTH = 16; // 128 bits
const SALT_LENGTH = 32; // 256 bits
const TAG_LENGTH = 16; // 128 bits
const LEGACY_PBKDF2_ITERATIONS = 100000;

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

/** OWASP password storage guidance for scrypt. */
export const SCRYPT_PARAMS: ScryptParams = { N: 2 ** 17, r: 8, p: 1 };
/** Node's scrypt defaults, used by the unversioned hashes of 2.2.0 and older. */
const LEGACY_SCRYPT_PARAMS: ScryptParams = { N: 16384, r: 8, p: 1 };

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: ScryptOptions
) => Promise<Buffer>;
const pbkdf2Async = promisify(pbkdf2);

/** Runs scrypt in the libuv pool, so a slow KDF does not freeze the main process. */
export function scryptKey(password: string, salt: Buffer, length: number, params: ScryptParams): Promise<Buffer> {
  // N=2^17, r=8 needs 128 MiB, more than Node's 32 MiB default maxmem.
  return scryptAsync(password, salt, length, { ...params, maxmem: 256 * params.N * params.r });
}

/** Parses `scrypt$N$r$p$saltHex$rest`, the versioned form of hashes and wrapped keys. */
function parseScryptRecord(value: string): { params: ScryptParams; salt: Buffer; rest: string } | null {
  const parts = value.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  if (![N, r, p].every((n) => Number.isSafeInteger(n) && n > 0)) return null;
  return { params: { N, r, p }, salt: Buffer.from(parts[4], 'hex'), rest: parts[5] };
}

function formatScryptRecord(params: ScryptParams, salt: Buffer, rest: string): string {
  return `scrypt$${params.N}$${params.r}$${params.p}$${salt.toString('hex')}$${rest}`;
}

/** True when a password hash or wrapped key was made with at least the current KDF parameters. */
export function usesCurrentKdf(value: string): boolean {
  const params = parseScryptRecord(value)?.params;
  return !!params && params.N >= SCRYPT_PARAMS.N && params.r >= SCRYPT_PARAMS.r && params.p >= SCRYPT_PARAMS.p;
}

/**
 * Master key of vaults from 2.2.0 and older: PBKDF2-SHA256 of the password, 100,000 rounds.
 * Only used to open such a vault once and wrap its key with the current KDF.
 */
export function deriveLegacyMasterKey(password: string, salt: Buffer): Promise<Buffer> {
  return pbkdf2Async(password, salt, LEGACY_PBKDF2_ITERATIONS, KEY_LENGTH, 'sha256');
}

/** A new random master key. */
export function generateMasterKey(): Buffer {
  return randomBytes(KEY_LENGTH);
}

/** Encrypts the master key under a key derived from the password; the result carries the KDF parameters. */
export async function wrapMasterKey(masterKey: Buffer, password: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const kek = await scryptKey(password, salt, KEY_LENGTH, SCRYPT_PARAMS);
  try {
    return formatScryptRecord(SCRYPT_PARAMS, salt, encrypt(masterKey.toString('hex'), kek));
  } finally {
    wipeBuffer(kek);
  }
}

/** Opens a wrapped master key; throws on a wrong password or a damaged value. */
export async function unwrapMasterKey(wrapped: string, password: string): Promise<Buffer> {
  const record = parseScryptRecord(wrapped);
  if (!record) throw new Error('Invalid wrapped master key');
  const kek = await scryptKey(password, record.salt, KEY_LENGTH, record.params);
  try {
    const masterKey = Buffer.from(decrypt(record.rest, kek), 'hex');
    if (masterKey.length !== KEY_LENGTH) throw new Error('Invalid wrapped master key');
    return masterKey;
  } finally {
    wipeBuffer(kek);
  }
}

/**
 * Generates a random salt
 *
 * @returns Salt (32 bytes, hex-encoded)
 */
export function generateSalt(): string {
  return randomBytes(SALT_LENGTH).toString('hex');
}

/**
 * Hashes a password for verification with scrypt
 *
 * @returns `scrypt$N$r$p$salt$hash` (salt and hash hex-encoded)
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptKey(password, salt, 64, SCRYPT_PARAMS);
  return formatScryptRecord(SCRYPT_PARAMS, salt, hash.toString('hex'));
}

/** Parses a versioned hash, or the unversioned `salt$hash` of 2.2.0 and older. */
function parsePasswordHash(storedHash: string): { params: ScryptParams; salt: Buffer; hash: Buffer } | null {
  const record = parseScryptRecord(storedHash);
  if (record) return { params: record.params, salt: record.salt, hash: Buffer.from(record.rest, 'hex') };
  const parts = storedHash.split('$');
  if (parts.length !== 2) return null;
  return { params: LEGACY_SCRYPT_PARAMS, salt: Buffer.from(parts[0], 'hex'), hash: Buffer.from(parts[1], 'hex') };
}

/**
 * Verifies a password against a hash from hashPassword (any version)
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parsed = parsePasswordHash(storedHash);
  if (!parsed || parsed.hash.length === 0) return false;

  const derivedHash = await scryptKey(password, parsed.salt, parsed.hash.length, parsed.params);

  // Constant-time comparison to prevent timing attacks
  return timingSafeEqual(parsed.hash, derivedHash);
}

/**
 * Timing-safe equality check
 */
function timingSafeEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) {
    return false;
  }

  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a[i] ^ b[i];
  }
  return result === 0;
}

/**
 * Encrypts data using AES-256-GCM
 *
 * @param plaintext - Data to encrypt
 * @param masterKey - Master key (32 bytes)
 * @returns Encrypted data in format: iv:authTag:ciphertext (all hex-encoded)
 */
export function encrypt(plaintext: string, masterKey: Buffer): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, masterKey, iv);

  let ciphertext = cipher.update(plaintext, 'utf8', 'hex');
  ciphertext += cipher.final('hex');

  const authTag = cipher.getAuthTag();

  // Format: iv:authTag:ciphertext (all hex-encoded)
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${ciphertext}`;
}

/**
 * Decrypts data using AES-256-GCM
 *
 * @param encrypted - Encrypted data in format: iv:authTag:ciphertext
 * @param masterKey - Master key (32 bytes)
 * @returns Decrypted plaintext
 * @throws Error if decryption fails (wrong key or corrupted data)
 */
export function decrypt(encrypted: string, masterKey: Buffer): string {
  const parts = encrypted.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted data format');
  }

  const [ivHex, authTagHex, ciphertext] = parts;
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  if (authTag.length !== TAG_LENGTH) {
    throw new Error('Invalid encrypted data format');
  }

  // Pin the tag length: GCM otherwise accepts truncated tags.
  const decipher = createDecipheriv(ALGORITHM, masterKey, iv, { authTagLength: TAG_LENGTH });
  decipher.setAuthTag(authTag);

  let plaintext = decipher.update(ciphertext, 'hex', 'utf8');
  plaintext += decipher.final('utf8');

  return plaintext;
}

/**
 * Wipes a buffer from memory (security best practice)
 *
 * @param buffer - Buffer to wipe
 */
export function wipeBuffer(buffer: Buffer): void {
  buffer.fill(0);
}

/**
 * Validates that a string is a valid hex-encoded salt
 */
export function isValidSalt(salt: string): boolean {
  return /^[0-9a-f]{64}$/i.test(salt); // 32 bytes = 64 hex chars
}

/**
 * Validates that a string is a valid password hash
 */
export function isValidPasswordHash(hash: string): boolean {
  const parsed = parsePasswordHash(hash);
  return !!parsed && parsed.salt.length === 16 && parsed.hash.length === 64;
}

// ============================================
// RECOVERY KEY FUNCTIONS
// ============================================

/**
 * Character set for recovery keys (uppercase letters + digits, excluding confusing chars)
 * Excluded: 0, O, I, L, 1 to avoid confusion
 */
const RECOVERY_KEY_CHARSET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/**
 * Generate a cryptographically secure recovery key
 * Format: XXXX-XXXX-XXXX-XXXX-XXXX-XXXX (24 chars + 5 dashes)
 *
 * This key allows users to reset their master password if forgotten.
 * The key should be shown ONCE during setup and stored securely by the user.
 *
 * @returns Recovery key in format XXXX-XXXX-XXXX-XXXX-XXXX-XXXX
 */
export function generateRecoveryKey(): string {
  const bytes = randomBytes(24);
  const chars: string[] = [];

  for (let i = 0; i < 24; i++) {
    // Map each byte to a character in our charset
    const index = bytes[i] % RECOVERY_KEY_CHARSET.length;
    chars.push(RECOVERY_KEY_CHARSET[index]);
  }

  // Format as XXXX-XXXX-XXXX-XXXX-XXXX-XXXX
  const groups: string[] = [];
  for (let i = 0; i < 6; i++) {
    groups.push(chars.slice(i * 4, (i + 1) * 4).join(''));
  }

  return groups.join('-');
}

/**
 * Normalize a recovery key (uppercase, remove extra spaces/dashes)
 * Allows flexible input: with or without dashes, any case
 */
export function normalizeRecoveryKey(key: string): string {
  return key
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '') // Remove all non-alphanumeric
    .slice(0, 24); // Max 24 chars
}

/**
 * Format a recovery key for display (adds dashes)
 */
export function formatRecoveryKey(key: string): string {
  const normalized = normalizeRecoveryKey(key);
  const groups: string[] = [];
  for (let i = 0; i < normalized.length; i += 4) {
    groups.push(normalized.slice(i, i + 4));
  }
  return groups.join('-');
}

/**
 * Hash a recovery key for secure storage
 * Uses scrypt with high cost factor for brute-force resistance
 *
 * @param recoveryKey - The recovery key to hash
 * @returns Hash in format: salt$hash (both hex-encoded)
 */
export function hashRecoveryKey(recoveryKey: string): string {
  const normalized = normalizeRecoveryKey(recoveryKey);
  const salt = randomBytes(16);
  // Use scrypt with higher cost for brute-force resistance
  // Node.js uses: cost (N), blockSize (r), parallelization (p)
  const hash = scryptSync(normalized, salt, 64, { cost: 16384, blockSize: 8, parallelization: 1 });
  return `${salt.toString('hex')}$${hash.toString('hex')}`;
}

/**
 * Verify a recovery key against its stored hash
 *
 * @param recoveryKey - The recovery key to verify
 * @param storedHash - The stored hash (format: salt$hash)
 * @returns True if the key matches
 */
export function verifyRecoveryKey(recoveryKey: string, storedHash: string): boolean {
  try {
    const normalized = normalizeRecoveryKey(recoveryKey);
    const [saltHex, hashHex] = storedHash.split('$');

    if (!saltHex || !hashHex) {
      return false;
    }

    const salt = Buffer.from(saltHex, 'hex');
    const storedHashBuffer = Buffer.from(hashHex, 'hex');

    // Derive hash with same parameters (must match hashRecoveryKey)
    const derivedHash = scryptSync(normalized, salt, 64, {
      cost: 16384,
      blockSize: 8,
      parallelization: 1,
    });

    // Constant-time comparison
    return timingSafeEqual(storedHashBuffer, derivedHash);
  } catch {
    return false;
  }
}

/**
 * Validate recovery key format
 * @param key - Recovery key to validate
 * @returns True if key has valid format (24 chars from allowed charset)
 */
export function isValidRecoveryKeyFormat(key: string): boolean {
  const normalized = normalizeRecoveryKey(key);
  if (normalized.length !== 24) {
    return false;
  }
  // Check all chars are in our charset
  return [...normalized].every((char) => RECOVERY_KEY_CHARSET.includes(char));
}

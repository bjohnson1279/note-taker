import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

// scrypt settings from the OWASP password storage guidance (32 MB per hash).
// They are stored with each hash, so they can be raised without breaking old ones.
const LOG2_N = 15;
const R = 8;
const P = 3;
const KEY_LENGTH = 32;

function derive(password: string, salt: Buffer, log2N: number, r: number, p: number): Promise<Buffer> {
  const N = 2 ** log2N;
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LENGTH, { N, r, p, maxmem: 256 * N * r }, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

/** Hash a password as `scrypt$log2N$r$p$salt$key`. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, LOG2_N, R, P);
  return ['scrypt', LOG2_N, R, P, salt.toString('base64'), key.toString('base64')].join('$');
}

// Checked when an account doesn't exist, so that answer takes as long as a real one
let placeholderHash: Promise<string> | undefined;

/** Check a password. A missing hash does the same work, then fails. */
export async function verifyPassword(password: string, hash: string | undefined): Promise<boolean> {
  placeholderHash ??= hashPassword(randomBytes(16).toString('hex'));
  const [, log2N, r, p, salt, key] = (hash ?? (await placeholderHash)).split('$');
  const expected = Buffer.from(key, 'base64');
  const actual = await derive(password, Buffer.from(salt, 'base64'), Number(log2N), Number(r), Number(p));
  return timingSafeEqual(actual, expected) && hash !== undefined;
}

import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
  sign,
  timingSafeEqual,
  verify,
} from 'node:crypto';

/**
 * Two kinds of token, same shape: `base64url(payload).base64url(signature)`.
 *
 * - The access token is signed with Ed25519. Whoever checks it holds a public key and
 *   cannot mint one.
 * - The refresh token is signed with HMAC, with a secret only auth has.
 *
 * The payload is a fixed list of fields joined with `|`, so there is exactly one way to
 * write it. The signature also covers a label ("seans.access.v1"), so one kind can never
 * pass for the other. Every token names its key, so keys rotate without logging anyone out.
 */

export type Role = 'user' | 'admin';

export interface AccessClaims {
  accountId: string;
  role: Role;
  sessionId: string;
  issuedAt: number;
  expiresAt: number;
}

export interface RefreshClaims extends AccessClaims {
  /** Grows at every rotation. An older one coming back means the cookie was copied. */
  generation: number;
}

const ACCESS_LABEL = 'seans.access.v1';
const REFRESH_LABEL = 'seans.refresh.v1';
const MAX_TOKEN_LENGTH = 512;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ACCESS_PAYLOAD = new RegExp(
  `^([0-9a-f]{8})\\|(${UUID})\\|(user|admin)\\|(${UUID})\\|(\\d{10})\\|(\\d{10})$`,
);
const REFRESH_PAYLOAD = new RegExp(
  `^([0-9a-f]{8})\\|(${UUID})\\|(user|admin)\\|(${UUID})\\|(\\d{1,9})\\|(\\d{10})\\|(\\d{10})$`,
);

const encode = (value: string | Buffer) => Buffer.from(value).toString('base64url');
const keyId = (material: Buffer | string) =>
  createHash('sha256').update(material).digest('hex').slice(0, 8);
const nowInSeconds = () => Math.floor(Date.now() / 1000);

interface Parts {
  payload: string;
  signature: Buffer;
}

/** Cheap checks first: a flood of fake tokens must not reach the signature check. */
function split(token: string): Parts | null {
  if (token.length > MAX_TOKEN_LENGTH) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  return {
    payload: Buffer.from(token.slice(0, dot), 'base64url').toString('utf8'),
    signature: Buffer.from(token.slice(dot + 1), 'base64url'),
  };
}

export class AccessTokenSigner {
  private readonly key: KeyObject;
  private readonly kid: string;

  constructor(
    privateKeyPem: string,
    private readonly ttlSeconds: number,
  ) {
    this.key = createPrivateKey(privateKeyPem);
    this.kid = keyId(createPublicKey(this.key).export({ type: 'spki', format: 'der' }));
  }

  sign(subject: Pick<AccessClaims, 'accountId' | 'role' | 'sessionId'>, now = nowInSeconds()) {
    const expiresAt = now + this.ttlSeconds;
    const { accountId, role, sessionId } = subject;
    const payload = [this.kid, accountId, role, sessionId, now, expiresAt].join('|');
    const signature = sign(null, Buffer.from(`${ACCESS_LABEL}|${payload}`), this.key);
    return { token: `${encode(payload)}.${encode(signature)}`, expiresAt };
  }
}

export class AccessTokenVerifier {
  private readonly keys = new Map<string, KeyObject>();

  /** One or more PEM blocks in the same string: the current key and the one being retired. */
  constructor(publicKeysPem: string) {
    const blocks = publicKeysPem.match(
      /-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/g,
    );
    if (!blocks) throw new Error('No public key found');
    for (const pem of blocks) {
      const key = createPublicKey(pem);
      this.keys.set(keyId(key.export({ type: 'spki', format: 'der' })), key);
    }
  }

  verify(token: string, now = nowInSeconds()): AccessClaims | null {
    const parts = split(token);
    const fields = parts && ACCESS_PAYLOAD.exec(parts.payload);
    if (!fields) return null;
    const [, kid, accountId, role, sessionId, issuedAt, expiresAt] = fields as unknown as string[];
    if (Number(expiresAt) <= now) return null;
    const key = this.keys.get(kid as string);
    if (!key) return null;
    const message = Buffer.from(`${ACCESS_LABEL}|${parts.payload}`);
    if (!verify(null, message, key, parts.signature)) return null;
    return {
      accountId: accountId as string,
      role: role as Role,
      sessionId: sessionId as string,
      issuedAt: Number(issuedAt),
      expiresAt: Number(expiresAt),
    };
  }
}

export class RefreshTokens {
  private readonly secrets = new Map<string, string>();
  private readonly currentKid: string;

  /** Secrets separated by whitespace: the first one signs, all of them verify. */
  constructor(
    secrets: string,
    private readonly ttlSeconds: number,
  ) {
    const list = secrets.split(/\s+/).filter(Boolean);
    if (!list[0]) throw new Error('No refresh secret');
    for (const secret of list) {
      if (secret.length < 32) throw new Error('A refresh secret needs at least 32 characters');
      this.secrets.set(keyId(`kid|${secret}`), secret);
    }
    this.currentKid = keyId(`kid|${list[0]}`);
  }

  sign(subject: Omit<RefreshClaims, 'issuedAt' | 'expiresAt'>, now = nowInSeconds()) {
    const expiresAt = now + this.ttlSeconds;
    const { accountId, role, sessionId, generation } = subject;
    const payload = [this.currentKid, accountId, role, sessionId, generation, now, expiresAt].join(
      '|',
    );
    const signature = this.mac(this.secrets.get(this.currentKid) as string, payload);
    return { token: `${encode(payload)}.${encode(signature)}`, expiresAt };
  }

  verify(token: string, now = nowInSeconds()): RefreshClaims | null {
    const parts = split(token);
    const fields = parts && REFRESH_PAYLOAD.exec(parts.payload);
    if (!fields) return null;
    const [, kid, accountId, role, sessionId, generation, issuedAt, expiresAt] =
      fields as unknown as string[];
    const secret = this.secrets.get(kid as string);
    if (!secret) return null;
    const expected = this.mac(secret, parts.payload);
    if (parts.signature.length !== expected.length) return null;
    if (!timingSafeEqual(parts.signature, expected)) return null;
    if (Number(expiresAt) <= now) return null;
    return {
      accountId: accountId as string,
      role: role as Role,
      sessionId: sessionId as string,
      generation: Number(generation),
      issuedAt: Number(issuedAt),
      expiresAt: Number(expiresAt),
    };
  }

  private mac(secret: string, payload: string): Buffer {
    return createHmac('sha256', secret).update(`${REFRESH_LABEL}|${payload}`).digest();
  }
}

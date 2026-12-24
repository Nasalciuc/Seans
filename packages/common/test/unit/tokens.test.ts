import { describe, expect, it } from 'vitest';
import { createTestKeys } from '../../src/testing.js';
import { AccessTokenSigner, AccessTokenVerifier, RefreshTokens } from '../../src/tokens.js';

const NOW = 1_800_000_000;
const subject = {
  accountId: '0198c1f0-0000-7000-8000-000000000001',
  role: 'user' as const,
  sessionId: '0198c1f0-0000-7000-8000-000000000002',
};

/** Rewrites the payload and keeps the signature: what an attacker would try first. */
const tamper = (token: string, change: (payload: string) => string) => {
  const [payload = '', signature = ''] = token.split('.');
  const changed = change(Buffer.from(payload, 'base64url').toString());
  return `${Buffer.from(changed).toString('base64url')}.${signature}`;
};

describe('access tokens', () => {
  const keys = createTestKeys();
  const signer = new AccessTokenSigner(keys.privateKey, 900);
  const verifier = new AccessTokenVerifier(keys.publicKey);

  it('round-trips the claims', () => {
    const { token, expiresAt } = signer.sign(subject, NOW);
    expect(expiresAt).toBe(NOW + 900);
    expect(verifier.verify(token, NOW + 899)).toEqual({
      ...subject,
      issuedAt: NOW,
      expiresAt: NOW + 900,
    });
  });

  it('expires', () => {
    const { token } = signer.sign(subject, NOW);
    expect(verifier.verify(token, NOW + 900)).toBeNull();
  });

  it('rejects a promoted role and a longer life', () => {
    const { token } = signer.sign(subject, NOW);
    expect(
      verifier.verify(
        tamper(token, (p) => p.replace('|user|', '|admin|')),
        NOW,
      ),
    ).toBeNull();
    const later = tamper(token, (p) => p.replace(String(NOW + 900), String(NOW + 9_000_000)));
    expect(verifier.verify(later, NOW)).toBeNull();
  });

  it('rejects a token signed with someone else’s key', () => {
    const stranger = new AccessTokenSigner(createTestKeys().privateKey, 900);
    expect(verifier.verify(stranger.sign(subject, NOW).token, NOW)).toBeNull();
  });

  it('accepts the retired key while it is still listed', () => {
    const next = createTestKeys();
    const both = new AccessTokenVerifier(`${next.publicKey}\n${keys.publicKey}`);
    expect(both.verify(signer.sign(subject, NOW).token, NOW)).not.toBeNull();
    const nextSigner = new AccessTokenSigner(next.privateKey, 900);
    expect(both.verify(nextSigner.sign(subject, NOW).token, NOW)).not.toBeNull();
  });

  it.each(['', '.', 'a.b', 'a.b.c', 'x'.repeat(10_000), `${'A'.repeat(300)}.${'B'.repeat(86)}`])(
    'answers null to garbage (%#)',
    (token) => expect(verifier.verify(token, NOW)).toBeNull(),
  );
});

describe('refresh tokens', () => {
  const secret = 'a'.repeat(48);
  const tokens = new RefreshTokens(secret);
  const session = { ...subject, generation: 7, expiresAt: NOW + 3600 };

  it('round-trips the claims, until the moment it was given', () => {
    const { token } = tokens.sign(session, NOW);
    expect(tokens.verify(token, NOW + 3599)).toEqual({ ...session, issuedAt: NOW });
    expect(tokens.verify(token, NOW + 3600)).toBeNull();
  });

  it('rejects an older generation passed off as a newer one', () => {
    const { token } = tokens.sign(session, NOW);
    expect(
      tokens.verify(
        tamper(token, (p) => p.replace('|7|', '|8|')),
        NOW,
      ),
    ).toBeNull();
  });

  it('keeps old tokens valid after the secret is rotated', () => {
    const { token } = tokens.sign(session, NOW);
    const rotated = new RefreshTokens(`${'b'.repeat(48)}\n${secret}`);
    expect(rotated.verify(token, NOW)).not.toBeNull();
    expect(new RefreshTokens('b'.repeat(48)).verify(token, NOW)).toBeNull();
  });

  it('is not accepted as an access token', () => {
    const keys = createTestKeys();
    const { token } = tokens.sign(session, NOW);
    expect(new AccessTokenVerifier(keys.publicKey).verify(token, NOW)).toBeNull();
  });

  it('refuses a weak secret', () => {
    expect(() => new RefreshTokens('short')).toThrow(/32/);
  });
});

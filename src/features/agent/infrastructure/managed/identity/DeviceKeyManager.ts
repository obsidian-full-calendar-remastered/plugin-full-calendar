/**
 * @file DeviceKeyManager.ts
 * @brief Cross-platform Web Crypto ECDSA P-256 keypair lifecycle and signing manager.
 *
 * @license See LICENSE.md
 */

import { NormalizedAgentError } from '../../../domain/AgentError';
import { sha256BytesSync } from '../../../domain/crypto/sha256';
import type { SecretStorageAdapter } from './SecretStorageAdapter';

export interface DeviceKeyMaterial {
  keyId: string;
  publicKeySpkiB64Url: string;
  privateKey: CryptoKey;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(b64Url: string): Uint8Array {
  const padded =
    b64Url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64Url.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function requireSubtle(): SubtleCrypto {
  const subtle = typeof window !== 'undefined' ? window.crypto?.subtle : undefined;
  if (!subtle) {
    throw new NormalizedAgentError({
      code: 'authentication_required',
      message: 'Web Crypto API (SubtleCrypto) is unavailable in this environment.'
    });
  }
  return subtle;
}

export class DeviceKeyManager {
  private readonly secretStorage: SecretStorageAdapter;
  private cached: DeviceKeyMaterial | null = null;
  private memoizedSpkiKeyId: { pubSpki: string; keyId: string } | null = null;

  constructor(secretStorage: SecretStorageAdapter) {
    this.secretStorage = secretStorage;
  }

  private computeKeyIdSync(spkiBytes: Uint8Array): string {
    return bytesToBase64Url(sha256BytesSync(spkiBytes));
  }

  private async importRuntimeSigningKey(subtle: SubtleCrypto, jwk: JsonWebKey): Promise<CryptoKey> {
    return subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  }

  /**
   * Synchronous, non-mutating check for whether this device already holds a stored ECDSA keypair.
   */
  public hasStoredKeyPair(): boolean {
    if (this.cached) {
      return true;
    }
    return this.getStoredKeyIdSync() !== null;
  }

  /**
   * Synchronous, memoized, non-mutating derivation of this device's stored keyId from `pub-spki`.
   * Memoization is keyed on the current `pub-spki` value so external SecretStorage changes are
   * always reflected without stale negative caching.
   */
  public getStoredKeyIdSync(): string | null {
    if (this.cached) {
      return this.cached.keyId;
    }
    if (!this.secretStorage.isSupported()) {
      return null;
    }
    const storedPrivJwk = this.secretStorage.getSecret('priv-jwk');
    const storedPubSpki = this.secretStorage.getSecret('pub-spki');
    if (!storedPrivJwk || !storedPubSpki) {
      this.memoizedSpkiKeyId = null;
      return null;
    }
    if (this.memoizedSpkiKeyId?.pubSpki === storedPubSpki) {
      return this.memoizedSpkiKeyId.keyId;
    }
    try {
      const keyId = this.computeKeyIdSync(base64UrlToBytes(storedPubSpki));
      this.memoizedSpkiKeyId = { pubSpki: storedPubSpki, keyId };
      return keyId;
    } catch {
      this.memoizedSpkiKeyId = null;
      return null;
    }
  }

  /**
   * Shared non-mutating loader for an existing stored ECDSA keypair.
   * Returns null if no keypair is stored or if stored key material is unreadable.
   */
  private async loadStoredKeyPair(subtle: SubtleCrypto): Promise<DeviceKeyMaterial | null> {
    if (this.cached) {
      return this.cached;
    }
    if (!this.secretStorage.isSupported()) {
      return null;
    }
    const storedPrivJwk = this.secretStorage.getSecret('priv-jwk');
    const storedPubSpki = this.secretStorage.getSecret('pub-spki');
    if (!storedPrivJwk || !storedPubSpki) {
      this.memoizedSpkiKeyId = null;
      return null;
    }
    try {
      const jwk = JSON.parse(storedPrivJwk) as JsonWebKey;
      const privateKey = await this.importRuntimeSigningKey(subtle, jwk);
      const keyId = this.computeKeyIdSync(base64UrlToBytes(storedPubSpki));
      this.cached = {
        keyId,
        publicKeySpkiB64Url: storedPubSpki,
        privateKey
      };
      this.memoizedSpkiKeyId = { pubSpki: storedPubSpki, keyId };
      return this.cached;
    } catch {
      return null;
    }
  }

  /**
   * Non-mutating lookup of this device's existing key material without generating or clearing keys.
   */
  public async getExistingKeyMaterial(): Promise<DeviceKeyMaterial | null> {
    if (this.cached) {
      return this.cached;
    }
    if (!this.secretStorage.isSupported()) {
      return null;
    }
    const subtle = typeof window !== 'undefined' ? window.crypto?.subtle : undefined;
    if (!subtle) {
      return null;
    }
    return this.loadStoredKeyPair(subtle);
  }

  /**
   * Non-mutating lookup of this device's existing keyId without generating or clearing keys.
   */
  public async getExistingKeyId(): Promise<string | null> {
    const material = await this.getExistingKeyMaterial();
    return material?.keyId ?? null;
  }

  public async ensureKeyPair(): Promise<DeviceKeyMaterial> {
    if (this.cached) {
      return this.cached;
    }

    const subtle = requireSubtle();
    const hadStoredMaterial = Boolean(
      this.secretStorage.getSecret('priv-jwk') && this.secretStorage.getSecret('pub-spki')
    );

    if (hadStoredMaterial) {
      const loaded = await this.loadStoredKeyPair(subtle);
      if (loaded) {
        return loaded;
      }
      // Stored key material is genuinely corrupted (SubtleCrypto is available); clear before regenerating.
      this.secretStorage.clearAll();
      this.memoizedSpkiKeyId = null;
    }

    const generated = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify'
    ]);

    const privJwk = await subtle.exportKey('jwk', generated.privateKey);
    const pubSpkiBuffer = await subtle.exportKey('spki', generated.publicKey);
    const pubSpkiBytes = new Uint8Array(pubSpkiBuffer);
    const publicKeySpkiB64Url = bytesToBase64Url(pubSpkiBytes);
    const keyId = this.computeKeyIdSync(pubSpkiBytes);

    this.secretStorage.setSecret('priv-jwk', JSON.stringify(privJwk));
    this.secretStorage.setSecret('pub-spki', publicKeySpkiB64Url);

    // Re-import non-extractable runtime handle for signing operations
    const runtimePrivKey = await this.importRuntimeSigningKey(subtle, privJwk);

    this.cached = {
      keyId,
      publicKeySpkiB64Url,
      privateKey: runtimePrivKey
    };
    this.memoizedSpkiKeyId = { pubSpki: publicKeySpkiB64Url, keyId };
    return this.cached;
  }

  public async signCanonicalString(canonical: string): Promise<{
    keyId: string;
    publicKeySpkiB64Url: string;
    signatureB64Url: string;
  }> {
    const subtle = requireSubtle();
    const material = await this.ensureKeyPair();
    const bytes = new TextEncoder().encode(canonical);
    const sigBuffer = await subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      material.privateKey,
      bytes
    );

    return {
      keyId: material.keyId,
      publicKeySpkiB64Url: material.publicKeySpkiB64Url,
      signatureB64Url: bytesToBase64Url(new Uint8Array(sigBuffer))
    };
  }

  public clear(): void {
    this.cached = null;
    this.memoizedSpkiKeyId = null;
    this.secretStorage.clearAll();
  }
}

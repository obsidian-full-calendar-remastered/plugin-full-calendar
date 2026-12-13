import { webcrypto } from 'node:crypto';
import { TextEncoder as NodeTextEncoder, TextDecoder as NodeTextDecoder } from 'node:util';
import type { ManagedAgentSettings } from '../../../../../types/settings';
import { getVaultTrialClaim } from '../../../core/agentSettings';
import { isNormalizedAgentError } from '../../../domain/AgentError';
import { createManagedAgentSubsystem } from '../index';
import type { FetchLike } from '../client/managedHttp';
import { DeviceKeyManager, bytesToBase64Url } from '../identity/DeviceKeyManager';
import { type ISecretBackingStore, SecretStorageAdapter } from '../identity/SecretStorageAdapter';

if (!window.crypto?.subtle) {
  Object.defineProperty(window, 'crypto', {
    value: webcrypto,
    configurable: true
  });
}
if (typeof window.TextEncoder === 'undefined') {
  Object.defineProperty(window, 'TextEncoder', {
    value: NodeTextEncoder,
    configurable: true
  });
}
if (typeof window.TextDecoder === 'undefined') {
  Object.defineProperty(window, 'TextDecoder', {
    value: NodeTextDecoder,
    configurable: true
  });
}

function toUrlString(url: string | URL | Request): string {
  return typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
}

function makeFakeJwt(sub: string): string {
  const header = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ alg: 'HS256' })));
  const payload = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ sub })));
  return `${header}.${payload}.sig`;
}

function createMemoryStore(initial?: Record<string, string>): ISecretBackingStore & {
  raw: Map<string, string>;
} {
  const raw = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    raw,
    getSecret: (k: string) => raw.get(k) ?? null,
    setSecret: (k: string, v: string) => {
      if (!v) raw.delete(k);
      else raw.set(k, v);
    }
  };
}

function jsonResponse(status: number, body: unknown): Response {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    text: async () => text
  } as unknown as Response;
}

function sseResponse(content: string): Response {
  const bytes = new TextEncoder().encode(
    `data: {"id":"1","object":"chat.completion.chunk","created":1,"model":"mistral-small","choices":[{"index":0,"delta":{"content":${JSON.stringify(content)}},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`
  );
  let sent = false;
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream' },
    body: {
      getReader: () => ({
        read: async () => {
          if (sent) return { done: true as const, value: undefined };
          sent = true;
          return { done: false as const, value: bytes };
        },
        cancel: async () => undefined
      })
    }
  } as unknown as Response;
}

function makeTrialRegisterPayload(principalId: string, keyId: string, remaining = 7_500_000) {
  return {
    status: 'active' as const,
    principal_id: principalId,
    activation_id: 'act_existing_1',
    key_id: keyId,
    plan_tier: 'trial' as const,
    access_token: makeFakeJwt(principalId),
    refresh_token: makeFakeJwt(principalId),
    usage: {
      principal_id: principalId,
      plan_tier: 'trial' as const,
      status: 'active' as const,
      period_start: '2026-12-01T00:00:00Z',
      period_end: '2036-12-01T00:00:00Z',
      total_microcredits: 10_000_000,
      remaining_microcredits: remaining,
      uncached_input_tokens_used: 200_000,
      cached_input_tokens_used: 0,
      output_tokens_used: 12_500,
      price_version: '2026-11-16-v1'
    }
  };
}

describe('Trial persistence, 30-day idle reconnect, and cross-device vault guard', () => {
  it('seamlessly reconnects an expired 30-day trial refresh token using reconnect_only: true and preserves idempotency key', async () => {
    const store = createMemoryStore();
    const adapter = new SecretStorageAdapter(undefined, 'staging', store);
    const keyMaterial = await new DeviceKeyManager(adapter).ensureKeyPair();
    const expiredAccess = makeFakeJwt('trial_existing_123');
    const expiredRefresh = makeFakeJwt('trial_existing_123');
    adapter.setSecret('access-tok', expiredAccess);
    adapter.setSecret('refresh-tok', expiredRefresh);

    let managedSettings: ManagedAgentSettings = {
      principalId: 'trial_existing_123',
      activationId: 'act_existing_1',
      keyId: keyMaterial.keyId,
      trialPrincipalId: 'trial_existing_123',
      trialKeyId: keyMaterial.keyId,
      planTier: 'trial'
    };

    const calls: { url: string; auth?: string; idem?: string; body?: string }[] = [];
    const fetchFn: FetchLike = async (url, init) => {
      const urlStr = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const bodyStr = typeof init?.body === 'string' ? init.body : undefined;
      calls.push({
        url: urlStr,
        auth: headers['Authorization'],
        idem: headers['X-FCR-Idempotency-Key'],
        body: bodyStr
      });

      if (
        urlStr.endsWith('/v1/chat/completions') &&
        headers['Authorization'] === `Bearer ${expiredAccess}`
      ) {
        return jsonResponse(401, {
          error: { code: 'authentication_required', message: 'Access token expired' }
        });
      }

      if (urlStr.endsWith('/v1/auth/refresh')) {
        return jsonResponse(401, {
          error: { code: 'authentication_required', message: 'Refresh token expired' }
        });
      }

      if (urlStr.endsWith('/v1/trials/register')) {
        const parsed = JSON.parse(bodyStr ?? '{}') as Record<string, unknown>;
        expect(parsed.reconnect_only).toBe(true);
        const payload = makeTrialRegisterPayload(
          'trial_existing_123',
          keyMaterial.keyId,
          7_500_000
        );
        payload.access_token = 'tok_reconnected';
        payload.refresh_token = 'ref_reconnected';
        return jsonResponse(200, payload);
      }

      return sseResponse('Reconnected cleanly');
    };

    const subsystem = createManagedAgentSubsystem({
      getGatewayUrl: () => 'https://staging-gateway.full-calendar-remastered.in',
      getSessionHint: () => managedSettings,
      getVaultTrialClaim: () => getVaultTrialClaim(managedSettings),
      onSessionUpdated: session => {
        if (session) {
          managedSettings = {
            ...managedSettings,
            principalId: session.principalId,
            activationId: session.activationId,
            keyId: session.keyId,
            planTier: session.planTier
          };
        }
      },
      customSecretStore: store,
      fetchFn
    });

    const result = await subsystem.client.chatCompletion([{ role: 'user', content: 'Hello' }], [], {
      idempotencyKey: 'idem-reconnect-1'
    });

    expect(result.content).toBe('Reconnected cleanly');
    expect(calls.map(c => new URL(c.url).pathname)).toEqual([
      '/v1/chat/completions',
      '/v1/auth/refresh',
      '/v1/trials/register',
      '/v1/chat/completions'
    ]);
    expect(calls[0].idem).toBe('idem-reconnect-1');
    expect(calls[3].idem).toBe('idem-reconnect-1');
    expect(calls[3].auth).toBe('Bearer tok_reconnected');
    expect(adapter.getSecret('refresh-tok')).toBe('ref_reconnected');
    expect(subsystem.usageService.getUsageSnapshot()?.remainingMicrocredits).toBe(7_500_000);
  });

  it('auto-reconnects Device A trial even when synced data.json was clobbered to pro by Device B (H1 regression)', async () => {
    const store = createMemoryStore();
    const adapter = new SecretStorageAdapter(undefined, 'staging', store);
    const keyMaterial = await new DeviceKeyManager(adapter).ensureKeyPair();
    // Device A holds Trial JWTs locally while synced data.json says planTier: 'pro' from Device B
    adapter.setSecret('access-tok', makeFakeJwt('trial_device_a'));
    adapter.setSecret('refresh-tok', makeFakeJwt('trial_device_a'));

    const syncedSettings: ManagedAgentSettings = {
      principalId: 'paid_device_b',
      planTier: 'pro',
      licenseKeyMasked: 'fcr_live_****1234',
      trialPrincipalId: 'trial_device_a',
      trialKeyId: keyMaterial.keyId
    };

    const paths: string[] = [];
    const fetchFn: FetchLike = async url => {
      const urlStr = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      const pathname = new URL(urlStr).pathname;
      paths.push(pathname);
      if (pathname === '/v1/account/usage' && paths.length === 1) {
        return jsonResponse(401, {
          error: { code: 'authentication_required', message: 'Expired' }
        });
      }
      if (pathname === '/v1/auth/refresh') {
        return jsonResponse(401, {
          error: { code: 'authentication_required', message: 'Expired' }
        });
      }
      if (pathname === '/v1/trials/register') {
        return jsonResponse(
          200,
          makeTrialRegisterPayload('trial_device_a', keyMaterial.keyId, 6_000_000)
        );
      }
      return jsonResponse(
        200,
        makeTrialRegisterPayload('trial_device_a', keyMaterial.keyId, 6_000_000).usage
      );
    };

    const subsystem = createManagedAgentSubsystem({
      getGatewayUrl: () => 'https://staging-gateway.full-calendar-remastered.in',
      getSessionHint: () => syncedSettings,
      getVaultTrialClaim: () => getVaultTrialClaim(syncedSettings),
      customSecretStore: store,
      fetchFn
    });

    // Local session kind MUST read 'trial' from local JWT, NOT 'pro' from synced data.json
    expect(subsystem.activationService.getLocalSessionKind()).toBe('trial');

    const snapshot = await subsystem.usageService.refreshUsage();
    expect(snapshot.principalId).toBe('trial_device_a');
    expect(snapshot.remainingMicrocredits).toBe(6_000_000);
    expect(paths).toContain('/v1/trials/register');
  });

  it('reconnects Device A via refreshUsage when local tokens are cleared and synced data.json says pro (Round 2 H1 regression)', async () => {
    const store = createMemoryStore();
    const adapter = new SecretStorageAdapter(undefined, 'staging', store);
    const keyMaterial = await new DeviceKeyManager(adapter).ensureKeyPair();
    // Tokens cleared on Device A, while Device B synced planTier: 'pro' in data.json
    const syncedSettings: ManagedAgentSettings = {
      principalId: 'paid_device_b',
      planTier: 'pro',
      trialPrincipalId: 'trial_device_a',
      trialKeyId: keyMaterial.keyId
    };

    const subsystem = createManagedAgentSubsystem({
      getGatewayUrl: () => 'https://staging-gateway.full-calendar-remastered.in',
      getSessionHint: () => syncedSettings,
      getVaultTrialClaim: () => getVaultTrialClaim(syncedSettings),
      customSecretStore: store,
      fetchFn: async url => {
        const pathname = new URL(toUrlString(url)).pathname;
        if (pathname === '/v1/trials/register') {
          return jsonResponse(
            200,
            makeTrialRegisterPayload('trial_device_a', keyMaterial.keyId, 5_500_000)
          );
        }
        return jsonResponse(
          200,
          makeTrialRegisterPayload('trial_device_a', keyMaterial.keyId, 5_500_000).usage
        );
      }
    });

    expect(subsystem.accountService.canReconnectTrialOnThisDevice()).toBe(true);
    const snapshot = await subsystem.usageService.refreshUsage();
    expect(snapshot.principalId).toBe('trial_device_a');
    expect(snapshot.remainingMicrocredits).toBe(5_500_000);
  });

  it('detects cross-device trial on COLD START synchronously even when Device B already has a different stored keypair (C1 regression)', async () => {
    const store = createMemoryStore();
    const adapter = new SecretStorageAdapter(undefined, 'staging', store);
    // Device B previously generated keyB (e.g. from a deactivated Pro session)
    await new DeviceKeyManager(adapter).ensureKeyPair();

    // Fresh subsystem instance simulates cold Obsidian boot (DeviceKeyManager.cached === null)
    let fetchCalled = false;
    const subsystem = createManagedAgentSubsystem({
      getGatewayUrl: () => 'https://staging-gateway.full-calendar-remastered.in',
      getVaultTrialClaim: () => ({
        principalId: 'trial_device_a',
        keyId: 'key_device_a'
      }),
      customSecretStore: store,
      fetchFn: async () => {
        fetchCalled = true;
        return jsonResponse(201, {});
      }
    });

    // Must immediately return true synchronously on cold start without calling ensureKeyPair()
    expect(subsystem.accountService.isTrialClaimedOnAnotherDevice()).toBe(true);
    expect(subsystem.accountService.canReconnectTrialOnThisDevice()).toBe(false);

    await expect(subsystem.accountService.startAnonymousTrial()).rejects.toMatchObject({
      code: 'trial_registration_blocked',
      status: 403
    });
    expect(fetchCalled).toBe(false);
  });

  it('fails closed when claim.keyId is missing in synced data.json (C2 Path B regression)', async () => {
    const store = createMemoryStore();
    const adapter = new SecretStorageAdapter(undefined, 'staging', store);
    await new DeviceKeyManager(adapter).ensureKeyPair();

    let fetchCalled = false;
    const subsystem = createManagedAgentSubsystem({
      getGatewayUrl: () => 'https://staging-gateway.full-calendar-remastered.in',
      getVaultTrialClaim: () => ({ principalId: 'trial_device_a' }), // missing keyId
      customSecretStore: store,
      fetchFn: async () => {
        fetchCalled = true;
        return jsonResponse(201, {});
      }
    });

    expect(subsystem.accountService.isTrialClaimedOnAnotherDevice()).toBe(true);
    await expect(subsystem.accountService.startAnonymousTrial()).rejects.toMatchObject({
      code: 'trial_registration_blocked',
      status: 403
    });
    expect(fetchCalled).toBe(false);
  });

  it('never calls /v1/trials/register during auto-reconnect if claim.keyId is absent, and rejects mismatched principal_id or 201 (C2 Path A regression)', async () => {
    const store = createMemoryStore();
    const adapter = new SecretStorageAdapter(undefined, 'staging', store);
    const keyMaterial = await new DeviceKeyManager(adapter).ensureKeyPair();
    adapter.setSecret('access-tok', makeFakeJwt('trial_existing_123'));
    adapter.setSecret('refresh-tok', makeFakeJwt('trial_existing_123'));

    // Case 1: claim missing -> must NOT call /v1/trials/register at all
    const pathsNoClaim: string[] = [];
    const subNoClaim = createManagedAgentSubsystem({
      getGatewayUrl: () => 'https://staging-gateway.full-calendar-remastered.in',
      getSessionHint: () => ({ planTier: 'trial' }),
      getVaultTrialClaim: () => null,
      customSecretStore: store,
      fetchFn: async url => {
        pathsNoClaim.push(new URL(toUrlString(url)).pathname);
        return jsonResponse(401, {
          error: { code: 'authentication_required', message: 'Expired' }
        });
      }
    });
    await expect(subNoClaim.usageService.refreshUsage()).rejects.toMatchObject({
      code: 'authentication_required'
    });
    expect(pathsNoClaim).not.toContain('/v1/trials/register');

    // Case 2: server returns HTTP 200 with a DIFFERENT principal_id -> rejected & tokens cleared
    adapter.setSecret('access-tok', makeFakeJwt('trial_existing_123'));
    adapter.setSecret('refresh-tok', makeFakeJwt('trial_existing_123'));
    const subMismatch = createManagedAgentSubsystem({
      getGatewayUrl: () => 'https://staging-gateway.full-calendar-remastered.in',
      getVaultTrialClaim: () => ({ principalId: 'trial_existing_123', keyId: keyMaterial.keyId }),
      customSecretStore: store,
      fetchFn: async url => {
        const pathname = new URL(toUrlString(url)).pathname;
        if (pathname === '/v1/trials/register') {
          return jsonResponse(
            200,
            makeTrialRegisterPayload('trial_wrong_other', keyMaterial.keyId)
          );
        }
        return jsonResponse(401, {
          error: { code: 'authentication_required', message: 'Expired' }
        });
      }
    });
    await expect(subMismatch.usageService.refreshUsage()).rejects.toMatchObject({
      code: 'authentication_required'
    });
    expect(adapter.getSecret('access-tok')).toBeNull();
    expect(adapter.getSecret('refresh-tok')).toBeNull();
  });

  it('preserves local tokens on transient 503 during reconnect, but clears zombie access-tok when refresh-tok is missing (H2 & M1 regression)', async () => {
    const store = createMemoryStore();
    const adapter = new SecretStorageAdapter(undefined, 'staging', store);
    const keyMaterial = await new DeviceKeyManager(adapter).ensureKeyPair();
    adapter.setSecret('access-tok', makeFakeJwt('trial_existing_123'));
    adapter.setSecret('refresh-tok', makeFakeJwt('trial_existing_123'));

    // Transient 503 during reconnect must NOT wipe local tokens
    const sub503 = createManagedAgentSubsystem({
      getGatewayUrl: () => 'https://staging-gateway.full-calendar-remastered.in',
      getVaultTrialClaim: () => ({ principalId: 'trial_existing_123', keyId: keyMaterial.keyId }),
      customSecretStore: store,
      fetchFn: async url => {
        const pathname = new URL(toUrlString(url)).pathname;
        if (pathname === '/v1/trials/register') {
          return jsonResponse(503, {
            error: { code: 'provider_unavailable', message: 'Maintenance' }
          });
        }
        return jsonResponse(401, {
          error: { code: 'authentication_required', message: 'Expired' }
        });
      }
    });
    await expect(sub503.usageService.refreshUsage()).rejects.toMatchObject({
      code: 'provider_unavailable',
      status: 503
    });
    expect(adapter.getSecret('refresh-tok')).not.toBeNull();

    // Missing refresh-tok with stale access-tok on paid session must clear access-tok (no zombie session)
    adapter.setSecret('access-tok', makeFakeJwt('paid_123'));
    adapter.setSecret('refresh-tok', '');
    const subZombie = createManagedAgentSubsystem({
      getGatewayUrl: () => 'https://staging-gateway.full-calendar-remastered.in',
      getSessionHint: () => ({ principalId: 'paid_123', planTier: 'pro' }),
      customSecretStore: store,
      fetchFn: async () =>
        jsonResponse(401, { error: { code: 'authentication_required', message: 'Expired' } })
    });
    await expect(subZombie.usageService.refreshUsage()).rejects.toMatchObject({
      code: 'authentication_required'
    });
    expect(adapter.getSecret('access-tok')).toBeNull();
    expect(subZombie.activationService.hasActiveSession()).toBe(false);
  });

  it('does not call /v1/trials/register when a paid license refresh token fails with 401', async () => {
    const store = createMemoryStore();
    const adapter = new SecretStorageAdapter(undefined, 'staging', store);
    await new DeviceKeyManager(adapter).ensureKeyPair();
    adapter.setSecret('access-tok', makeFakeJwt('paid_123'));
    adapter.setSecret('refresh-tok', makeFakeJwt('paid_123'));

    const paths: string[] = [];
    const subsystem = createManagedAgentSubsystem({
      getGatewayUrl: () => 'https://staging-gateway.full-calendar-remastered.in',
      getSessionHint: () => ({ principalId: 'paid_123', planTier: 'pro' }),
      customSecretStore: store,
      fetchFn: async url => {
        paths.push(new URL(toUrlString(url)).pathname);
        return jsonResponse(401, {
          error: { code: 'authentication_required', message: 'Revoked' }
        });
      }
    });

    expect(subsystem.activationService.getLocalSessionKind()).toBe('paid');
    await expect(subsystem.usageService.refreshUsage()).rejects.toMatchObject({
      code: 'authentication_required'
    });
    expect(paths).not.toContain('/v1/trials/register');
    expect(adapter.getSecret('access-tok')).toBeNull();
    expect(adapter.getSecret('refresh-tok')).toBeNull();
  });

  it('blocks duplicate trial registration on a synced vault opened on a fresh device (including legacy v0.13.8 settings)', async () => {
    const store = createMemoryStore();
    let fetchCalled = false;
    const legacySettings: ManagedAgentSettings = {
      principalId: 'trial_device_a',
      activationId: 'act_a',
      keyId: 'key_device_a',
      planTier: 'trial',
      onboardingAcknowledged: true
    };

    const subsystem = createManagedAgentSubsystem({
      getGatewayUrl: () => 'https://staging-gateway.full-calendar-remastered.in',
      getSessionHint: () => legacySettings,
      getVaultTrialClaim: () => getVaultTrialClaim(legacySettings),
      customSecretStore: store,
      fetchFn: async () => {
        fetchCalled = true;
        return jsonResponse(201, {});
      }
    });

    expect(subsystem.activationService.hasActiveSession()).toBe(false);
    expect(subsystem.accountService.isTrialClaimedOnAnotherDevice()).toBe(true);
    expect(subsystem.accountService.canReconnectTrialOnThisDevice()).toBe(false);

    let caught: unknown;
    try {
      await subsystem.accountService.startAnonymousTrial();
    } catch (err) {
      caught = err;
    }

    expect(isNormalizedAgentError(caught)).toBe(true);
    if (isNormalizedAgentError(caught)) {
      expect(caught.code).toBe('trial_registration_blocked');
      expect(caught.status).toBe(403);
    }
    expect(fetchCalled).toBe(false);
    expect(store.raw.size).toBe(0);
  });

  it('allows same-device trial reconnect when tokens were cleared but the original ECDSA keypair remains', async () => {
    const store = createMemoryStore();
    const adapter = new SecretStorageAdapter(undefined, 'staging', store);
    const keyMaterial = await new DeviceKeyManager(adapter).ensureKeyPair();

    const subsystem = createManagedAgentSubsystem({
      getGatewayUrl: () => 'https://staging-gateway.full-calendar-remastered.in',
      getVaultTrialClaim: () => ({
        principalId: 'trial_same_device',
        keyId: keyMaterial.keyId
      }),
      customSecretStore: store,
      fetchFn: async () =>
        jsonResponse(
          200,
          makeTrialRegisterPayload('trial_same_device', keyMaterial.keyId, 4_000_000)
        )
    });

    expect(subsystem.accountService.isTrialClaimedOnAnotherDevice()).toBe(false);
    expect(subsystem.accountService.canReconnectTrialOnThisDevice()).toBe(true);

    const outcome = await subsystem.accountService.startAnonymousTrial();
    expect(outcome.status).toBe('active');
    if (outcome.status === 'active') {
      expect(outcome.session.principalId).toBe('trial_same_device');
      expect(outcome.usage.remainingMicrocredits).toBe(4_000_000);
    }
  });

  it('extracts sticky trial claim even after upgrading to a paid plan', () => {
    expect(
      getVaultTrialClaim({
        principalId: 'paid_999',
        planTier: 'pro',
        trialPrincipalId: 'trial_original',
        trialKeyId: 'key_orig'
      })
    ).toEqual({
      principalId: 'trial_original',
      keyId: 'key_orig'
    });

    expect(
      getVaultTrialClaim({
        principalId: 'paid_999',
        planTier: 'pro'
      })
    ).toBeNull();
  });
});

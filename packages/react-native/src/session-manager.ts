import type { ResolvedConfig } from './config';
import { OnusSyncError } from './errors';
import type { HttpTransport } from './http';
import {
  parseAuthChallenge,
  parseInstallation,
  parseInstallationChallenge,
  parseSession,
  type IssuedSession,
} from './api/schemas';
import type { DeviceSecurity, InstallationInfo } from './security/device-security';
import { SDK_VERSION } from './version';

// Owns the device identity and the session lifecycle:
//   register (once) -> authenticate (device-key proof) -> refresh (rotating) -> re-authenticate.
// All secrets live behind DeviceSecurity: the private key never leaves the Keystore, and tokens
// are stored only in Keystore-encrypted storage.

const INSTALLATION_CONTEXT = 'onussync.mobile.installation.v1';
const AUTHENTICATION_CONTEXT = 'onussync.mobile.authentication.v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_TEXT = /^[A-Za-z0-9 ._:+()/-]{1,64}$/;
const REFRESH_SKEW_MS = 30_000;

interface StoredDevice {
  deviceId: string;
  keyFingerprint: string;
  baseUrl: string;
  registeredAt: number;
}

type StoredSession = Omit<IssuedSession, 'refreshOperationId'> & { refreshOperationId?: string };

export interface SessionEvents {
  deviceRegistered(info: { deviceId: string; integrityStatus: string }): void;
  sessionStarted(info: { sessionId: string }): void;
  sessionRefreshed(info: { sessionId: string }): void;
  /** The server rejected this device; the SDK stops until `resetDevice()`. */
  deviceInvalid(error: OnusSyncError): void;
  storageProblem(error: OnusSyncError): void;
}

export class SessionManager {
  private device: StoredDevice | null = null;
  private session: StoredSession | null = null;
  private loaded = false;
  private deviceError: OnusSyncError | null = null;
  private installation: InstallationInfo | null = null;
  private readonly flights = new Map<string, Promise<unknown>>();

  private readonly keyAlias: string;
  private readonly deviceStorageName: string;
  private readonly sessionStorageName: string;
  private readonly conversationCreateStorageName: string;

  constructor(
    private readonly config: ResolvedConfig,
    private readonly transport: HttpTransport,
    private readonly security: DeviceSecurity,
    private readonly events: SessionEvents,
    private readonly now: () => number = Date.now,
  ) {
    // Namespaced per app so two OnusSync apps in one process never share keys or tokens.
    const namespace = `onussync.${config.publicAppId}`;
    this.keyAlias = `${namespace}.device-key`;
    this.deviceStorageName = `${namespace}.device`;
    this.sessionStorageName = `${namespace}.session`;
    this.conversationCreateStorageName = `${namespace}.conversation-create`;
  }

  get deviceRegistered(): boolean {
    return this.device !== null;
  }

  get hasSession(): boolean {
    return this.session !== null;
  }

  get sessionId(): string | null {
    return this.session?.sessionId ?? null;
  }

  // ---- Loading ---------------------------------------------------------------------------------

  async load(): Promise<void> {
    if (this.loaded) return;

    await this.singleFlight('load', async () => {
      if (this.loaded) return;

      const device = parseStoredDevice(await this.security.secureGet(this.deviceStorageName));

      if (device && device.baseUrl === this.config.baseUrl) {
        // The registration is only valid while the same Keystore key still exists. If the key was
        // lost (cleared app data restores nothing; a factory reset), the device must re-register.
        const key = await this.security.getOrCreateKey(this.keyAlias);

        if (key.fingerprint === device.keyFingerprint) {
          this.device = device;
          this.session = parseStoredSession(await this.security.secureGet(this.sessionStorageName));
        }
      }

      if (!this.device) {
        await this.security.secureDelete(this.deviceStorageName);
        await this.security.secureDelete(this.sessionStorageName);
      }

      this.loaded = true;
    });
  }

  // ---- Access tokens ---------------------------------------------------------------------------

  /**
   * Return a usable access token, registering, authenticating, or refreshing as required.
   * Concurrent callers share one operation. `rejected` is a token the server just refused: if the
   * stored token already differs, another caller refreshed and that newer token is returned.
   */
  getAccessToken(rejected?: string): Promise<string> {
    return this.singleFlight('session', async () => {
      await this.load();

      if (this.deviceError) throw this.deviceError;

      if (!this.device) await this.register();

      const current = this.session;

      if (current && current.accessToken !== rejected && current.accessTokenExpiresAt - REFRESH_SKEW_MS > this.now()) {
        return current.accessToken;
      }

      if (current && current.refreshTokenExpiresAt > this.now()) {
        try {
          return (await this.refresh(current)).accessToken;
        } catch (error) {
          // Only a definitive "this refresh token is dead" falls back to device authentication.
          // Network trouble keeps the stored session so the next attempt can refresh normally.
          if (!(error instanceof OnusSyncError) || error.code !== 'SESSION_EXPIRED') throw error;
          await this.discardSession();
        }
      }

      return (await this.authenticate()).accessToken;
    });
  }

  // ---- Local state changes ---------------------------------------------------------------------

  /** Forget the local session (tokens). The device stays registered. */
  async discardSession(): Promise<void> {
    this.session = null;
    await this.safely(() => this.security.secureDelete(this.sessionStorageName));
  }

  /** Forget everything: tokens, registration, and the Keystore key. The server record is untouched. */
  async resetDevice(): Promise<void> {
    await this.singleFlight('reset', async () => {
      this.session = null;
      this.device = null;
      this.deviceError = null;
      this.installation = null;
      this.loaded = true;
      await this.security.secureDelete(this.sessionStorageName);
      await this.security.secureDelete(this.deviceStorageName);
      await this.security.deleteKey(this.keyAlias);
    });
  }

  /** Generate a fresh random identifier (idempotency keys). */
  async randomId(): Promise<string> {
    return this.security.randomHex(16);
  }

  /** Persist one pending create key so an ambiguous response can be retried after restart. */
  async getOrCreateConversationCreateKey(): Promise<string> {
    return this.singleFlight('conversation-create-key', async () => {
      await this.load();
      const current = await this.security.secureGet(this.conversationCreateStorageName);
      if (current && /^m_[0-9a-f]{32}$/.test(current)) return current;

      const key = `m_${await this.randomId()}`;
      try {
        await this.security.secureSet(this.conversationCreateStorageName, key);
      } catch (cause) {
        throw new OnusSyncError('STORAGE_ERROR', 'Could not safely persist the conversation creation key.', { cause });
      }
      return key;
    });
  }

  async clearConversationCreateKey(): Promise<void> {
    try {
      await this.security.secureDelete(this.conversationCreateStorageName);
    } catch (cause) {
      throw new OnusSyncError('STORAGE_ERROR', 'Could not clear the completed conversation creation key.', { cause });
    }
  }

  // ---- Registration (Mobile 05) ----------------------------------------------------------------

  private async register(): Promise<void> {
    const key = await this.security.getOrCreateKey(this.keyAlias);
    const installation = await this.installationInfo();
    const { publicAppId } = this.config;

    const challenge = await this.transport.request({
      method: 'POST',
      path: '/installations/challenges',
      body: { publicAppId, packageName: installation.packageName, publicKey: key.publicKey, publicKeyAlgorithm: 'ecdsa-p256' },
      retry: 'safe',
      parse: parseInstallationChallenge,
    });

    // Never sign text the server merely asks for: it must be exactly the registration message for
    // this app, this package, and this key. This keeps the device key from becoming a signing oracle.
    assertSigningMessage(challenge.signingMessage, [
      INSTALLATION_CONTEXT,
      challenge.challengeId,
      publicAppId,
      installation.packageName,
      key.fingerprint,
      challenge.challenge,
    ]);

    const integrityToken = await this.obtainIntegrityToken(challenge.signingMessage, challenge.integrityRequired);
    const signature = await this.security.sign(this.keyAlias, challenge.signingMessage);

    const registered = await this.transport.request({
      method: 'POST',
      path: '/installations',
      body: {
        publicAppId,
        challengeId: challenge.challengeId,
        challenge: challenge.challenge,
        signature,
        integrityToken,
        installation: installationMetadata(installation),
      },
      retry: 'none',
      parse: parseInstallation,
    });

    const device: StoredDevice = {
      deviceId: registered.deviceId,
      keyFingerprint: key.fingerprint,
      baseUrl: this.config.baseUrl,
      registeredAt: this.now(),
    };

    await this.persist(this.deviceStorageName, JSON.stringify(device));
    this.device = device;
    this.events.deviceRegistered({ deviceId: device.deviceId, integrityStatus: registered.integrityStatus });
  }

  /**
   * Play Integrity is never bypassed or faked. When the server requires it and it cannot be
   * obtained, registration fails. When it is optional, a failure to obtain a token only means
   * registering without one (the server then decides whether that is acceptable).
   */
  private async obtainIntegrityToken(message: string, required: boolean): Promise<string | null> {
    const project = this.config.playIntegrityCloudProjectNumber;

    if (!project) {
      if (required) {
        throw new OnusSyncError(
          'ATTESTATION_REQUIRED',
          'This app requires Play Integrity. Set playIntegrityCloudProjectNumber in the SDK configuration.',
        );
      }
      return null;
    }

    try {
      return await this.security.requestIntegrityToken(message, project);
    } catch (error) {
      if (required) throw error;
      return null;
    }
  }

  // ---- Authentication (Mobile 06) --------------------------------------------------------------

  private async authenticate(): Promise<StoredSession> {
    const device = this.requireDevice();
    const installation = await this.installationInfo();
    const { publicAppId } = this.config;

    try {
      const challenge = await this.transport.request({
        method: 'POST',
        path: '/auth/challenges',
        body: { publicAppId, deviceId: device.deviceId },
        retry: 'safe',
        parse: parseAuthChallenge,
      });

      assertSigningMessage(challenge.signingMessage, [
        AUTHENTICATION_CONTEXT,
        challenge.challengeId,
        publicAppId,
        installation.packageName,
        device.deviceId,
        device.keyFingerprint,
        challenge.challenge,
      ]);

      const signature = await this.security.sign(this.keyAlias, challenge.signingMessage);
      const issued = await this.transport.request({
        method: 'POST',
        path: '/auth/sessions',
        body: { publicAppId, deviceId: device.deviceId, challengeId: challenge.challengeId, challenge: challenge.challenge, signature },
        retry: 'none',
        parse: parseSession,
      });

      await this.storeSession(issued);
      this.events.sessionStarted({ sessionId: issued.sessionId });
      return issued;
    } catch (error) {
      throw this.noteDeviceRejection(error);
    }
  }

  private async refresh(current: StoredSession): Promise<StoredSession> {
    try {
      const operationId = current.refreshOperationId ?? formatUuid(await this.security.randomHex(16));
      const pending = { ...current, refreshOperationId: operationId };
      this.session = pending;
      if (current.refreshOperationId === undefined) {
        const persisted = await this.persist(this.sessionStorageName, JSON.stringify(pending));
        if (!persisted) {
          throw new OnusSyncError('STORAGE_ERROR', 'Could not safely persist the refresh operation ID.', { retryable: true });
        }
      }

      // Retried never: the server rotates the refresh token, so a blind repeat after an ambiguous
      // failure must reuse this generation's operation ID so the server can return the same pair.
      const issued = await this.transport.request({
        method: 'POST',
        path: '/auth/sessions/refresh',
        body: { publicAppId: this.config.publicAppId, refreshToken: current.refreshToken },
        headers: { 'X-Refresh-Operation-Id': operationId },
        retry: 'none',
        parse: parseSession,
      });

      // Persist the rotated pair before anything else can use it.
      await this.storeSession(issued);
      this.events.sessionRefreshed({ sessionId: issued.sessionId });
      return issued;
    } catch (error) {
      throw this.noteDeviceRejection(error);
    }
  }

  /** A server verdict that the device itself is no longer accepted is sticky until `resetDevice()`. */
  private noteDeviceRejection(error: unknown): unknown {
    if (error instanceof OnusSyncError && (error.code === 'DEVICE_REVOKED' || error.code === 'DEVICE_NOT_AUTHORIZED')) {
      this.deviceError = error;
      this.session = null;
      void this.safely(() => this.security.secureDelete(this.sessionStorageName));
      this.events.deviceInvalid(error);
    }

    return error;
  }

  // ---- Helpers ---------------------------------------------------------------------------------

  private requireDevice(): StoredDevice {
    if (!this.device) throw new OnusSyncError('NOT_INITIALIZED', 'The device is not registered.');
    return this.device;
  }

  private async installationInfo(): Promise<InstallationInfo> {
    this.installation ??= await this.security.getInstallationInfo();
    return this.installation;
  }

  private async storeSession(issued: IssuedSession): Promise<void> {
    this.session = issued;
    const persisted = await this.persist(this.sessionStorageName, JSON.stringify(issued));

    // A refresh has already retired the previous refresh token on the server. If persisting its
    // replacement fails, remove the old blob so a process restart authenticates with the device
    // key instead of replaying that retired token and triggering refresh-reuse revocation.
    if (!persisted) {
      await this.safely(() => this.security.secureDelete(this.sessionStorageName));
    }
  }

  /**
   * Persist, and fail loudly for registration state. For rotated sessions the in-memory copy is
   * still correct, so a write failure is reported rather than discarding a working session.
   */
  private async persist(name: string, value: string): Promise<boolean> {
    try {
      await this.security.secureSet(name, value);
      return true;
    } catch (error) {
      if (name === this.deviceStorageName) throw error;
      this.events.storageProblem(error instanceof OnusSyncError ? error : new OnusSyncError('STORAGE_ERROR', 'Secure storage write failed.', { cause: error }));
      return false;
    }
  }

  private async safely(operation: () => Promise<unknown>): Promise<void> {
    try {
      await operation();
    } catch (error) {
      this.events.storageProblem(error instanceof OnusSyncError ? error : new OnusSyncError('STORAGE_ERROR', 'Secure storage operation failed.', { cause: error }));
    }
  }

  private singleFlight<T>(name: string, operation: () => Promise<T>): Promise<T> {
    const existing = this.flights.get(name) as Promise<T> | undefined;
    if (existing) return existing;

    const flight = operation().finally(() => this.flights.delete(name));
    this.flights.set(name, flight);
    return flight;
  }
}

/** Reject any server-provided signing message that is not exactly the expected, app-bound text. */
export function assertSigningMessage(message: string, expectedLines: readonly string[]): void {
  const lines = message.split('\n');

  if (lines.length !== expectedLines.length || lines.some((line, index) => line !== expectedLines[index])) {
    throw new OnusSyncError('SIGNING_REFUSED', 'The server challenge did not match this app and device; refusing to sign it.');
  }
}

function installationMetadata(info: InstallationInfo): Record<string, string | number> {
  const metadata: Record<string, string | number> = { sdkVersion: SDK_VERSION };
  const text = { appVersionName: info.appVersionName, manufacturer: info.manufacturer, model: info.model };

  for (const [key, value] of Object.entries(text)) {
    if (typeof value === 'string' && SAFE_TEXT.test(value)) metadata[key] = value;
  }

  if (Number.isInteger(info.appVersionCode) && info.appVersionCode! >= 1 && info.appVersionCode! <= 2_147_483_647) {
    metadata.appVersionCode = info.appVersionCode!;
  }

  if (Number.isInteger(info.androidSdkInt) && info.androidSdkInt! >= 1 && info.androidSdkInt! <= 100) {
    metadata.androidSdkInt = info.androidSdkInt!;
  }

  return metadata;
}

function parseJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseStoredDevice(raw: string | null): StoredDevice | null {
  const value = parseJson(raw);

  if (
    !value ||
    typeof value.deviceId !== 'string' || !UUID.test(value.deviceId) ||
    typeof value.keyFingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(value.keyFingerprint) ||
    typeof value.baseUrl !== 'string' ||
    typeof value.registeredAt !== 'number'
  ) {
    return null;
  }

  return { deviceId: value.deviceId, keyFingerprint: value.keyFingerprint, baseUrl: value.baseUrl, registeredAt: value.registeredAt };
}

function parseStoredSession(raw: string | null): StoredSession | null {
  const value = parseJson(raw);

  if (
    !value ||
    typeof value.sessionId !== 'string' || !UUID.test(value.sessionId) ||
    typeof value.accessToken !== 'string' || !/^oma_[A-Za-z0-9_-]{43}$/.test(value.accessToken) ||
    typeof value.refreshToken !== 'string' || !/^omr_[A-Za-z0-9_-]{43}$/.test(value.refreshToken) ||
    typeof value.accessTokenExpiresAt !== 'number' || typeof value.refreshTokenExpiresAt !== 'number'
  ) {
    return null;
  }

  return {
    sessionId: value.sessionId,
    accessToken: value.accessToken,
    refreshToken: value.refreshToken,
    accessTokenExpiresAt: value.accessTokenExpiresAt,
    refreshTokenExpiresAt: value.refreshTokenExpiresAt,
    ...(typeof value.refreshOperationId === 'string' && UUID.test(value.refreshOperationId)
      ? { refreshOperationId: value.refreshOperationId }
      : {}),
  };
}

function formatUuid(hex: string): string {
  const value = hex.toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(value)) {
    throw new OnusSyncError('STORAGE_ERROR', 'Secure random generation failed.');
  }
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}


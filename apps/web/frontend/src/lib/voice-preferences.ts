import { useCallback, useEffect, useRef, useState } from 'react';

export type VoiceLanguage = 'zh' | 'en' | 'auto';

export interface VoiceOverlayPosition {
  x: number;
  y: number;
}

export interface VoicePreferences {
  accountId: string;
  token: string;
  language: VoiceLanguage;
  enabled: boolean;
  lastTestPassed: boolean;
  overlayPosition?: VoiceOverlayPosition;
}

export const DEFAULT_VOICE_PREFERENCES: VoicePreferences = {
  accountId: '',
  token: '',
  language: 'zh',
  enabled: false,
  lastTestPassed: false,
};

export const VOICE_ACCOUNT_ID_FORMAT_MESSAGE =
  'Account ID 应为 32 位十六进制字符，请检查是否复制完整';
export const VOICE_TOKEN_FORMAT_MESSAGE =
  'API Token 包含空白字符或长度异常，请重新复制';

/** Credentials never need whitespace; remove pasted line breaks and spaces. */
export function normalizeVoiceCredential(value: string): string {
  return value.trim().replace(/\s+/g, '');
}

export function normalizeVoiceAccountId(value: string): string {
  return normalizeVoiceCredential(value).toLowerCase();
}

export type VoiceCredentialValidation =
  | { valid: true; accountId: string; token: string }
  | { valid: false; message: string };

/** Validate the canonical credential shape before any Worker request is made. */
export function validateVoiceCredentialFormat(
  accountId: string,
  token: string,
): VoiceCredentialValidation {
  const normalizedAccountId = normalizeVoiceAccountId(accountId);
  const normalizedToken = normalizeVoiceCredential(token);
  if (/\s/.test(accountId) || !/^[0-9a-f]{32}$/.test(normalizedAccountId)) {
    return { valid: false, message: VOICE_ACCOUNT_ID_FORMAT_MESSAGE };
  }
  if (/\s/.test(token) || normalizedToken.length < 20) {
    return { valid: false, message: VOICE_TOKEN_FORMAT_MESSAGE };
  }
  return { valid: true, accountId: normalizedAccountId, token: normalizedToken };
}

/** Versioned so a future preference shape can be migrated without guessing. */
const STORAGE_KEY = 'sandbox-console-voice-preferences-v1';
export const VOICE_PREFERENCES_CHANGE_EVENT = 'sandbox-console-voice-preferences-change';

function resolveStorage(storage?: Storage): Storage | null {
  if (storage !== undefined) {
    return storage;
  }
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isVoiceLanguage(value: unknown): value is VoiceLanguage {
  return value === 'zh' || value === 'en' || value === 'auto';
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function readPosition(value: unknown): VoiceOverlayPosition | undefined {
  if (value === null || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  return typeof record.x === 'number' && Number.isFinite(record.x) &&
      typeof record.y === 'number' && Number.isFinite(record.y)
    ? { x: record.x, y: record.y }
    : undefined;
}

function parsePreferences(value: unknown): VoicePreferences {
  if (value === null || typeof value !== 'object') {
    return { ...DEFAULT_VOICE_PREFERENCES };
  }
  const record = value as Record<string, unknown>;
  return {
    accountId: normalizeVoiceAccountId(readString(record.accountId)),
    token: normalizeVoiceCredential(readString(record.token)),
    language: isVoiceLanguage(record.language) ? record.language : DEFAULT_VOICE_PREFERENCES.language,
    enabled: record.enabled === true,
    lastTestPassed: record.lastTestPassed === true,
    ...(readPosition(record.overlayPosition)
      ? { overlayPosition: readPosition(record.overlayPosition) }
      : {}),
  };
}

export function readVoicePreferences(storage?: Storage): VoicePreferences {
  const store = resolveStorage(storage);
  if (!store) {
    return { ...DEFAULT_VOICE_PREFERENCES };
  }
  try {
    const raw = store.getItem(STORAGE_KEY);
    return raw ? parsePreferences(JSON.parse(raw)) : { ...DEFAULT_VOICE_PREFERENCES };
  } catch {
    return { ...DEFAULT_VOICE_PREFERENCES };
  }
}

export function writeVoicePreferences(preferences: VoicePreferences, storage?: Storage): void {
  const store = resolveStorage(storage);
  if (!store) {
    return;
  }
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(parsePreferences(preferences)));
    if (typeof window !== 'undefined' && store === window.localStorage) {
      window.dispatchEvent(new Event(VOICE_PREFERENCES_CHANGE_EVENT));
    }
  } catch {
    // Storage can be unavailable in private browsing. Keep the in-memory value usable.
  }
}

export type VoicePreferenceKey = keyof VoicePreferences;

export function updateVoicePreferences(
  patch: Partial<VoicePreferences>,
  storage?: Storage,
): VoicePreferences {
  const next = { ...readVoicePreferences(storage), ...patch };
  writeVoicePreferences(next, storage);
  return next;
}

/** React wrapper used by settings and future voice controls. */
export function useVoicePreferences(): {
  preferences: VoicePreferences;
  setPreferences: (next: VoicePreferences) => void;
  updatePreferences: (patch: Partial<VoicePreferences>) => void;
} {
  const [preferences, setPreferencesState] = useState<VoicePreferences>(() => readVoicePreferences());
  const preferencesRef = useRef(preferences);

  const setPreferences = useCallback((next: VoicePreferences) => {
    const normalized = parsePreferences(next);
    preferencesRef.current = normalized;
    writeVoicePreferences(normalized);
    setPreferencesState(normalized);
  }, []);

  const updatePreferences = useCallback((patch: Partial<VoicePreferences>) => {
    const next = { ...preferencesRef.current, ...patch };
    const normalized = parsePreferences(next);
    preferencesRef.current = normalized;
    writeVoicePreferences(normalized);
    setPreferencesState(normalized);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const sync = (): void => {
      const next = readVoicePreferences();
      preferencesRef.current = next;
      setPreferencesState(next);
    };
    window.addEventListener(VOICE_PREFERENCES_CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(VOICE_PREFERENCES_CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  return { preferences, setPreferences, updatePreferences };
}

export { STORAGE_KEY as VOICE_PREFERENCES_STORAGE_KEY };

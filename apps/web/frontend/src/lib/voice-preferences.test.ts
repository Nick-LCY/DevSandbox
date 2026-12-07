import { describe, expect, it } from 'vitest';

import {
  DEFAULT_VOICE_PREFERENCES,
  readVoicePreferences,
  writeVoicePreferences,
  type VoicePreferences,
} from './voice-preferences';

function makeStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}


describe('voice preferences', () => {
  it('round trips versioned preferences through storage', () => {
    const storage = makeStorage();
    const preferences: VoicePreferences = {
      accountId: 'account',
      token: 'secret',
      language: 'en',
      enabled: true,
      lastTestPassed: true,
    };

    writeVoicePreferences(preferences, storage);

    expect(readVoicePreferences(storage)).toEqual(preferences);
  });

  it('round trips the optional overlay position without changing legacy preferences', () => {
    const storage = makeStorage();
    const preferences: VoicePreferences = {
      ...DEFAULT_VOICE_PREFERENCES,
      overlayPosition: { x: 120, y: 48 },
    };

    writeVoicePreferences(preferences, storage);

    expect(readVoicePreferences(storage)).toEqual(preferences);
  });
  it('falls back safely for malformed or invalid data', () => {
    const storage = makeStorage();
    storage.setItem('sandbox-console-voice-preferences-v1', '{not-json');
    expect(readVoicePreferences(storage)).toEqual(DEFAULT_VOICE_PREFERENCES);

    storage.setItem(
      'sandbox-console-voice-preferences-v1',
      JSON.stringify({ accountId: 42, language: 'fr', enabled: 'yes', lastTestPassed: 1 }),
    );
    expect(readVoicePreferences(storage)).toEqual(DEFAULT_VOICE_PREFERENCES);
  });

  it('does not allow an invalid stored language', () => {
    const storage = makeStorage();
    storage.setItem(
      'sandbox-console-voice-preferences-v1',
      JSON.stringify({ accountId: 'id', token: 'token', language: 'invalid' }),
    );

    expect(readVoicePreferences(storage)).toEqual({
      ...DEFAULT_VOICE_PREFERENCES,
      accountId: 'id',
      token: 'token',
    });
  });
});

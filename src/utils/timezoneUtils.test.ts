import {
  WINDOWS_TO_IANA,
  classifyTimezone,
  normalizeTimezone,
  sanitizeTimezoneInput
} from './timezoneUtils';

describe('timezoneUtils', () => {
  describe('sanitizeTimezoneInput', () => {
    it('strips quotes/whitespace and rejects empty, floating, local, or system', () => {
      expect(sanitizeTimezoneInput(null)).toBeNull();
      expect(sanitizeTimezoneInput(undefined)).toBeNull();
      expect(sanitizeTimezoneInput('')).toBeNull();
      expect(sanitizeTimezoneInput('   ')).toBeNull();
      expect(sanitizeTimezoneInput('""')).toBeNull();
      expect(sanitizeTimezoneInput("''")).toBeNull();
      expect(sanitizeTimezoneInput('floating')).toBeNull();
      expect(sanitizeTimezoneInput('"floating"')).toBeNull();
      expect(sanitizeTimezoneInput('LOCAL')).toBeNull();
      expect(sanitizeTimezoneInput('system')).toBeNull();
      expect(sanitizeTimezoneInput('  "Europe/Vienna"  ')).toBe('Europe/Vienna');
    });
  });

  describe('classifyTimezone & normalizeTimezone', () => {
    it('classifies empty, quoted-empty, floating, local, and system as floating', () => {
      for (const input of [
        null,
        undefined,
        '',
        '""',
        'floating',
        '"floating"',
        'local',
        'system'
      ]) {
        expect(classifyTimezone(input)).toEqual({ kind: 'floating' });
        expect(normalizeTimezone(input)).toBe('utc');
      }
    });

    it('classifies explicit UTC variants as utc', () => {
      for (const input of [
        'UTC',
        'utc',
        'Z',
        '"UTC"',
        'UTC+0',
        'UTC-0',
        '(UTC+00:00) Coordinated'
      ]) {
        expect(classifyTimezone(input)).toMatchObject({ kind: 'utc', tzid: 'UTC' });
        expect(normalizeTimezone(input)).toBe('utc');
      }
    });

    it('maps Windows timezone IDs (including UTC-offset IDs) to real IANA zones', () => {
      expect(classifyTimezone('W. Europe Standard Time')).toMatchObject({
        kind: 'iana',
        tzid: 'Europe/Berlin'
      });
      expect(classifyTimezone('Egypt Standard Time')).toMatchObject({
        kind: 'iana',
        tzid: 'Africa/Cairo'
      });
      expect(classifyTimezone('UTC-11')).toMatchObject({
        kind: 'iana',
        tzid: 'Etc/GMT+11'
      });
      expect(classifyTimezone('UTC+12')).toMatchObject({
        kind: 'iana',
        tzid: 'Etc/GMT-12'
      });
      expect(normalizeTimezone('W. Europe Standard Time')).toBe('Europe/Berlin');
    });

    it('preserves valid IANA zones', () => {
      expect(classifyTimezone('America/Sao_Paulo')).toMatchObject({
        kind: 'iana',
        tzid: 'America/Sao_Paulo'
      });
      expect(normalizeTimezone('America/Sao_Paulo')).toBe('America/Sao_Paulo');
    });

    it('classifies fixed offsets and Outlook display-name offset prefixes as fixed', () => {
      expect(classifyTimezone('UTC+2')).toMatchObject({
        kind: 'fixed',
        tzid: 'UTC+2',
        offsetMinutes: 120
      });
      expect(classifyTimezone('(UTC+01:00) Amsterdam, Berlin, Bern, Rome')).toMatchObject({
        kind: 'fixed',
        tzid: 'UTC+1',
        offsetMinutes: 60
      });
      expect(classifyTimezone('(UTC-05:30) Custom')).toMatchObject({
        kind: 'fixed',
        tzid: 'UTC-5:30',
        offsetMinutes: -330
      });
    });

    it('classifies unknown non-offset names as invalid and returns sanitized raw on normalize', () => {
      expect(classifyTimezone('Not/AZone')).toEqual({ kind: 'invalid', raw: 'Not/AZone' });
      expect(classifyTimezone('Customized Time Zone')).toEqual({
        kind: 'invalid',
        raw: 'Customized Time Zone'
      });
      expect(normalizeTimezone('Customized Time Zone')).toBe('Customized Time Zone');
    });

    it('evicts cleanly beyond 256 cached entries without throwing', () => {
      for (let i = 0; i < 300; i++) {
        expect(classifyTimezone(`Custom/Zone_${i}`)).toEqual({
          kind: 'invalid',
          raw: `Custom/Zone_${i}`
        });
      }
      expect(classifyTimezone('Europe/Vienna').kind).toBe('iana');
    });

    it('expands all 140 WINDOWS_TO_IANA entries cleanly', () => {
      expect(Object.keys(WINDOWS_TO_IANA)).toHaveLength(140);
      expect(WINDOWS_TO_IANA['Pacific Standard Time']).toBe('America/Los_Angeles');
      expect(WINDOWS_TO_IANA['Pacific Standard Time (Mexico)']).toBe('America/Tijuana');
      expect(WINDOWS_TO_IANA['Mauritius Standard Time']).toBe('Indian/Mauritius');
      expect(WINDOWS_TO_IANA['UTC']).toBe('Etc/UTC');
    });
  });
});

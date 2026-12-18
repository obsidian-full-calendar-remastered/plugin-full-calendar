import { isHttpLocationUrl, normalizeEventLocation } from './eventLocation';

describe('eventLocation utilities', () => {
  describe('normalizeEventLocation', () => {
    it('returns null for non-string or blank values', () => {
      expect(normalizeEventLocation(undefined)).toBeNull();
      expect(normalizeEventLocation(null)).toBeNull();
      expect(normalizeEventLocation(123)).toBeNull();
      expect(normalizeEventLocation({ path: 'note.md' })).toBeNull();
      expect(normalizeEventLocation('')).toBeNull();
      expect(normalizeEventLocation('   \t\r\n  ')).toBeNull();
    });

    it('trims and collapses redundant horizontal whitespace', () => {
      expect(normalizeEventLocation('  Main   Street\t3  ')).toBe('Main Street 3');
    });

    it('joins multiline addresses cleanly without duplicating punctuation', () => {
      expect(normalizeEventLocation('Main Street 3\nBerlin')).toBe('Main Street 3, Berlin');
      expect(normalizeEventLocation('Main Street 3,\nBerlin')).toBe('Main Street 3, Berlin');
      expect(normalizeEventLocation('Building A;\r\n\r\nRoom 302')).toBe('Building A; Room 302');
      expect(normalizeEventLocation('Floor 2\rRoom 204')).toBe('Floor 2, Room 204');
    });

    it('preserves standalone URLs unchanged apart from surrounding whitespace', () => {
      expect(normalizeEventLocation('  https://meet.google.com/abc-def  ')).toBe(
        'https://meet.google.com/abc-def'
      );
    });
  });

  describe('isHttpLocationUrl', () => {
    it('accepts valid http and https URLs', () => {
      expect(isHttpLocationUrl('https://meet.google.com/abc-def')).toBe(true);
      expect(isHttpLocationUrl('http://example.com/room?id=1')).toBe(true);
    });

    it('rejects plain text, mixed strings, schemeless-authority strings, and non-http protocols', () => {
      expect(isHttpLocationUrl('')).toBe(false);
      expect(isHttpLocationUrl('Main Street 3')).toBe(false);
      expect(isHttpLocationUrl('Join https://meet.google.com/abc-def')).toBe(false);
      expect(isHttpLocationUrl('https://meet.google.com/abc extra')).toBe(false);
      expect(isHttpLocationUrl('https:room101')).toBe(false);
      expect(isHttpLocationUrl('http:TBD')).toBe(false);
      expect(isHttpLocationUrl('https:/relative')).toBe(false);
      expect(isHttpLocationUrl('https://')).toBe(false);
      expect(isHttpLocationUrl('javascript:alert(1)')).toBe(false);
      expect(isHttpLocationUrl('file:///etc/passwd')).toBe(false);
      expect(isHttpLocationUrl('mailto:team@example.com')).toBe(false);
    });
  });
});

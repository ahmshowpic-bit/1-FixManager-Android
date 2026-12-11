import { describe, expect, it, vi } from 'vitest';
vi.mock('@capacitor/core', () => ({ registerPlugin: () => ({}), Capacitor: { isNativePlatform: () => false } }));
vi.mock('../src/lib/driveJob', () => ({ driveJobBusy: () => false }));
import { parseManifest, updateAvailable, SITE_BASE, RELEASES_BASE } from '../src/lib/appUpdate';

const good = { versionCode: 52, versionName: '1.0.51', apkUrl: SITE_BASE + 'FixManager-R38-signed.apk', sha256: 'A'.repeat(64), sizeBytes: 30000000, notes: ['سطر', ''] };

describe('update manifest', () => {
  it('accepts a valid manifest and normalises it', () => {
    const m = parseManifest(JSON.stringify(good));
    expect(m).toMatchObject({ versionCode: 52, sha256: 'a'.repeat(64), notes: ['سطر'] });
  });
  it('also accepts a file from this repo\'s releases but not another repo', () => {
    expect(parseManifest(JSON.stringify({ ...good, apkUrl: RELEASES_BASE + 'android-R38/FixManager-R38-signed.apk' }))).not.toBeNull();
    expect(parseManifest(JSON.stringify({ ...good, apkUrl: 'https://github.com/someone-else/store/releases/download/x/a.apk' }))).toBeNull();
  });
  it('rejects anything malformed, off-site, non-https or with a bad hash so the app is never blocked by a broken file', () => {
    expect(parseManifest('not json')).toBeNull();
    expect(parseManifest(JSON.stringify({ ...good, versionCode: 'x' }))).toBeNull();
    expect(parseManifest(JSON.stringify({ ...good, apkUrl: 'http://ahmshowpic-bit.github.io/store/a.apk' }))).toBeNull();
    expect(parseManifest(JSON.stringify({ ...good, apkUrl: 'https://evil.example/store/a.apk' }))).toBeNull();
    expect(parseManifest(JSON.stringify({ ...good, apkUrl: SITE_BASE + '../a.apk' }))).toBeNull();
    expect(parseManifest(JSON.stringify({ ...good, apkUrl: SITE_BASE + 'a.exe' }))).toBeNull();
    expect(parseManifest(JSON.stringify({ ...good, sha256: 'zz' }))).toBeNull();
  });
  it('blocks only when the site has a strictly higher versionCode', () => {
    const m = parseManifest(JSON.stringify(good));
    expect(updateAvailable(51, m)).toBe(true);
    expect(updateAvailable(52, m)).toBe(false);
    expect(updateAvailable(53, m)).toBe(false);
    expect(updateAvailable(51, null)).toBe(false);
  });
});

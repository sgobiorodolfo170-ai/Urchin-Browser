// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MEDIA_RELEASE, MediaComponent, hashFile } from '../../src/main/downloads/media-component';
const supported = process.platform === 'win32' && process.arch === 'x64';
describe.skipIf(!supported)('optional media component', () => {
  it('does not fetch on inspection and rejects an archive with the wrong pinned digest', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'urchin-media-unit-'));
    const fetcher = vi.fn(() => Promise.resolve(new Response('corrupt archive')));
    const component = new MediaComponent(directory, fetcher);
    expect((await component.state()).state).toBe('missing');
    expect(fetcher).not.toHaveBeenCalled();
    await Promise.all([component.install(), component.install()]);
    await component.dispose();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await component.state()).state).toBe('error');
    expect((await component.state()).error).toContain('SHA-256');
    expect(existsSync(join(component.directory, 'ffmpeg.exe'))).toBe(false);
  });
  it('verifies installed executables before marking a component ready', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'urchin-media-unit-'));
    const target = join(directory, 'tools', 'media', MEDIA_RELEASE.version);
    await mkdir(target, { recursive: true });
    await writeFile(join(target, 'ffmpeg.exe'), 'fixture executable');
    await writeFile(join(target, 'ffprobe.exe'), 'fixture probe');
    await writeFile(
      join(target, 'installed.json'),
      JSON.stringify({
        archive: MEDIA_RELEASE.sha256,
        ffmpeg: await hashFile(join(target, 'ffmpeg.exe')),
        ffprobe: await hashFile(join(target, 'ffprobe.exe')),
      }),
    );
    expect((await new MediaComponent(directory, fetch).state()).state).toBe('ready');
    await writeFile(join(target, 'ffmpeg.exe'), 'modified');
    expect((await new MediaComponent(directory, fetch).state()).state).toBe('error');
  });
});

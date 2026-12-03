import { expect, it } from 'vitest';
import {
  BUILTIN_WEB_PACKAGE_PRESETS,
  createWebPackageInstance,
  createWebPackageOverlay,
  packWebPackageZip,
  resolveWebPackage,
  unpackWebPackageZip,
} from '../src';
import { renderWebPackageInstance } from '../src/browser';

it('日麻初始资料和示例通过同一 JSON 契约，并以固定身份往返 ZIP', async () => {
  const preset = BUILTIN_WEB_PACKAGE_PRESETS.find(({ packageRef }) => packageRef.id === 'creator.I_moly.riichi-replay')!;
  const base = await resolveWebPackage(preset.packageRef);
  const imported = await unpackWebPackageZip(await packWebPackageZip(base));
  expect(imported.ref).toEqual(base.ref);
  const decoder = new TextDecoder();
  for (const path of [base.manifest.generation.target, base.manifest.generation.example!]) {
    const content = decoder.decode(imported.readFile(path));
    const overlay = await createWebPackageOverlay(base.ref, content);
    const instance = await createWebPackageInstance(imported, overlay);
    expect(decoder.decode(instance.readFile(overlay.targetPath))).toBe(content);
    expect((await renderWebPackageInstance(instance)).diagnostics).toEqual([]);
  }
  const example = JSON.parse(decoder.decode(base.readFile(base.manifest.generation.example!)));
  expect(example.players.filter((player: { source: string }) => player.source === 'builtin'))
    .toMatchObject([{ name: '松花', scoreAfter: 32700 }, { name: '雪绒', scoreAfter: 17300 }]);
  expect(example.result.winners[0]).toMatchObject({ name: '松花', han: 4, fu: 30, points: 7700 });
});

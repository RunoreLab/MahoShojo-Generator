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

it('黑烬默认开局保留有界延迟后果，并通过标准 ZIP、Overlay 和物化', async () => {
  const preset = BUILTIN_WEB_PACKAGE_PRESETS.find(({ packageRef }) => packageRef.id === 'hei-jin-dawn.zero-protocol')!;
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
  const chapter = JSON.parse(decoder.decode(base.readFile(base.manifest.generation.target)));
  const delayed = chapter.dilemmas[0].options[0].delayed[0];
  expect(delayed).toMatchObject({ weeks: 3 });
  expect(chapter.arena).toMatchObject({ winner: '胜负未定', impacts: [] });
  delayed.weeks = 0;
  await expect(createWebPackageOverlay(base.ref, JSON.stringify(chapter))).rejects.toThrow('JSON Schema');
  expect(base.manifest.files.every(file => /^(?:text\/|application\/(?:json|javascript)$)/u.test(file.mediaType))).toBe(true);
  expect(base.manifest.files.reduce((bytes, file) => bytes + file.size, 0)).toBeLessThan(2 * 1024 * 1024);
});

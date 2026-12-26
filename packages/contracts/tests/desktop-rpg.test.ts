import { describe, expect, it } from 'vitest';
import fixture from '../fixtures/desktop-rpg.json';
import {
  DesktopRpgErrorSchema, DesktopRpgReadRequestSchema, DesktopRpgReadResponseSchema,
  DesktopRpgWriteRequestSchema, DesktopRpgWriteResponseSchema,
} from '../src/desktop-rpg';
import { RPG_STORAGE_MAX_BYTES, RpgStorageDocumentSchema } from '../src/rpg';

describe('角色历练存档协议', () => {
  it('与原生端共享读写、空库及并发冲突样本', () => {
    expect(DesktopRpgReadRequestSchema.parse(fixture.read)).toEqual(fixture.read);
    expect(DesktopRpgReadResponseSchema.parse(fixture.empty)).toEqual(fixture.empty);
    expect(DesktopRpgReadResponseSchema.parse(fixture.snapshot)).toEqual(fixture.snapshot);
    expect(DesktopRpgWriteRequestSchema.parse(fixture.write)).toEqual(fixture.write);
    expect(DesktopRpgWriteResponseSchema.parse(fixture.ack)).toEqual(fixture.ack);
    expect(DesktopRpgErrorSchema.parse(fixture.conflict)).toBe(fixture.conflict);
  });

  it('拒绝未知版本、额外参数和不一致的空库标记', () => {
    expect(DesktopRpgReadRequestSchema.safeParse({ ...fixture.read, sql: 'SELECT 1' }).success).toBe(false);
    expect(DesktopRpgWriteRequestSchema.safeParse({ ...fixture.write, path: './save' }).success).toBe(false);
    expect(DesktopRpgWriteRequestSchema.safeParse({ ...fixture.write, version: 2 }).success).toBe(false);
    expect(DesktopRpgReadResponseSchema.safeParse({ ...fixture.snapshot, revision: 0 }).success).toBe(false);
    expect(DesktopRpgReadResponseSchema.safeParse({ ...fixture.empty, revision: 1 }).success).toBe(false);
    expect(DesktopRpgWriteResponseSchema.safeParse({ ...fixture.ack, revision: 0 }).success).toBe(false);
    for (const expectedRevision of [-1, 1.5, Number.MAX_SAFE_INTEGER, Infinity]) {
      expect(DesktopRpgWriteRequestSchema.safeParse({ ...fixture.write, expectedRevision }).success).toBe(false);
    }
  });

  it('只接受最多 4 MiB 的 UTF-8 JSON 对象，保留原始文本', () => {
    for (const value of ['', 'false', '1', '[]', 'null', '"x"', '{', '{"a":1}{}', {}]) {
      expect(RpgStorageDocumentSchema.safeParse(value).success).toBe(false);
    }
    const prefix = '{"a":"鸢"}';
    const atLimit = prefix.padEnd(prefix.length + RPG_STORAGE_MAX_BYTES - new TextEncoder().encode(prefix).length);
    expect(RpgStorageDocumentSchema.parse(atLimit)).toBe(atLimit);
    expect(RpgStorageDocumentSchema.safeParse(atLimit + ' ').success).toBe(false);
  });
});

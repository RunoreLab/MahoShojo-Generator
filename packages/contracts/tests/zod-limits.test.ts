import { expect, test, vi } from 'vitest';
import { z } from 'zod';

test('普通与编译后的字符串上限都使用 UTF-16 单元，保留新版最小长度校验', () => {
  const bounded = z.string().max(2);
  for (const schema of [bounded, z.compile(bounded, { strict: true })]) {
    expect(schema.safeParse('😀').success).toBe(true);
    expect(schema.safeParse('😀a').success).toBe(false);
    expect(schema.safeParse('\ud800a').success).toBe(true);
  }
  expect(z.string().min(2).safeParse('😀').success).toBe(false);
});

test('超限集合在逐项解析之前拒绝', () => {
  const visit = vi.fn((value: string) => value);
  const schema = z.array(z.string().transform(visit)).max(1);
  expect(schema.safeParse(['a', 'b']).success).toBe(false);
  expect(visit).not.toHaveBeenCalled();
  expect(schema.parse(['a'])).toEqual(['a']);
  expect(visit).toHaveBeenCalledOnce();
});

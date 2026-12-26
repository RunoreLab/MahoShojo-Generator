import { invoke } from '@tauri-apps/api/core';
import { describe, expect, it, vi } from 'vitest';
import fixture from '@mahoshojo/contracts/fixtures/desktop-rpg.json';
import { rpgStorage } from '../src/features/rpg/storage';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const native = vi.mocked(invoke);

describe('Desktop 历练存档桥', () => {
  it('只调用受限的读写命令并检查回执', async () => {
    native.mockReset().mockResolvedValueOnce(fixture.empty).mockResolvedValueOnce(fixture.ack).mockResolvedValueOnce(fixture.snapshot);
    expect(await rpgStorage.read()).toEqual({ revision: 0, document: null });
    expect(await rpgStorage.write(0, fixture.write.document)).toBe(1);
    expect(await rpgStorage.read()).toEqual({ revision: 1, document: fixture.write.document });
    expect(native.mock.calls).toEqual([
      ['read_rpg_storage', { request: fixture.read }],
      ['write_rpg_storage', { request: fixture.write }],
      ['read_rpg_storage', { request: fixture.read }],
    ]);
  });

  it('拦截非法值，无原生调用', async () => {
    native.mockReset();
    await expect(rpgStorage.write(-1, '{}')).rejects.toThrow(/格式无效/);
    await expect(rpgStorage.write(0, 'null')).rejects.toThrow(/格式无效/);
    expect(native).not.toHaveBeenCalled();
  });

  it('并发冲突、维护和未知原生错误不泄漏内部消息或自动重试', async () => {
    native.mockReset().mockRejectedValueOnce(fixture.conflict).mockRejectedValueOnce('rpg-maintenance')
      .mockRejectedValueOnce(new Error('private SQLite path'));
    await expect(rpgStorage.write(0, '{}')).rejects.toThrow(/其他窗口/);
    await expect(rpgStorage.write(0, '{}')).rejects.toThrow(/维护/);
    await expect(rpgStorage.write(0, '{}')).rejects.toThrow(/^无法确认本机历练存档状态，请检查剩余空间并重新载入。$/);
    expect(native).toHaveBeenCalledTimes(3);
  });

  it('无法确认写入或存档格式错误时拒绝返回伪成功', async () => {
    native.mockReset().mockResolvedValueOnce({ ...fixture.snapshot, document: null })
      .mockResolvedValueOnce({ ...fixture.ack, revision: 2 })
      .mockResolvedValueOnce({ ...fixture.ack, version: 2 });
    await expect(rpgStorage.read()).rejects.toThrow(/损坏/);
    await expect(rpgStorage.write(0, '{}')).rejects.toThrow(/无法确认/);
    await expect(rpgStorage.write(0, '{}')).rejects.toThrow(/无法确认/);
    expect(native).toHaveBeenCalledTimes(3);
  });
});

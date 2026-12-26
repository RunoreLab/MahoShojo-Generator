import { invoke } from '@tauri-apps/api/core';
import {
  DesktopRpgErrorSchema, DesktopRpgReadRequestSchema, DesktopRpgReadResponseSchema,
  DesktopRpgWriteRequestSchema, DesktopRpgWriteResponseSchema,
} from '@mahoshojo/contracts/desktop-rpg';
import type { RpgStorage } from '@mahoshojo/domain/rpg/storage';

const messages = {
  'rpg-conflict': '历练进度已在其他窗口更新，请重新载入存档。',
  'rpg-maintenance': '本地库正在维护或等待恢复，请完成后重新载入存档。',
  'rpg-invalid': '历练存档格式无效或超过 4 MiB，未写入。',
  'rpg-unavailable': '无法确认本机历练存档状态，请检查剩余空间并重新载入。',
};

async function call(command: 'read_rpg_storage' | 'write_rpg_storage', request: unknown) {
  try {
    return await invoke<unknown>(command, { request });
  } catch (error) {
    const parsed = DesktopRpgErrorSchema.safeParse(error);
    throw new Error(messages[parsed.success ? parsed.data : 'rpg-unavailable']);
  }
}

export const rpgStorage: RpgStorage = {
  async read() {
    const response = await call('read_rpg_storage', DesktopRpgReadRequestSchema.parse({ version: 1 }));
    const parsed = DesktopRpgReadResponseSchema.safeParse(response);
    if (!parsed.success) throw new Error('历练存档损坏或格式不兼容，已停止写入。');
    const { revision, document } = parsed.data;
    return { revision, document };
  },
  async write(expectedRevision, document) {
    const request = DesktopRpgWriteRequestSchema.safeParse({ version: 1, expectedRevision, document });
    if (!request.success) throw new Error(messages['rpg-invalid']);
    const response = DesktopRpgWriteResponseSchema.safeParse(await call('write_rpg_storage', request.data));
    if (!response.success || response.data.revision !== expectedRevision + 1) {
      throw new Error(messages['rpg-unavailable']);
    }
    return response.data.revision;
  },
};

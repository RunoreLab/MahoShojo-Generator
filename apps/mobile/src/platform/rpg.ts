import { parseRpgDraft, RPG_GENERATION_CONFIG, RpgEvidenceError } from '@mahoshojo/ai-core/rpg';
import {
  DesktopRpgErrorSchema, DesktopRpgReadRequestSchema, DesktopRpgReadResponseSchema,
  DesktopRpgWriteRequestSchema, DesktopRpgWriteResponseSchema,
} from '@mahoshojo/contracts/desktop-rpg';
import { RpgSourceSchema } from '@mahoshojo/contracts/rpg';
import type { RpgStorage } from '@mahoshojo/domain/rpg/storage';
import type { RpgProvider } from '@mahoshojo/ui-web/rpg/ports';
import { mobile, MobileError } from './bridge';
import { generateDirect, type DirectProfile } from './direct';

const messages = {
  'rpg-conflict': '本机历练进度已有更新，请先导出未保存进度，再重新载入。',
  'rpg-invalid': '历练存档格式无效或超过 4 MiB。',
  'rpg-maintenance': '本机存档正在维护，请稍后重新载入。',
  'rpg-unavailable': '无法确认本机历练存档状态，请检查设备可用空间并重新载入。',
};

async function call(operation: 'rpgRead' | 'rpgWrite', request: object) {
  try {
    return await mobile(operation, request);
  } catch (error) {
    const code = DesktopRpgErrorSchema.safeParse(error instanceof MobileError ? error.message : null);
    throw new MobileError(messages[code.success ? code.data : 'rpg-unavailable']);
  }
}

// 原生桥与桌面共用版本化存储协议。保留原始 JSON，世界版本升级和损坏恢复由共享页负责。
export const rpgStorage: RpgStorage = {
  async read() {
    const result = await call('rpgRead', DesktopRpgReadRequestSchema.parse({ version: 1 }));
    const snapshot = DesktopRpgReadResponseSchema.safeParse(result);
    if (!snapshot.success) throw new MobileError('历练存档损坏或格式不兼容，已停止写入。');
    const { revision, document } = snapshot.data;
    return { revision, document };
  },
  async write(expectedRevision, document) {
    const request = DesktopRpgWriteRequestSchema.safeParse({ version: 1, expectedRevision, document });
    if (!request.success) throw new MobileError(messages['rpg-invalid']);
    const result = DesktopRpgWriteResponseSchema.safeParse(await call('rpgWrite', request.data));
    if (!result.success || result.data.revision !== expectedRevision + 1) {
      throw new MobileError(messages['rpg-unavailable']);
    }
    return result.data.revision;
  },
};

export function createRpgProvider(profile: DirectProfile | null, reason?: string): RpgProvider {
  const unavailable = profile ? undefined : reason ?? '未设置直连模型。无需 AI 时可直接选择本地模板。';
  return {
    label: profile ? [profile.name, profile.model, new URL(profile.baseUrl).origin].join(' · ') : '本机直连',
    hosted: false,
    unavailable,
    async generate(source, signal) {
      signal.throwIfAborted();
      if (!profile) throw new MobileError(unavailable);
      const reviewed = RpgSourceSchema.safeParse(source);
      if (!reviewed.success) throw new MobileError('请重新核对角色名与设定摘录。');
      // 保存设置会更换连接 ID。确认和实际请求须绑定于预览时的同一个接收方。
      const result = await generateDirect([
        { role: 'system', content: RPG_GENERATION_CONFIG.systemPrompt },
        { role: 'user', content: RPG_GENERATION_CONFIG.promptBuilder(reviewed.data) },
      ], signal, undefined, { id: profile.id });
      signal.throwIfAborted();
      try {
        return parseRpgDraft(result, reviewed.data);
      } catch (error) {
        if (error instanceof RpgEvidenceError) throw error;
        throw new MobileError('成长方案格式校验失败，未写入本机存档。');
      }
    },
  };
}

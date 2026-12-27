import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TAVERN_PLACEHOLDER_PREFERENCE, getPlaceholderPngBytes, writeTavernCardToPngBytes } from '@mahoshojo/domain/tavern-card';
import { encodeBytesToBase64 } from '@mahoshojo/domain/tavern-card/base64';
import { getRandomFlowersArray } from '@mahoshojo/domain/flowers';
import { buildEditableQuestionnaire, createEmptyQuestion, importEditableQuestionnaire } from '@mahoshojo/domain/questionnaire-editor';
import { parseTeamInput, projectUnsignedTeamData, teamMemberName } from '@mahoshojo/domain/team-input';
import { mergeTeamDataCards } from '@mahoshojo/domain/team-merge';
import { deriveLocalDataCardIdV1, digestLocalCardPayloadV1 } from '@mahoshojo/local-library/digest';
import type { LocalCardRecordV1 } from '@mahoshojo/local-library/record';
import { inspectLocalImageRaster } from '@mahoshojo/local-library/image-assets';
import { getTavernProjectionCardType, getTavernProjectionTitle, readTavernFile } from '@mahoshojo/ui-web/tavern';
import CardForgePage from '../src/pages/creative/CardForgePage';
import NamePage, { drawFlowers, flowerListJson } from '../src/pages/creative/NamePage';
import PartyPage from '../src/pages/creative/PartyPage';
import QuestionnaireEditorPage, { saveQuestionnaire } from '../src/pages/creative/QuestionnaireEditorPage';
import TavernPage, { projectTavernCard } from '../src/pages/creative/TavernPage';
import { captureForgeImage, createForgeCard, formatForgeCard, readForgeDocument, readForgeImage } from '../src/pages/creative/forge-file';
import { MAX_EXPORT_BYTES, checkExportSize } from '../src/pages/creative/ports';

vi.mock('../src/platform/cards', () => ({ cardRepository: {} }));
vi.mock('../src/platform/navigation', () => ({ useLeaveGuard: vi.fn() }));

const props = { download: vi.fn(), downloadBytes: vi.fn() };
const jsonFile = (value: unknown) => new File([JSON.stringify(value)], '导入.json', { type: 'application/json' });

describe('移动端离线创作页面', () => {
  it.each([
    [NamePage, ['花名灵感', '换一批', '导出本批花名']],
    [PartyPage, ['粘贴队员 JSON', '输出模板', '保存到本地卡库', '另存队员源 JSON']],
    [QuestionnaireEditorPage, ['本地问卷库', '上传问卷 JSON', '条件显示 / 跳题']],
    [TavernPage, ['酒馆生态', '上传 SillyTavern 角色卡 PNG / JSON', '导出']],
    [CardForgePage, ['卡牌名称', '添加效果', '本地插图', '导出工坊存档 JSON', '导出卡牌 PNG']],
  ] as const)('首屏渲染 %s', (Page, labels) => {
    const page = renderToStaticMarkup(<Page {...props} />);
    for (const label of labels) expect(page).toContain(label);
    expect(page).not.toMatch(/(?:href|src)="https?:/i);
    expect(props.download).not.toHaveBeenCalled();
    expect(props.downloadBytes).not.toHaveBeenCalled();
  });

  it('按选择顺序只输出花名与花语', () => {
    const batch = getRandomFlowersArray(6);
    const selected = [batch[3], batch[1]];
    const next = drawFlowers(batch);
    expect(new Set(next.map(flower => flower.name)).size).toBe(6);
    expect(next.some(flower => batch.some(previous => previous.name === flower.name))).toBe(false);
    expect(JSON.parse(flowerListJson(selected))).toEqual({ flowers: selected });
  });

  it('合并角色时保留来源顺序及用户标识，不继承原生声明', () => {
    const members = parseTeamInput(JSON.stringify([
      { templateId: '通用角色', name: '夜', content: '巡逻', signature: 'unverified' },
      { templateId: '通用角色', name: '昼', content: '守望' },
    ]));
    const result = mergeTeamDataCards(members.map(data => ({ name: teamMemberName(data), data })));
    expect(result.data.name).toBe('夜 & 昼');
    expect(result.data.content).toMatch(/【夜】[\s\S]*巡逻[\s\S]*【昼】[\s\S]*守望/);
    expect(projectUnsignedTeamData({ name: '队伍', signature: 'unverified', isPreset: true })).toEqual({ name: '队伍' });
    expect(() => parseTeamInput('{"templateId":"通用情景","title":"试验","content":"不可入队"}')).toThrow();
  });

  it('问卷以本地未签名内容入库，重复保存不覆写，回收站记录不复活', async () => {
    const form = buildEditableQuestionnaire({
      title: '夜行者', version: '', kind: 'canshou', questionnaireId: 'cs-custom', extensions: {},
      description: '', loreMarkdown: '', logoUrl: '', questions: [{ ...createEmptyQuestion(0, 'canshou'), question: '想去哪里？' }],
    });
    expect(form.jsonError).toBeNull();
    const data = JSON.parse(JSON.stringify(form.questionnaireData));
    expect(importEditableQuestionnaire(JSON.stringify(data)).questions[0].question).toBe('想去哪里？');
    let stored: LocalCardRecordV1 | undefined;
    const repository = {
      get: async () => stored ?? null,
      putIfAbsent: async (record: LocalCardRecordV1) => {
        if (stored) return { alreadyPresent: true } as const;
        stored = record;
        return { written: true } as const;
      },
    };
    await expect(saveQuestionnaire(repository, { ...data, nativeAllowed: true }, '不安全')).rejects.toThrow('原生');
    expect(stored).toBeUndefined();
    await expect(saveQuestionnaire(repository, data, '夜行者')).resolves.toBe('saved');
    expect(stored).toMatchObject({
      id: deriveLocalDataCardIdV1(await digestLocalCardPayloadV1(data)), cardType: 'questionnaire', title: '夜行者',
      provenance: { kind: 'unsigned', execution: 'edited' }, data: { nativeAllowed: false },
    });
    await expect(saveQuestionnaire(repository, data, '副本')).resolves.toBe('already-present');
    expect(stored?.title).toBe('夜行者');
    stored = { ...stored!, deletedAt: new Date().toISOString() };
    await expect(saveQuestionnaire(repository, data, '副本')).rejects.toThrow('删除');
  });

  it('酒馆 PNG 与 JSON 均可映射为四种卡片，替换占位符不改原件', async () => {
    const raw = { name: '小雨', description: '{{char}} 遇见 {{user}}', first_mes: '你好' };
    const png = writeTavernCardToPngBytes(getPlaceholderPngBytes(), raw);
    for (const file of [jsonFile(raw), new File([new Uint8Array(png)], '来源.png')]) {
      const { parsed } = await readTavernFile(file);
      for (const template of ['general', 'general-scenario', 'magical-girl', 'canshou'] as const) {
        const card = projectTavernCard(parsed.selected, template, {
          ...DEFAULT_TAVERN_PLACEHOLDER_PREFERENCE, enabled: true, userReplacement: '安', charReplacementMode: 'auto',
        });
        expect(getTavernProjectionTitle(card)).toContain('小雨');
        expect(getTavernProjectionCardType(card)).toBe(template === 'general-scenario' ? 'scenario' : 'character');
        expect(card._tavern?.raw).toEqual(raw);
        if ('content' in card) expect(card.content).toContain('小雨 遇见 安');
      }
    }
  });
});

describe('卡牌工坊文件与本机导出限制', () => {
  it('新卡与裁剪存档可往返，使用本机解码器复核嵌图像素', async () => {
    const card = createForgeCard();
    const original = new File([new Uint8Array(getPlaceholderPngBytes())], '底图.png');
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', async () => ({ ...inspectLocalImageRaster(getPlaceholderPngBytes()), close }));
    try {
      const imageUrl = await readForgeImage(original);
      const state = { ...card, imageUrl, imageSource: 'uploaded' as const, imageTransform: { scale: 2, x: 0.3, y: -0.4 } };
      const decoded = await readForgeDocument(new File([formatForgeCard(state)], '存档.json'));
      expect(decoded.state).toEqual(state);
      expect(decoded.warning).toBe('');
      expect(close).toHaveBeenCalledTimes(2);
    } finally { vi.unstubAllGlobals(); }
  });

  it('旧元数据外链与主动内容不进入预览，原始文件字节仍可另存', async () => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    try {
      for (const imageUrl of ['https://example.invalid/a.png', 'data:image/svg+xml;base64,PHN2Zy8+']) {
        const file = jsonFile({ faceData: createForgeCard().faceData, imageUrl, sourceCardData: { user: '原始扩展' } });
        const result = await readForgeDocument(file);
        expect(result.state.imageUrl).toBeNull();
        expect(result.warning).toContain('未载入');
        expect(result.original).toEqual(new Uint8Array(await file.arrayBuffer()));
      }
      expect(request).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it('可识别格式的内嵌图损坏时拒绝替换当前卡面', async () => {
    const imageUrl = 'data:image/png;base64,' + encodeBytesToBase64(new TextEncoder().encode('<svg/>'));
    await expect(readForgeDocument(jsonFile({ faceData: createForgeCard().faceData, imageUrl }))).rejects.toThrow('静态');
    const unsafe = createForgeCard();
    unsafe.faceData.constructor = Object;
    expect(() => formatForgeCard(unsafe)).toThrow('安全上限');
  });

  it('拒绝不安全的 JSON、伪造格式、超大像素和超限文件', async () => {
    await expect(readForgeDocument(jsonFile({ ...createForgeCard().faceData, constructor: {} }))).rejects.toThrow('不安全');
    await expect(readForgeImage(new File(['<svg/>'], 'fake.png'))).rejects.toThrow('静态');
    const large = new Uint8Array(getPlaceholderPngBytes());
    new DataView(large.buffer).setUint32(16, 8193);
    await expect(readForgeImage(new File([large], 'large.png'))).rejects.toThrow('上限');
    const file = { size: MAX_EXPORT_BYTES + 1, arrayBuffer: vi.fn() };
    await expect(readForgeDocument(file)).rejects.toThrow('8 MiB');
    await expect(readForgeImage(file)).rejects.toThrow('6 MiB');
    expect(file.arrayBuffer).not.toHaveBeenCalled();
    expect(() => checkExportSize(MAX_EXPORT_BYTES)).not.toThrow();
    expect(() => checkExportSize(MAX_EXPORT_BYTES + 1)).toThrow('8 MiB');
    const element = { getBoundingClientRect: () => ({ width: 10, height: 10 }), scrollWidth: 400, scrollHeight: 99999 };
    expect(() => captureForgeImage(element as unknown as HTMLElement, { scale: 2 })).toThrow('上限');
  });
});

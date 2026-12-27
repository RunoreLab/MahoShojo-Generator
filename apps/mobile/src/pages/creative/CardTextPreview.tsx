import { useMemo } from 'react';
import { convertDataCard } from '@mahoshojo/domain/sublimation';

// 预览只展示转换后的正文。酒馆存档、脚本和未知扩展不作为 HTML 或外链渲染。
export function CardTextPreview({ title, data }: { title: string; data: object }) {
  const text = useMemo(() => {
    if ('content' in data && typeof data.content === 'string') return data.content;
    try {
      const body = Object.fromEntries(Object.entries(data).filter(([key]) => key !== '_tavern'));
      const { content } = convertDataCard(body, 'general').data;
      if (typeof content === 'string') return content;
    } catch { /* 单独的预览失败不能阻断卡片编辑或保留来源。 */ }
    return '无法生成文字预览，请查看 JSON 中的完整字段。';
  }, [data]);
  return <section className="space-y-2 break-words text-left">
    <h3 className="font-semibold">{title}</h3>
    <p className="max-h-72 overflow-auto whitespace-pre-wrap text-sm">{text}</p>
  </section>;
}

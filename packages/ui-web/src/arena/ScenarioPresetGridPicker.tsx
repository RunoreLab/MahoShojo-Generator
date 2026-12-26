'use client';

import { PageJump } from '../pagination';

import { useMemo } from 'react';
import { Download } from 'lucide-react';

import type { ScenarioPreset } from '@mahoshojo/domain/scenario-presets';

const PRESETS_PER_PAGE = 4;

export interface ScenarioPresetGridPickerProps {
  title: string;
  presets: ScenarioPreset[];
  getDownloadHref?: (filename: string) => string;
  currentPage: number;
  onPageChange: (page: number) => void;
  disabled?: boolean;
  selectedFilenames: string[];
  loadingFilename?: string | null;
  onToggle: (preset: ScenarioPreset) => void;
}

export function ScenarioPresetGridPicker({
  title,
  presets,
  getDownloadHref,
  currentPage,
  onPageChange,
  disabled = false,
  selectedFilenames,
  loadingFilename = null,
  onToggle,
}: ScenarioPresetGridPickerProps) {
  const totalPages = useMemo(() => Math.max(1, Math.ceil(presets.length / PRESETS_PER_PAGE)), [presets.length]);
  // 分页规则唯一起来：父组件只保存页码，数据收缩或非法页码时由 picker 自行钳制。
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const paged = useMemo(
    () => presets.slice((safePage - 1) * PRESETS_PER_PAGE, safePage * PRESETS_PER_PAGE),
    [presets, safePage],
  );

  return (
    <div className="mb-4">
      <h3 className="input-label" style={{ marginTop: '0.5rem' }}>
        {title}
      </h3>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {paged.map((preset) => {
          const isSelected = selectedFilenames.includes(preset.filename);
          const isLoading = loadingFilename === preset.filename;
          const itemDisabled = disabled;
          const templateLabel = preset.template === 'general-scenario' ? '通用情景' : '情景卡';
          const bgColor = isSelected
            ? 'bg-purple-200 border-purple-400 hover:bg-purple-300'
            : 'bg-white border-gray-300 hover:border-purple-400 hover:bg-purple-50';
          const titleColor = isSelected ? 'text-purple-900' : 'text-purple-800';
          const descriptionColor = isSelected ? 'text-purple-800' : 'text-gray-600';
          return (
            <div
              key={preset.filename}
              className={`relative p-3 border rounded-lg transition-all duration-200 ${
                itemDisabled ? 'bg-gray-200 border-gray-300 text-gray-500 cursor-not-allowed' : `${bgColor} cursor-pointer`
              }`}
            >
              <button
                type="button"
                aria-label={`${isSelected ? '取消选择' : '选择'}预设情景：${preset.title}`}
                aria-pressed={isSelected}
                disabled={itemDisabled}
                onClick={() => onToggle(preset)}
                className="absolute inset-0 z-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed"
              />
              {getDownloadHref ? <a
                href={getDownloadHref(preset.filename)}
                download={preset.filename}
                title="下载预设 JSON"
                aria-label={`下载预设情景：${preset.title}`}
                className="absolute right-2 top-2 z-20 inline-flex h-6 w-6 items-center justify-center rounded-full border border-gray-200 bg-white/80 text-gray-600 shadow-sm backdrop-blur transition-colors hover:bg-white hover:text-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 after:absolute after:-inset-2 after:rounded-full after:content-['']"
              >
                <Download className="h-4 w-4" />
              </a> : null}

              <div className="pointer-events-none relative z-10 pr-8">
                <div className="flex items-center gap-2">
                  <p className={`font-semibold ${titleColor}`}>{isLoading ? '加载中...' : preset.title}</p>
                  <span className="inline-flex items-center rounded-full border border-gray-200 bg-white/70 px-2 py-0.5 text-[10px] font-medium text-gray-700">
                    {templateLabel}
                  </span>
                </div>
                <p className={`text-xs mt-1 ${descriptionColor}`}>
                  {preset.description}
                </p>
              </div>
            </div>
          );
        })}
      </div>

      {presets.length > PRESETS_PER_PAGE && (
        <div className="flex flex-wrap justify-center items-center mt-4 gap-2">
          <button
            type="button"
            onClick={() => onPageChange(Math.max(1, safePage - 1))}
            disabled={disabled || safePage === 1}
            className={`min-h-10 px-3 py-1 rounded text-sm ${
              safePage === 1 || disabled ? 'cursor-not-allowed bg-(--app-surface-80) text-(--app-text-subtle)' : 'bg-purple-100 text-purple-800 hover:bg-purple-200 dark:inset-ring dark:inset-ring-(--app-border-strong)'
            }`}
          >
            上一页
          </button>
          <span className="text-sm text-gray-600">
            第 {safePage} / {totalPages} 页
          </span>
          <button
            type="button"
            onClick={() => onPageChange(Math.min(totalPages, safePage + 1))}
            disabled={disabled || safePage === totalPages}
            className={`min-h-10 px-3 py-1 rounded text-sm ${
              safePage === totalPages || disabled ? 'cursor-not-allowed bg-(--app-surface-80) text-(--app-text-subtle)' : 'bg-purple-100 text-purple-800 hover:bg-purple-200 dark:inset-ring dark:inset-ring-(--app-border-strong)'
            }`}
          >
            下一页
          </button>
          <PageJump currentPage={safePage} totalPages={totalPages} onPageChange={onPageChange} disabled={disabled} label={`${title}分页跳转`} />
        </div>
      )}
    </div>
  );
}

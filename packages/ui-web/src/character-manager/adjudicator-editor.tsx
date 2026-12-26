// 自 `apps/web/components/AdjudicatorEditor.tsx` 抽取的共源编辑器（D5.1-P2-r5）。

import React, { useEffect, useId } from 'react';

import { normalizeAdjudicationEvents, createAdjudicatorId, distributeProbability, probabilitySummary } from '@mahoshojo/domain/adjudicator-normalize';
import type { AdjudicatorEvent } from '@mahoshojo/domain/arena-types';

/**
 * @fileoverview 这是一个全新的、可复用的组件，专门用于创建和编辑增强型随机判定器。
 * 它可以处理二元判定、自定义多结果判定以及复杂的事件链。
 */

export interface AdjudicatorEditorProps {
    events: AdjudicatorEvent[];
    onEventsChange: (events: AdjudicatorEvent[]) => void;
    // 递归深度，用于UI缩进
    depth?: number;
}

function ProbabilityInput({ value, id, summaryId, onChange }: {
    value: number; id: string; summaryId: string; onChange: (probability: number) => void;
}) {
    const [empty, setEmpty] = React.useState(false);
    return (
        <input id={id} aria-labelledby={`${id}-label`} type="text" inputMode="numeric" aria-describedby={summaryId}
            value={empty && value === 0 ? '' : value}
            onBlur={() => setEmpty(false)}
            onChange={({ target }) => {
                if (!/^[0-9]*$/.test(target.value) || Number(target.value) > 100) return;
                setEmpty(target.value === '');
                onChange(Number(target.value));
            }}
            className="input-field w-full text-center pr-6" />
    );
}

const AdjudicatorEditor: React.FC<AdjudicatorEditorProps> = ({
    events,
    onEventsChange,
    depth = 0
}) => {
    const editorId = useId();
    useEffect(() => {
        const normalized = normalizeAdjudicationEvents(events);
        if (normalized !== events) {
            onEventsChange(normalized);
        }
    }, [events, onEventsChange]);

    // ---- 核心状态更新函数 ----

    /**
     * 通用事件更新处理器。
     * @param index - 要更新的事件在当前层级数组中的索引。
     * @param updatedEvent - 更新后的事件对象。
     */
    const handleEventChange = (index: number, updatedEvent: AdjudicatorEvent) => {
        const newEvents = [...events];
        newEvents[index] = updatedEvent;
        onEventsChange(normalizeAdjudicationEvents(newEvents));
    };

    /**
     * 添加一个新的根事件或子事件。
     */
    const addEvent = () => {
        const newEvent: AdjudicatorEvent = {
            id: createAdjudicatorId('event'),
            description: '',
            type: 'binary',
            probability: 50,
            outcomes: []
        };
        onEventsChange([...events, newEvent]);
    };

    /**
     * 删除一个事件。
     * @param index - 要删除的事件的索引。
     */
    const deleteEvent = (index: number) => {
        onEventsChange(events.filter((_, i) => i !== index));
    };


    // ---- 渲染单个事件的函数 ----
    const renderEvent = (event: AdjudicatorEvent, index: number) => {
        const controlId = `${editorId}-event-${event.id}`;
        
        const outcomes = event.outcomes ?? [];
        const { total, canDistribute, remaining } = probabilitySummary(outcomes);
        const updateProbability = (position: number, probability: number) =>
            handleEventChange(index, { ...event, outcomes: outcomes.map((item, i) =>
                i === position ? { ...item, probability } : item) });
        const distribute = (even: boolean) => {
            const values = distributeProbability(outcomes.map(item => even ? 1 : item.probability));
            if (values.length) handleEventChange(index, { ...event, outcomes: outcomes.map((item, i) =>
                ({ ...item, probability: values[i] })) });
        };
        const actionClass = 'min-h-8 rounded px-2 text-sm underline focus-visible:ring-2 disabled:opacity-50 disabled:no-underline';

        const renderChainedEventEditor = (
            chainedEvent: { event: AdjudicatorEvent } | undefined,
            onChainedEventChange: (newEvent: { event: AdjudicatorEvent } | undefined) => void,
            label: string
        ) => (
            <div className="min-w-0 pl-4 mt-2 border-l-2 border-dashed border-gray-300">
                {chainedEvent ? (
                     <AdjudicatorEditor
                        events={[chainedEvent.event]}
                        onEventsChange={(newEvents) => onChainedEventChange(newEvents.length > 0 ? { event: newEvents[0] } : undefined)}
                        depth={depth + 1}
                    />
                ) : (
                    <button
                        onClick={() => onChainedEventChange({
                            event: {
                                id: createAdjudicatorId('event'),
                                description: '',
                                type: 'binary',
                                probability: 50
                            }
                        })}
                        className="max-w-full text-left text-xs text-blue-600 break-words whitespace-normal hover:underline"
                    >
                        + 添加【{label}】后续事件
                    </button>
                )}
            </div>
        );

        return (
            <div key={event.id}
                role="group" aria-label={event.description || '判定事件'}
                aria-describedby={event.type === 'custom' ? `${controlId}-summary` : undefined} className="min-w-0 space-y-3 rounded-lg border border-gray-200 bg-gray-50 p-4">
                {/* 事件描述和删除按钮 */}
                <div className="flex min-w-0 items-start gap-2">
                    <span className="text-sm font-semibold text-gray-500 pt-2">{depth > 0 ? ' L' : ''} {index + 1}.</span>
                    <label htmlFor={`${controlId}-description`} className="sr-only">事件描述</label>
                    <textarea
                        id={`${controlId}-description`}
                        value={event.description}
                        onChange={(e) => handleEventChange(index, { ...event, description: e.target.value })}
                        placeholder={`输入事件描述 (例如：${depth > 0 ? 'TA是否躲开了攻击？' : '天空突然降下惊雷'})`}
                        rows={2}
                        className="input-field min-w-0 flex-1 resize-y"
                    />
                    <button onClick={() => deleteEvent(index)} className="text-red-500 hover:text-red-700 font-bold p-1 text-xl leading-none rounded-full hover:bg-red-100 flex-shrink-0 mt-1">
                        &times;
                    </button>
                </div>

                {/* 判定类型切换 */}
                <div role="radiogroup" aria-labelledby={`${controlId}-type-label`} className="flex flex-wrap items-center gap-4 text-sm">
                    <span id={`${controlId}-type-label`} className="font-medium text-gray-700">判定类型:</span>
                    <div className="flex items-center gap-2">
                        <input type="radio" id={`${controlId}-binary`} name={`${controlId}-type`} value="binary" checked={event.type === 'binary'}
                            onChange={() => handleEventChange(index, { ...event, type: 'binary' })} />
                        <label htmlFor={`${controlId}-binary`}>成功/失败</label>
                    </div>
                    <div className="flex items-center gap-2">
                        <input type="radio" id={`${controlId}-custom`} name={`${controlId}-type`} value="custom" checked={event.type === 'custom'}
                            onChange={() => handleEventChange(index, { ...event, type: 'custom', outcomes: event.outcomes?.length ? event.outcomes : [1, 2].map(n => ({ id: createAdjudicatorId('outcome'), name: `结果${n}`, probability: 50 })) })} />
                        <label htmlFor={`${controlId}-custom`}>自定义结果</label>
                    </div>
                </div>

                {/* 编辑器区域 */}
                {event.type === 'binary' ? (
                    // 二元判定编辑器
                    <div>
                        <div className="flex flex-wrap items-center gap-3">
                            <label htmlFor={`${controlId}-probability-range`} className="text-sm font-medium text-gray-700">成功率:</label>
                            <input id={`${controlId}-probability-range`} type="range" min="1" max="100" value={event.probability}
                                onChange={(e) => handleEventChange(index, { ...event, probability: parseInt(e.target.value, 10) })}
                                className="h-2 min-w-0 flex-1 rounded-lg bg-gray-200 appearance-none cursor-pointer" />
                            <div className="relative w-24 flex-shrink-0">
                                <label htmlFor={`${controlId}-probability-number`} className="sr-only">成功率数值</label>
                                <input id={`${controlId}-probability-number`} type="number" min="1" max="100" value={event.probability}
                                    onChange={(e) => handleEventChange(index, { ...event, probability: parseInt(e.target.value, 10) || 50 })}
                                    className="input-field w-full text-center pr-6" />
                                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">%</span>
                            </div>
                        </div>
                        {/* 连锁事件编辑器 */}
                        {renderChainedEventEditor(event.onSuccess, (ce) => handleEventChange(index, {...event, onSuccess: ce}), '成功')}
                        {renderChainedEventEditor(event.onFailure, (ce) => handleEventChange(index, {...event, onFailure: ce}), '失败')}
                    </div>
                ) : (
                    // 自定义结果编辑器
                    <div className="min-w-0 space-y-2">
                        <p className="text-xs">各项概率可独立编辑，清空按 0% 计算。{total > 0
                            ? '总和不为 100% 时，按各项所占比例抽取。'
                            : '总和为 0% 时不会命中任何结果。'}</p>
                        <p role="status" id={`${controlId}-summary`} className="text-sm font-semibold">概率总和 {Number(total.toPrecision(15))}%</p>
                        {outcomes.map((outcome, oIndex) => (
                            <div key={outcome.id} className="min-w-0 rounded border bg-white p-3">
                                <div className="flex min-w-0 flex-wrap items-center gap-2">
                                    <label htmlFor={`${controlId}-outcome-${oIndex}-name`} className="sr-only">结果名称</label>
                                    <input id={`${controlId}-outcome-${oIndex}-name`} type="text" value={outcome.name}
                                        onChange={(e) => {
                                            const newOutcomes = [...(event.outcomes || [])];
                                            newOutcomes[oIndex] = { ...outcome, name: e.target.value };
                                            handleEventChange(index, { ...event, outcomes: newOutcomes });
                                        }}
                                        placeholder="结果名称" className="input-field min-w-0 flex-1" />
                                    <div className="relative w-28 flex-shrink-0">
                                        <label id={`${controlId}-outcome-${oIndex}-probability-label`} htmlFor={`${controlId}-outcome-${oIndex}-probability`} className="sr-only">{outcome.name || `结果${oIndex + 1}`}概率（0 至 100 的整数）</label>
                                        <ProbabilityInput id={`${controlId}-outcome-${oIndex}-probability`}
                                            summaryId={`${controlId}-summary`} value={outcome.probability ?? 0}
                                            onChange={value => updateProbability(oIndex, value)} />
                                        <span className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none">%</span>
                                    </div>
                                    <button type="button" aria-label={`删除结果 ${outcome.name}`} onClick={() => {
                                        const newOutcomes = (event.outcomes || []).filter((_, i) => i !== oIndex);
                                        handleEventChange(index, { ...event, outcomes: newOutcomes });
                                    }} className="text-gray-400 hover:text-red-500">&times;</button>
                                </div>
                                {canDistribute && remaining > 0 && (
                                    <button type="button" className={actionClass}
                                        aria-label={`为${outcome.name}填入剩余 ${remaining}%`}
                                        onClick={() => updateProbability(oIndex, outcome.probability + remaining)}>
                                        填入剩余 {remaining}%
                                    </button>
                                )}
                                 {/* 连锁事件编辑器 */}
                                {renderChainedEventEditor(outcome.chainedEvent, (ce) => {
                                    const newOutcomes = [...(event.outcomes || [])];
                                    newOutcomes[oIndex] = { ...newOutcomes[oIndex], chainedEvent: ce };
                                    handleEventChange(index, {...event, outcomes: newOutcomes});
                                }, outcome.name)}
                            </div>
                        ))}
                        <div className="flex flex-wrap gap-2">
                            <button type="button" className={actionClass} onClick={() => {
                                const names = new Set(outcomes.map(item => item.name));
                                let next = outcomes.length + 1;
                                while (names.has(`结果${next}`)) next += 1;
                                const item = { id: createAdjudicatorId('outcome'), name: `结果${next}`, probability: 0 };
                                handleEventChange(index, { ...event, outcomes: [...outcomes, item] });
                            }}>+ 添加新结果</button>
                            <button type="button" className={actionClass} disabled={!outcomes.length}
                                onClick={() => distribute(true)}>平均分配</button>
                            <button type="button" className={actionClass} disabled={!canDistribute || !total || !remaining}
                                onClick={() => distribute(false)}>按比例调整至 100%</button>
                        </div>
                    </div>
                )}
            </div>
        );
    };

    // ---- 组件主渲染 ----
    return (
        <div className="min-w-0 space-y-4" style={{ marginLeft: depth > 0 ? `${depth * 10}px` : '0' }}>
            {events.map((event, index) => renderEvent(event, index))}
            {/* 只有根编辑器 (depth=0) 才能添加新的根事件 */}
            {depth === 0 && (
                <button
                    onClick={addEvent}
                    className="w-full py-2 px-4 border border-dashed border-gray-300 rounded text-gray-600 hover:bg-gray-50 text-sm"
                >
                    + 添加根判定事件
                </button>
            )}
        </div>
    );
};

export default AdjudicatorEditor;

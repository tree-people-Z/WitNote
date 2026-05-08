import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, ArrowRight, Copy, Check, RefreshCw, ChevronLeft } from 'lucide-react'
import { marked } from 'marked'
import { useTranslation } from 'react-i18next'
import { AIStreamCallbacks, parseAIResponse } from '../services/inlineAiEdit'

export interface ConversationItem {
    q: string
    a: string
    isStreaming?: boolean
}

interface AIDialogProps {
    isOpen: boolean
    onClose: () => void
    onSubmit: (instruction: string) => void
    /** 流式提交（可选）—— 提供后可实现逐 token 输出 */
    onSubmitStream?: (
        instruction: string,
        selectedText: string,
        callbacks: AIStreamCallbacks,
        signal?: AbortSignal,
        conversation?: Array<{ role: string; content: string }>
    ) => Promise<void>
    /** 流式完成回调——直接传递完整结果和类型，避免重复调用 API */
    onStreamComplete?: (fullText: string, type: 'edit' | 'ask', instruction?: string) => void
    onRegenerate?: () => Promise<void>
    isLoading?: boolean
    isRegenerating?: boolean
    previewData?: { original: string; new: string } | null
    resultType?: 'edit' | 'ask' | null
    onConfirmPreview?: () => void
    onCancelPreview?: () => void
    selectedText?: string
}

export default function AIDialog({
    isOpen,
    onClose,
    onSubmit,
    onSubmitStream,
    onStreamComplete,
    onRegenerate,
    isLoading = false,
    isRegenerating = false,
    previewData,
    resultType = null,
    onConfirmPreview,
    onCancelPreview,
    selectedText = ''
}: AIDialogProps) {
    const { t } = useTranslation()
    const [instruction, setInstruction] = useState('')
    const [conversation, setConversation] = useState<ConversationItem[]>([])
    /** 当前对话索引位置，-1 表示末尾（最新） */
    const [activeIndex, setActiveIndex] = useState(-1)
    const [copied, setCopied] = useState<'answer' | 'suggestion' | ''>('')
    const [streamingText, setStreamingText] = useState('')
    const [isStreaming, setIsStreaming] = useState(false)
    const textareaRef = useRef<HTMLTextAreaElement>(null)
    const answerEndRef = useRef<HTMLDivElement>(null)
    /** 存储最新提交的指令，用于对话历史记录 */
    const lastInstructionRef = useRef('')
    /** 标记流式 ask 的 onComplete 是否已经在对话中填入结果，防止 useEffect 重复添加 */
    const streamAskHandledRef = useRef(false)
    /** 用于中止流式请求 */
    const abortControllerRef = useRef<AbortController | null>(null)

    /** 重置所有状态 */
    useEffect(() => {
        if (isOpen) {
            setInstruction('')
            setConversation([])
            setActiveIndex(-1)
            setCopied('')
            setStreamingText('')
            setIsStreaming(false)
            lastInstructionRef.current = ''
            streamAskHandledRef.current = false
            setTimeout(() => textareaRef.current?.focus(), 100)
        }
    }, [isOpen])

    /** 当 previewData 变化且是 ask 模式时，将问答加入对话历史
     *  流式模式下，onComplete 回调自身已添加对话项并通过 streamAskHandledRef 标记，
     *  此 useEffect 仅处理非流式场景 */
    useEffect(() => {
        if (previewData && resultType === 'ask' && lastInstructionRef.current && !isStreaming && !streamAskHandledRef.current) {
            // 非流式场景：对话历史由父组件通过 previewData 传入，此处添加
            setConversation(prev => [...prev, { q: lastInstructionRef.current, a: previewData.new }])
            setActiveIndex(-1)
            setCopied('')
        } else if (previewData && resultType === 'ask' && !isStreaming) {
            // 流式场景：onComplete 已处理，重置标记
            streamAskHandledRef.current = false
        }
    }, [previewData, resultType, isStreaming])

    /** 自动滚动到最新回答 */
    useEffect(() => {
        if (answerEndRef.current) {
            answerEndRef.current.scrollIntoView({ behavior: 'smooth' })
        }
    }, [conversation, streamingText])

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && isOpen) {
                e.preventDefault()
                // 中止正在进行的流式请求
                if (isStreaming) {
                    abortControllerRef.current?.abort()
                }
                onClose()
            }
            if (e.key === 'Enter' && !e.shiftKey && isOpen && !isLoading && !isStreaming) {
                // 有 previewData 时
                if (previewData) {
                    if (resultType === 'ask') {
                        // ask 模式：Enter 提交新问题
                        e.preventDefault()
                        handleSubmit()
                        return
                    }
                    // edit 模式：如果有新指令，Enter 提交新指令继续编辑
                    if (instruction.trim()) {
                        e.preventDefault()
                        handleSubmit()
                        return
                    }
                    // 无新指令时，Ctrl+Enter / Cmd+Enter 确认替换
                    if (e.ctrlKey || e.metaKey) {
                        e.preventDefault()
                        onConfirmPreview?.()
                        return
                    }
                    return
                }
                // 无 previewData 时提交
                e.preventDefault()
                handleSubmit()
            }
        }
        document.addEventListener('keydown', handleKeyDown)
        return () => document.removeEventListener('keydown', handleKeyDown)
    }, [isOpen, instruction, onClose, onSubmit, isLoading, previewData, resultType, isStreaming, onConfirmPreview])

    const handleSubmit = async () => {
        const trimmed = instruction.trim()
        if (!trimmed || isLoading || isStreaming) return

        // 存储指令供对话历史使用
        lastInstructionRef.current = trimmed

        // 如果有活跃的历史索引（回溯状态），截断对话
        if (activeIndex !== -1 && activeIndex < conversation.length - 1) {
            setConversation(prev => prev.slice(0, activeIndex + 1))
            setActiveIndex(-1)
        }

        // 如果有 onSubmitStream，优先使用流式
        if (onSubmitStream) {
            setIsStreaming(true)
            setStreamingText('')
            // 创建新的 AbortController
            abortControllerRef.current?.abort()
            abortControllerRef.current = new AbortController()
            const signal = abortControllerRef.current.signal

            // 立即添加一个 streaming 中的对话项
            const tempItem: ConversationItem = { q: trimmed, a: '', isStreaming: true }
            setConversation(prev => [...prev, tempItem])
            setInstruction('')
            setActiveIndex(-1)

            const callbacks: AIStreamCallbacks = {
                onToken: (token: string) => {
                    setStreamingText(prev => prev + token)
                    // 更新对话中最后一项的内容
                    setConversation(prev => {
                        const updated = [...prev]
                        const last = updated[updated.length - 1]
                        if (last) {
                            updated[updated.length - 1] = { ...last, a: last.a + token }
                        }
                        return updated
                    })
                },
                onComplete: (fullText: string, type: 'edit' | 'ask', instruction?: string) => {
                    setIsStreaming(false)
                    setStreamingText('')
                    abortControllerRef.current = null
                    // 最终确定对话项
                    setConversation(prev => {
                        const updated = [...prev]
                        const last = updated[updated.length - 1]
                        if (last) {
                            updated[updated.length - 1] = { ...last, a: fullText, isStreaming: false }
                        }
                        return updated
                    })
                    // 标记流式 ask 已在 onComplete 中处理，阻止 useEffect 重复添加
                    if (type === 'ask') {
                        streamAskHandledRef.current = true
                    }
                    // 通过 onStreamComplete 将完整结果和类型传给父组件，避免重新调用 API
                    if (onStreamComplete) {
                        // edit 模式：用 parseAIResponse 提取纯 content 文本，去掉 JSON 包裹
                        if (type === 'edit') {
                            const parsed = parseAIResponse(fullText, instruction || trimmed)
                            onStreamComplete(parsed.content, parsed.type, instruction || trimmed)
                        } else {
                            onStreamComplete(fullText, type, instruction || trimmed)
                        }
                    } else {
                        // 降级：没有 onStreamComplete 时，对于非 ask 模式通过 onSubmit 触发父组件处理
                        if (type !== 'ask') {
                            onSubmit(trimmed)
                        }
                    }
                },
                onError: (error: Error) => {
                    setIsStreaming(false)
                    setStreamingText('')
                    abortControllerRef.current = null
                    console.error('AI 流式处理失败:', error)
                    // 保留问题项，将回答标记为失败（而不是删除整个项），避免体验断档
                    setConversation(prev => {
                        const updated = [...prev]
                        const last = updated[updated.length - 1]
                        if (last) {
                            updated[updated.length - 1] = { ...last, a: '⚠️ 生成失败: ' + error.message, isStreaming: false }
                        }
                        return updated
                    })
                }
            }

            // 将对话历史转为 API 消息格式（排除当前正在 streaming 的项）
            const historyMessages = conversation.map(item => ({
                role: 'user' as const,
                content: item.q
            })).flatMap((qItem, idx) => {
                const aItem = conversation[idx].a
                if (aItem) {
                    return [qItem, { role: 'assistant' as const, content: aItem }]
                }
                return [qItem]
            })

            await onSubmitStream(trimmed, selectedText, callbacks, signal, historyMessages)
        } else {
            // 降级到非流式
            abortControllerRef.current = null
            onSubmit(trimmed)
        }
    }

    const copyToClipboard = async (text: string, type: 'answer' | 'suggestion') => {
        try {
            await navigator.clipboard.writeText(text)
            setCopied(type)
            setTimeout(() => setCopied(''), 2000)
        } catch {
            const ta = document.createElement('textarea')
            ta.value = text
            document.body.appendChild(ta)
            ta.select()
            document.execCommand('copy')
            document.body.removeChild(ta)
            setCopied(type)
            setTimeout(() => setCopied(''), 2000)
        }
    }

    const renderMarkdown = (text: string) => {
        try {
            const html = marked.parse(text, { async: false }) as string
            return html
        } catch {
            return text
        }
    }

    /** 点击历史对话项回到该位置 */
    const handleHistoryClick = (index: number) => {
        if (isLoading || isStreaming) return
        setActiveIndex(index)
        // 把该问答的问题填入输入框，方便用户在此基础上继续提问
        const q = conversation[index].q
        setInstruction(q)
        lastInstructionRef.current = q  // 同步更新 ref，确保重新生成使用正确的指令
        textareaRef.current?.focus()
    }

    if (!isOpen) return null

    const isAskResult = resultType === 'ask'

    return createPortal(
        <div style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: 'rgba(0, 0, 0, 0.3)',
            pointerEvents: 'auto',
            zIndex: 99999
        }} onClick={(e) => {
            // 点击遮罩层关闭（流式模式下使用 AbortController 中止请求后关闭）
            if (e.target === e.currentTarget && !isLoading) {
                if (isStreaming) {
                    abortControllerRef.current?.abort()
                }
                onClose()
            }
        }}>
            <div style={{
                width: 560,
                backgroundColor: 'white',
                borderRadius: 16,
                boxShadow: '0 8px 40px rgba(0,0,0,0.15)',
                overflow: 'hidden',
                zIndex: 100000,
                display: 'flex',
                flexDirection: 'column',
                maxHeight: '80vh'
            }}>
                {/* 标题 */}
                <div style={{
                    padding: '16px 20px 12px',
                    borderBottom: '1px solid rgba(0, 0, 0, 0.06)',
                    fontSize: '15px', fontWeight: 600, color: '#1a1a1a',
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                }}>
                    <span>{t('aiDialog.title')}</span>
                    {activeIndex !== -1 && (
                        <button
                            onClick={() => setActiveIndex(-1)}
                            style={{
                                border: 'none', background: 'rgba(168,85,247,0.1)',
                                borderRadius: 6, cursor: 'pointer',
                                padding: '4px 8px', fontSize: '11px', color: '#a855f7',
                                display: 'flex', alignItems: 'center', gap: 3,
                            }}
                        >
                            <ChevronLeft size={12} />
                            回到最新
                        </button>
                    )}
                </div>

                {/* 选中内容 - 放大显示在顶部 */}
                {selectedText && (
                    <div style={{
                        padding: '14px 20px',
                        borderBottom: '1px solid rgba(0, 0, 0, 0.04)',
                        background: 'rgba(168, 85, 247, 0.04)',
                    }}>
                        <div style={{
                            fontSize: '11px', fontWeight: 600, color: 'rgba(0,0,0,0.35)',
                            marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.5px',
                        }}>{t('aiDialog.selectedContent')}</div>
                        <div style={{
                            fontSize: '14px', lineHeight: '1.6', color: '#1a1a1a',
                            maxHeight: '120px', overflowY: 'auto',
                            whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                        }}>
                            {selectedText}
                        </div>
                    </div>
                )}

                {/* 输入区域 */}
                <div style={{ padding: '12px 20px' }}>
                    <textarea
                        ref={textareaRef}
                        value={instruction}
                        onChange={(e) => setInstruction(e.target.value)}
                        placeholder={
                            isStreaming ? t('aiDialog.generating') :
                            isAskResult ? t('aiDialog.askPlaceholder') :
                            t('aiDialog.editPlaceholder')
                        }
                        rows={2}
                        disabled={isLoading || isStreaming}
                        style={{
                            width: '100%',
                            padding: 10,
                            borderRadius: 8,
                            border: '1px solid rgba(0,0,0,0.1)',
                            resize: 'vertical',
                            fontSize: '13px',
                            lineHeight: '1.5',
                            outline: 'none',
                            boxSizing: 'border-box',
                            fontFamily: 'inherit',
                            color: isLoading || isStreaming ? 'rgba(0,0,0,0.3)' : '#1a1a1a',
                            background: isLoading || isStreaming ? 'rgba(0,0,0,0.02)' : '#fff',
                            cursor: isLoading || isStreaming ? 'wait' : 'text',
                        }}
                    />
                </div>

                {/* 编辑模式预览（原文 | AI 建议） */}
                {previewData && !isAskResult && (
                    <div style={{ padding: '0 20px 12px', flex: 1, minHeight: 0 }}>
                        <div style={{ display: 'flex', gap: 12, minHeight: '120px' }}>
                            {/* 原文 */}
                            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                                <div style={{
                                    fontSize: '11px', fontWeight: 600, color: 'rgba(0,0,0,0.4)',
                                    textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '8px',
                                }}>{t('aiDialog.original')}</div>
                                <div style={{
                                    padding: '10px 12px',
                                    background: 'rgba(0, 0, 0, 0.03)',
                                    borderRadius: 10,
                                    fontSize: '13px', lineHeight: '1.6', color: '#1a1a1a',
                                    maxHeight: '200px', overflowY: 'auto',
                                    whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                                    flex: 1,
                                }}>
                                    {previewData.original}
                                </div>
                            </div>

                            {/* 箭头 */}
                            <div style={{
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                flexShrink: 0, width: 32,
                            }}>
                                <ArrowRight size={20} color="rgba(0,0,0,0.25)" strokeWidth={1.5} />
                            </div>

                            {/* AI 建议 */}
                            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                                <div style={{
                                    fontSize: '11px', fontWeight: 600, color: '#a855f7',
                                    textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '8px',
                                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                                }}>
                                    <span>{t('aiDialog.aiSuggestion')}</span>
                                    <div style={{ display: 'flex', gap: 4 }}>
                                        <button
                                            onClick={() => copyToClipboard(previewData.new, 'suggestion')}
                                            title={t('aiDialog.copySuggestion')}
                                            style={{
                                                border: 'none', background: 'rgba(168,85,247,0.1)',
                                                borderRadius: 6, cursor: 'pointer',
                                                padding: '3px 6px',
                                                display: 'flex', alignItems: 'center', gap: 3,
                                                fontSize: '11px', color: '#a855f7',
                                            }}
                                        >
                                            {copied === 'suggestion' ? (
                                                <><Check size={11} /> {t('aiDialog.copied')}</>
                                            ) : (
                                                <Copy size={11} />
                                            )}
                                        </button>
                                        <button
                                            onClick={onRegenerate}
                                            disabled={isRegenerating}
                                            title={t('aiDialog.regenerate')}
                                            style={{
                                                border: 'none', background: 'rgba(168,85,247,0.1)',
                                                borderRadius: 6, cursor: isRegenerating ? 'wait' : 'pointer',
                                                padding: '3px 6px',
                                                display: 'flex', alignItems: 'center', gap: 3,
                                                fontSize: '11px', color: '#a855f7',
                                            }}
                                        >
                                            {isRegenerating ? (
                                                <><Loader2 size={11} style={{ animation: 'spin 1s linear infinite' }} /> {t('aiDialog.generating')}</>
                                            ) : (
                                                <><RefreshCw size={11} /> {t('aiDialog.regenerate')}</>
                                            )}
                                        </button>
                                    </div>
                                </div>
                                <div style={{
                                    padding: '10px 12px',
                                    background: 'rgba(168, 85, 247, 0.06)',
                                    borderRadius: 10,
                                    fontSize: '13px', lineHeight: '1.6', color: '#1a1a1a',
                                    maxHeight: '200px', overflowY: 'auto',
                                    whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                                    flex: 1,
                                }}>
                                    <div
                                        className="ai-markdown-content"
                                        dangerouslySetInnerHTML={{ __html: renderMarkdown(previewData.new) }}
                                    />
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* 问答模式 - 对话历史（支持回溯点击） */}
                {isAskResult && conversation.length > 0 && (
                    <div style={{
                        padding: '0 20px 12px',
                        maxHeight: '240px',
                        overflowY: 'auto',
                        borderTop: '1px solid rgba(0,0,0,0.04)',
                    }}>
                        {conversation.map((item, idx) => {
                            const isActive = activeIndex === idx
                            const isLatest = idx === conversation.length - 1 && activeIndex === -1
                            const isHighlighted = isActive || isLatest

                            return (
                                <div
                                    key={idx}
                                    onClick={() => handleHistoryClick(idx)}
                                    style={{
                                        marginTop: idx === 0 ? 12 : 16,
                                        cursor: isLoading || isStreaming ? 'default' : 'pointer',
                                        opacity: isHighlighted ? 1 : 0.6,
                                        transition: 'opacity 0.15s',
                                        border: isActive ? '1px solid rgba(168,85,247,0.3)' : '1px solid transparent',
                                        borderRadius: 12,
                                        padding: isActive ? '7px 7px 7px 7px' : '0',
                                    }}
                                >
                                    <div style={{
                                        fontSize: '12px', fontWeight: 600, color: 'rgba(0,0,0,0.5)',
                                        marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4,
                                    }}>
                                        <span style={{ fontSize: '11px' }}>Q:</span>
                                        <span>{item.q}</span>
                                        {isActive && (
                                            <span style={{
                                                fontSize: '10px', color: '#a855f7',
                                                background: 'rgba(168,85,247,0.1)',
                                                padding: '1px 5px', borderRadius: 4,
                                            }}>回溯中</span>
                                        )}
                                    </div>
                                    <div style={{
                                        position: 'relative',
                                        padding: '10px 12px',
                                        background: isActive ? 'rgba(168, 85, 247, 0.06)' : 'rgba(168, 85, 247, 0.04)',
                                        borderRadius: 10,
                                        fontSize: '13px', lineHeight: '1.6', color: '#1a1a1a',
                                    }}>
                                        <div
                                            className="ai-markdown-content"
                                            dangerouslySetInnerHTML={{
                                                __html: renderMarkdown(
                                                    item.isStreaming
                                                        ? (item.a || '正在生成...')
                                                        : item.a
                                                )
                                            }}
                                            style={{
                                                maxHeight: '200px', overflowY: 'auto', paddingRight: 28,
                                            }}
                                        />
                                        {item.isStreaming && (
                                            <div style={{
                                                display: 'flex', alignItems: 'center', gap: 4,
                                                marginTop: 6, fontSize: '11px', color: '#a855f7',
                                            }}>
                                                <Loader2 size={12} style={{ animation: 'spin 1s linear infinite' }} />
                                                生成中...
                                            </div>
                                        )}
                                        <button
                                            onClick={(e) => {
                                                e.stopPropagation()
                                                copyToClipboard(item.a, 'answer')
                                            }}
                                            title={t('aiDialog.copyAnswer')}
                                            style={{
                                                position: 'absolute', top: 8, right: 8,
                                                border: 'none', background: 'rgba(0,0,0,0.04)',
                                                borderRadius: 6, cursor: 'pointer',
                                                padding: '4px 6px',
                                                display: 'flex', alignItems: 'center', gap: 3,
                                                fontSize: '11px', color: 'rgba(0,0,0,0.45)',
                                            }}
                                        >
                                            {copied === 'answer' ? (
                                                <><Check size={12} color="#30d158" /> {t('aiDialog.copied')}</>
                                            ) : (
                                                <Copy size={12} />
                                            )}
                                        </button>
                                    </div>
                                </div>
                            )
                        })}
                        <div ref={answerEndRef} />
                    </div>
                )}

                {/* 底部按钮 */}
                <div style={{
                    padding: '12px 20px 16px',
                    display: 'flex', justifyContent: 'flex-end', gap: 8,
                    borderTop: '1px solid rgba(0, 0, 0, 0.06)',
                }}>
                    {previewData && !isAskResult ? (
                        // 编辑模式：有预览结果时，如果用户输入了新指令则显示「提交」继续编辑，否则显示「取消」+「确认替换」
                        <>
                            <button onClick={onCancelPreview} style={{
                                padding: '7px 18px', fontSize: '13px', fontWeight: 500,
                                border: 'none', borderRadius: 8,
                                background: 'rgba(0,0,0,0.06)', color: 'rgba(0,0,0,0.6)',
                                cursor: 'pointer',
                            }}>{t('aiDialog.cancel')}</button>
                            {instruction.trim() ? (
                                <button onClick={handleSubmit} disabled={isLoading || isStreaming || !instruction.trim()} style={{
                                    padding: '7px 18px', fontSize: '13px', fontWeight: 500,
                                    border: 'none', borderRadius: 8,
                                    background: isLoading || isStreaming ? 'rgba(168,85,247,0.5)' : '#a855f7',
                                    color: '#fff',
                                    cursor: isLoading || isStreaming ? 'wait' : 'pointer',
                                    display: 'flex', alignItems: 'center', gap: 6,
                                }}>
                                    {isLoading || isStreaming ? (
                                        <><Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> {t('aiDialog.processing')}</>
                                    ) : (
                                        t('aiDialog.submit')
                                    )}
                                </button>
                            ) : (
                                <button onClick={onConfirmPreview} style={{
                                    padding: '7px 18px', fontSize: '13px', fontWeight: 500,
                                    border: 'none', borderRadius: 8,
                                    background: '#a855f7', color: '#fff',
                                    cursor: 'pointer',
                                }}>{t('aiDialog.confirmReplace')}</button>
                            )}
                        </>
                    ) : isAskResult ? (
                        // 问答模式：显示「关闭」
                        <button onClick={onClose} disabled={isStreaming} style={{
                            padding: '7px 18px', fontSize: '13px', fontWeight: 500,
                            border: 'none', borderRadius: 8,
                            background: 'rgba(0,0,0,0.06)',
                            color: isStreaming ? 'rgba(0,0,0,0.25)' : 'rgba(0,0,0,0.6)',
                            cursor: isStreaming ? 'not-allowed' : 'pointer',
                        }}>{t('aiDialog.close')}</button>
                    ) : (
                        // 输入模式：显示「取消」+「提交」
                        <>
                            <button onClick={onClose} disabled={isLoading || isStreaming} style={{
                                padding: '7px 18px', fontSize: '13px', fontWeight: 500,
                                border: 'none', borderRadius: 8,
                                background: 'rgba(0,0,0,0.06)',
                                color: isLoading || isStreaming ? 'rgba(0,0,0,0.25)' : 'rgba(0,0,0,0.6)',
                                cursor: isLoading || isStreaming ? 'not-allowed' : 'pointer',
                            }}>{t('aiDialog.cancel')}</button>
                            <button onClick={handleSubmit} disabled={isLoading || isStreaming || !instruction.trim()} style={{
                                padding: '7px 18px', fontSize: '13px', fontWeight: 500,
                                border: 'none', borderRadius: 8,
                                background: isLoading || isStreaming ? 'rgba(168,85,247,0.5)' : '#a855f7',
                                color: '#fff',
                                cursor: isLoading || isStreaming ? 'wait' : 'pointer',
                                display: 'flex', alignItems: 'center', gap: 6,
                            }}>
                                {isLoading || isStreaming ? (
                                    <><Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> {t('aiDialog.processing')}</>
                                ) : (
                                    t('aiDialog.submit')
                                )}
                            </button>
                        </>
                    )}
                </div>
            </div>
        </div>,
        document.body
    )
}
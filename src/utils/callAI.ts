/**
 * callAI - 统一的 AI 引擎调用工具
 * 封装了根据引擎类型分发请求的逻辑，消除 useAutocomplete、inlineAiEdit、engineStore 中的重复代码
 */

import type { EngineType, LLMMessage } from '../services/types'
import { logger } from './logger'

/** AI 引擎实例的通用接口 */
export interface AIEngineLike {
    type?: string
    modelName?: string
    isReady?: () => boolean
    streamChat: (messages: LLMMessage[], onToken: (token: string) => void, onComplete: () => void, onError: (error: Error) => void) => Promise<void>
    abort: () => void
}

/** 流式回调 */
export interface StreamCallbacks {
    onToken: (token: string) => void
    onComplete: () => void
    onError: (error: Error) => void
}

/**
 * 获取引擎类型
 */
export function getEngineType(engine: AIEngineLike): EngineType {
    if ((engine as any).type === 'webllm') return 'webllm'
    if ((engine as any).type === 'ollama') return 'ollama'
    return 'openai'
}

/**
 * 检查引擎是否就绪
 */
export function isEngineReady(engine: AIEngineLike | null): boolean {
    if (!engine) return false
    return engine.isReady?.() ?? true
}

/**
 * 统一的流式聊天调用
 * 自动根据引擎类型选择正确的调用方式
 */
export async function streamChat(
    engine: AIEngineLike,
    messages: LLMMessage[],
    callbacks: StreamCallbacks
): Promise<void> {
    const { onToken, onComplete, onError } = callbacks
    const engineType = getEngineType(engine)

    logger.info(`🤖 AI 调用: ${engineType}`, {
        modelName: (engine as any).modelName || (engine as any).config?.modelName || 'unknown',
        messagesCount: messages.length,
    })

    try {
        await engine.streamChat(messages, onToken, onComplete, onError)
    } catch (error) {
        logger.error(`❌ AI 调用失败 (${engineType}):`, error)
        onError(error instanceof Error ? error : new Error(String(error)))
    }
}

/**
 * 非流式聊天调用（收集所有 token 后返回完整结果）
 */
export async function chat(
    engine: AIEngineLike,
    messages: LLMMessage[]
): Promise<string> {
    return new Promise((resolve, reject) => {
        let result = ''

        streamChat(engine, messages, {
            onToken: (token) => {
                result += token
            },
            onComplete: () => {
                resolve(result)
            },
            onError: (error) => {
                reject(error)
            },
        })
    })
}

/**
 * 中止引擎生成
 */
export function abortEngine(engine: AIEngineLike | null): void {
    if (engine) {
        engine.abort()
        logger.info('🛑 AI 生成已中止')
    }
}

export default {
    streamChat,
    chat,
    abortEngine,
    isEngineReady,
    getEngineType,
}

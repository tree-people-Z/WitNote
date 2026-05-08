/**
 * 内联 AI 编辑服务
 * 对选中的文字执行 AI 处理（编辑、问答、格式化等）
 * 支持 WebLLM / Ollama / Cloud API 三种引擎
 * 同时提供流式和非流式接口
 */

import { UseEngineStoreReturn } from '../store/engineStore'
import { logger } from '../utils/logger'

export interface AIProcessResult {
    type: 'edit' | 'ask'
    content: string
}

/** 流式回调接口 */
export interface AIStreamCallbacks {
    onToken: (token: string) => void
    onComplete: (fullText: string, type: 'edit' | 'ask', instruction?: string) => void
    onError: (error: Error) => void
}

/**
 * 从 AI 回复文本中解析 JSON 结果
 * 支持用 markdown 代码块包裹的 JSON
 */
export function parseAIResponse(responseText: string, instruction: string): AIProcessResult {
    // 过滤思考模型的思考内容
    let text = responseText
        .replace(/<think[^>]*>[\s\S]*?<\/think>/gi, '')
        .replace(/<thinking[^>]*>[\s\S]*?<\/thinking>/gi, '')
        // 过滤常见的思考标记：[思考内容]、[分析过程] 等
        .replace(/\[.*?\]\s*/g, '')
        .trim()

    // 尝试解析 JSON
    try {
        const jsonMatch = text.match(/\{[\s\S]*\}/)
        const jsonStr = jsonMatch ? jsonMatch[0] : text
        const result = JSON.parse(jsonStr) as AIProcessResult
        if (result.type && result.content !== undefined && result.content !== null) {
            return {
                type: result.type === 'edit' ? 'edit' : 'ask',
                content: result.content.trim()
            }
        }
    } catch {
        logger.warn('⚠️ AI 返回结果 JSON 解析失败，降级处理')
    }

    // 降级：过滤掉可能的说明文字，只保留实际内容
    let cleanedText = text
        // 去掉 "以下是翻译结果："、"翻译如下："、"{edit/ask}结果：" 之类的前缀
        .replace(/^(以下是|这是|这是您)?\s*(编辑|翻译|改写|润色|格式化|问答|回答|分析|总结|解释|评价)?\s*(结果|内容|建议|答复|答案)?[：:]\s*/i, '')
        .trim()

    // 如果清理后为空，返回原始文本
    if (!cleanedText) {
        cleanedText = text
    }

    // 降级：根据指令判断类型
    const askKeywords = ['?', '？', '分析', '总结', '解释', '评价', '评论', '看法', '意思', '含义', '为什么', '如何', '什么']
    const isAsk = askKeywords.some(k => instruction.includes(k))
    return {
        content: cleanedText,
        type: isAsk ? 'ask' : 'edit'
    }
}

/**
 * 非流式处理（保留原有接口供向后兼容）
 */
export async function aiProcessText(
    instruction: string,
    selectedText: string,
    engineStore: UseEngineStoreReturn
): Promise<AIProcessResult> {
    const systemPrompt = `你是一个严格按照 JSON 格式回答的文本助手。用户会给你一段选中的文字和一个指令。

请严格按照以下格式返回，只输出 JSON，不要输出任何其他文字：
{"type": "edit" 或 "ask", "content": "处理后的内容"}

规则：
- type 为 "edit"：指令是编辑操作（润色、改写、翻译、简化、格式化、整理等），content 只返回修改后的文字
- type 为 "ask"：指令是提问、分析、总结、解释、评价、评论、看法、含义等，content 返回回答内容
- 如果指令不明确，按最合理的理解处理

示例1：用户说"翻译成英文"，返回 {"type": "edit", "content": "English translation here"}
示例2：用户说"总结这段话"，返回 {"type": "ask", "content": "这段文字的主要内容是..."}`

    const userPrompt = `原文：${selectedText}\n指令：${instruction}`
    const messages: Array<{ role: string; content: string }> = [
        { role: 'system' as const, content: systemPrompt },
        { role: 'user' as const, content: userPrompt }
    ]

    let responseText = ''

    switch (engineStore.currentEngine) {
        case 'webllm': {
            const engine = engineStore.getEngine()
            if (!engine || !engineStore.webllmReady) {
                throw new Error('WebLLM 引擎未就绪')
            }
            logger.info('🤖 AI 处理: 使用 WebLLM')
            const webllm = engine as any
            const response = await webllm.chat.completions.create({
                messages,
                stream: false
            })
            responseText = response.choices?.[0]?.message?.content || ''
            break
        }

        case 'ollama': {
            const ollamaModel = localStorage.getItem('zen-selected-ollama-model')
                || engineStore.ollamaModels?.[0]?.name

            if (!ollamaModel) {
                throw new Error('Ollama 没有可用模型')
            }

            const ollamaHost = engineStore.ollamaConfig?.host || '127.0.0.1'
            const ollamaPort = engineStore.ollamaConfig?.port || 11434
            const ollamaBaseUrl = `http://${ollamaHost}:${ollamaPort}`

            logger.info('🤖 AI 处理: 使用 Ollama 模型', ollamaModel)

            const response = await fetch(`${ollamaBaseUrl}/api/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: ollamaModel,
                    messages,
                    stream: false
                })
            })

            if (!response.ok) {
                throw new Error(`Ollama 请求失败: ${response.status}`)
            }

            const data = await response.json()
            responseText = data.message?.content || ''
            break
        }

        case 'openai': {
            const engine = engineStore.getEngine()
            if (!engine || typeof engine.chat !== 'function') {
                throw new Error('Cloud API 引擎未初始化')
            }

            logger.info('🤖 AI 处理: 使用 Cloud API')

            try {
                responseText = await engine.chat(messages)
            } catch (error) {
                if (error instanceof Error && error.name === 'AbortError') {
                    throw new Error('请求被取消')
                }
                throw error
            }
            break
        }

        default:
            throw new Error(`不支持的引擎: ${engineStore.currentEngine}`)
    }

    return parseAIResponse(responseText, instruction)
}

/**
 * 流式 AI 处理
 * 逐 token 调用 onToken 回调，完成后用 onComplete 返回完整结果
 * @param conversation 可选的历史对话列表（用于连续对话），格式为 [{role:'user', content:'Q'}, {role:'assistant', content:'A'}]
 */
export async function aiProcessTextStream(
    instruction: string,
    selectedText: string,
    engineStore: UseEngineStoreReturn,
    callbacks: AIStreamCallbacks,
    signal?: AbortSignal,
    conversation?: Array<{ role: string; content: string }>
): Promise<void> {
    const systemPrompt = `你是一个严格按照 JSON 格式回答的文本助手。用户会给你一段选中的文字和一个指令。

请严格按照以下格式返回，只输出 JSON，不要输出任何其他文字：
{"type": "edit" 或 "ask", "content": "处理后的内容"}

规则：
- type 为 "edit"：指令是编辑操作（润色、改写、翻译、简化、格式化、整理等），content 只返回修改后的文字
- type 为 "ask"：指令是提问、分析、总结、解释、评价、评论、看法、含义等，content 返回回答内容
- 如果指令不明确，按最合理的理解处理

示例1：用户说"翻译成英文"，返回 {"type": "edit", "content": "English translation here"}
示例2：用户说"总结这段话"，返回 {"type": "ask", "content": "这段文字的主要内容是..."}`

    const userPrompt = `原文：${selectedText}\n指令：${instruction}`
    const messages: Array<{ role: string; content: string }> = [
        { role: 'system', content: systemPrompt },
        // 如果有对话历史，插入历史消息（不含 system）
        ...(conversation || []),
        // 再加上当前问题
        { role: 'user', content: userPrompt }
    ]

    try {
        const engine = engineStore.getEngine() as any
        switch (engineStore.currentEngine) {
            case 'openai': {
                if (!engine || typeof engine.chat !== 'function') {
                    throw new Error('Cloud API 引擎未初始化')
                }

                logger.info('🤖 AI 流式处理: 使用 Cloud API')

                // OpenAIEngine 有 streamChat 方法
                if ('streamChat' in engine) {
                    let fullText = ''
                    const openaiEngine = engine as any
                    openaiEngine.streamChat(messages, {
                        onToken: (token: string) => {
                            fullText += token
                            callbacks.onToken(token)
                        },
                        onComplete: () => {
                            // 流完成后解析类型
                            const result = parseAIResponse(fullText, instruction)
                            callbacks.onComplete(fullText, result.type, instruction)
                        },
                        onError: (error: Error) => {
                            callbacks.onError(error)
                        }
                    })
                } else {
                    // 降级：使用非流式接口
                    const responseText = await engine.chat(messages)
                    const result = parseAIResponse(responseText, instruction)
                    // 模拟逐 token 输出
                    for (const char of responseText) {
                        callbacks.onToken(char)
                        await new Promise(r => setTimeout(r, 10))
                    }
                    callbacks.onComplete(responseText, result.type, instruction)
                }
                break
            }

            case 'ollama': {
                const ollamaModel = localStorage.getItem('zen-selected-ollama-model')
                    || engineStore.ollamaModels?.[0]?.name

                if (!ollamaModel) {
                    throw new Error('Ollama 没有可用模型')
                }

                const ollamaHost = engineStore.ollamaConfig?.host || '127.0.0.1'
                const ollamaPort = engineStore.ollamaConfig?.port || 11434
                const ollamaBaseUrl = `http://${ollamaHost}:${ollamaPort}`

                logger.info('🤖 AI 流式处理: 使用 Ollama 模型', ollamaModel)

                const response = await fetch(`${ollamaBaseUrl}/api/chat`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        model: ollamaModel,
                        messages,
                        stream: true
                    })
                })

                if (!response.ok) {
                    throw new Error(`Ollama 请求失败: ${response.status}`)
                }

                const reader = response.body?.getReader()
                if (!reader) throw new Error('无法读取 Ollama 响应流')

                const decoder = new TextDecoder()
                let fullText = ''

                while (true) {
                    if (signal?.aborted) {
                        reader.cancel()
                        throw new Error('请求已取消')
                    }
                    const { done, value } = await reader.read()
                    if (done) break

                    const chunk = decoder.decode(value, { stream: true })
                    const lines = chunk.split('\n').filter(l => l.trim())

                    for (const line of lines) {
                        try {
                            const data = JSON.parse(line)
                            const token = data.message?.content || ''
                            if (token) {
                                fullText += token
                                callbacks.onToken(token)
                            }
                        } catch {
                            // 忽略解析错误
                        }
                    }
                }

                const result = parseAIResponse(fullText, instruction)
                callbacks.onComplete(fullText, result.type, instruction)
                break
            }

            case 'webllm': {
                if (!engine || !engineStore.webllmReady) {
                    throw new Error('WebLLM 引擎未就绪')
                }

                logger.info('🤖 AI 流式处理: 使用 WebLLM')

                try {
                    // WebLLM 支持流式
                    const response = await engine.chat.completions.create({
                        messages,
                        stream: true
                    })

                    let fullText = ''
                    for await (const chunk of response) {
                        if (signal?.aborted) {
                            throw new Error('请求已取消')
                        }
                        const token = chunk.choices?.[0]?.delta?.content || ''
                        if (token) {
                            fullText += token
                            callbacks.onToken(token)
                        }
                    }

                    const result = parseAIResponse(fullText, instruction)
                    callbacks.onComplete(fullText, result.type, instruction)
                } catch (error) {
                    // WebLLM 流式可能不支持所有模型，降级
                    logger.warn('⚠️ WebLLM 流式失败，降级为非流式:', error)
                    const response = await engine.chat.completions.create({
                        messages,
                        stream: false
                    })
                    const responseText = response.choices?.[0]?.message?.content || ''
                    for (const char of responseText) {
                        callbacks.onToken(char)
                        await new Promise(r => setTimeout(r, 10))
                    }
                    const result = parseAIResponse(responseText, instruction)
                    callbacks.onComplete(responseText, result.type, instruction)
                }
                break
            }

            default:
                throw new Error(`不支持的引擎: ${engineStore.currentEngine}`)
        }
    } catch (error) {
        callbacks.onError(error instanceof Error ? error : new Error(String(error)))
    }
}

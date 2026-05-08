/**
 * useLLM Hook
 * 三引擎适配器：WebLLM / Ollama / Cloud API 统一接口
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { logger } from '../utils/logger';
import {
    LLMMessage,
    ChatMessage,
    LLMStatus,
    LoadProgress,
    OllamaModel,
    getSystemPromptByEngine,
    RECOMMENDED_MODELS
} from '../services/types';
import { OllamaService } from '../services/OllamaService';
import { OpenAIEngine } from '../engines/OpenAIEngine';
import { UseEngineStoreReturn } from '../store/engineStore';
import { useSettings } from './useSettings';
import { getCurrentLanguage } from '../i18n';

// 上下文最大长度
const MAX_CONTEXT_LENGTH = 4000;

// 聊天记录存储限制的默认值在 useSettings 中定义

/**
 * 限制聊天消息数量和大小
 * @param retentionDays 保留天数，0=永久
 */
function limitMessages(
    messages: ChatMessage[],
    maxCount: number,
    maxSizeKB: number,
    retentionDays: number = 0
): ChatMessage[] {
    // 过滤掉 content 为空的消息（防止空气泡）
    let filtered = messages.filter(m => m.content && m.content.trim() !== '');

    // 按时间过滤（如果设置了保留天数）
    if (retentionDays > 0) {
        const cutoffTime = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
        filtered = filtered.filter(m => m.timestamp >= cutoffTime);
    }

    // 保留最近的消息
    let limited = filtered.slice(-maxCount);

    // 检查字节数限制
    const maxBytes = maxSizeKB * 1024;
    let jsonStr = JSON.stringify(limited);
    while (jsonStr.length > maxBytes && limited.length > 2) {
        limited = limited.slice(1);  // 移除最早的消息，保留至少最后一对问答
        jsonStr = JSON.stringify(limited);
    }

    return limited;
}

export interface UseLLMReturn {
    // 状态
    status: LLMStatus;
    modelName: string;
    loadProgress: LoadProgress | null;
    errorMessage: string | null;

    // Ollama 模型
    ollamaModels: OllamaModel[];
    selectedOllamaModel: string;
    setSelectedOllamaModel: (model: string) => void;

    // 聊天相关
    messages: ChatMessage[];
    isGenerating: boolean;

    // 上下文相关
    contextType: 'file' | 'folder' | null;
    activeFilePath: string | null;
    activeFileName: string | null;
    activeFileContent: string | null;
    activeFolderName: string | null;
    activeFolderFiles: string[];
    setActiveFileContext: (path: string | null, name: string | null, content: string | null) => void;
    setActiveFolderContext: (name: string | null, files: string[], previews?: Map<string, string>) => void;

    // 方法
    sendMessage: (content: string) => Promise<void>;
    abortGeneration: () => void;
    clearMessages: () => void;
    injectMessage: (role: 'system' | 'user' | 'assistant', content: string) => void;
    setMessages: (messages: ChatMessage[]) => void;
    retryDetection: () => void;
    loadChatHistory: (filePath: string) => Promise<ChatMessage[]>;
    unloadModel: () => void;

    // 模型管理
    refreshModels: () => Promise<void>;
    pullModel: (modelName: string) => Promise<void>;
    deleteModel: (modelName: string) => Promise<void>;
    redownloadModel: () => Promise<void>;
    cancelPull: (modelName?: string) => Promise<void>;
    downloadProgressMap: Map<string, { output: string; progress: number }>;
}

// 导出推荐模型供UI使用
export { RECOMMENDED_MODELS };

// 生成唯一 ID
function generateId(): string {
    return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}

export function useLLM(engineStore: UseEngineStoreReturn): UseLLMReturn {
    const { settings } = useSettings();
    // 如果用户设置了自定义提示词则使用，否则使用内置默认提示词
    const userSystemPrompt = settings.systemPrompt;

    // 状态
    const [status, setStatus] = useState<LLMStatus>('detecting');
    const [modelName, setModelName] = useState<string>('');
    const [loadProgress, setLoadProgress] = useState<LoadProgress | null>(null);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);

    // Ollama 状态
    const [ollamaModels, setOllamaModels] = useState<OllamaModel[]>([]);
    const [selectedOllamaModel, setSelectedOllamaModel] = useState<string>('');

    // 模型管理状态 - 使用 Map 支持多模型并行下载
    const [downloadProgressMap, setDownloadProgressMap] = useState<Map<string, { output: string; progress: number }>>(new Map());

    // 聊天状态
    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [isGenerating, setIsGenerating] = useState(false);

    // 上下文状态
    const [contextType, setContextType] = useState<'file' | 'folder' | null>(null);
    const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
    const [activeFileName, setActiveFileName] = useState<string | null>(null);
    const [activeFileContent, setActiveFileContent] = useState<string | null>(null);
    const [activeFolderName, setActiveFolderName] = useState<string | null>(null);
    const [activeFolderFiles, setActiveFolderFiles] = useState<string[]>([]);
    const [filePreviews, setFilePreviews] = useState<Map<string, string>>(new Map());
    const [activeChatPath, setActiveChatPath] = useState<string | null>(null);

    // 服务引用
    const ollamaServiceRef = useRef<OllamaService | null>(null);

    // 消息状态引用（用于在回调中获取最新消息）
    const messagesRef = useRef<ChatMessage[]>([]);
    useEffect(() => {
        messagesRef.current = messages;
    }, [messages]);

    // 动态状态映射（根据引擎类型）
    useEffect(() => {
        switch (engineStore.currentEngine) {
            case 'webllm':
                if (engineStore.error) {
                    setStatus('error');
                    setErrorMessage(engineStore.error);
                } else {
                    setStatus(engineStore.webllmReady ? 'ready' : engineStore.webllmLoading ? 'loading' : 'detecting');
                    setErrorMessage(null);
                }
                setModelName(engineStore.selectedModel);
                // Map WebLLM progress to LoadProgress format
                setLoadProgress(engineStore.webllmProgress ? {
                    progress: engineStore.webllmProgress.progress,
                    text: engineStore.webllmProgress.text,
                    stage: 'download' // WebLLM is always downloading/loading
                } : null);
                break;
            case 'ollama':
                setStatus(engineStore.ollamaAvailable ? 'ready' : 'detecting');
                setModelName(engineStore.selectedModel);
                setOllamaModels(engineStore.ollamaModels);
                // 强制同步 selectedOllamaModel，确保 Settings 页面的选择能反映到 UI
                setSelectedOllamaModel(engineStore.selectedModel);
                setLoadProgress(null);
                break;
            case 'openai':
                setStatus(engineStore.cloudApiStatus === 'success' ? 'ready' : 'detecting');
                setModelName(engineStore.cloudConfig.modelName);
                setLoadProgress(null);
                break;
        }
    }, [
        engineStore.currentEngine,
        engineStore.webllmReady,
        engineStore.webllmLoading,
        engineStore.webllmProgress,
        engineStore.error, // Listen to engine error changes
        engineStore.ollamaAvailable,
        engineStore.ollamaModels,
        engineStore.selectedModel,
        engineStore.cloudApiStatus,
        engineStore.cloudConfig.modelName
    ]);

    // 监听下载进度 - 按模型名分别追踪进度
    useEffect(() => {
        if (!window.ollama) return;
        return window.ollama.onPullProgress((data) => {
            // 从 output 中解析进度百分比，例如 "pulling manifest" 或 "pulling sha256:xxx 50%"
            const percentMatch = data.output.match(/(\d+)%/);
            const progress = percentMatch ? parseInt(percentMatch[1], 10) : 0;
            setDownloadProgressMap(prev => {
                const next = new Map(prev);
                next.set(data.model, { output: data.output, progress });
                return next;
            });
        });
    }, []);

    /**
     * 设置活动文件上下文
     */
    const setActiveFileContext = useCallback((
        path: string | null,
        name: string | null,
        content: string | null
    ) => {
        setContextType(path ? 'file' : null);
        setActiveFilePath(path);
        setActiveFileName(name);
        setActiveFileContent(content);
        setActiveFolderName(null);
        setActiveFolderFiles([]);
    }, []);

    /**
     * 设置活动文件夹上下文
     */
    const setActiveFolderContext = useCallback((
        name: string | null,
        files: string[],
        previews?: Map<string, string>
    ) => {
        setContextType('folder');
        setActiveFolderName(name);
        setActiveFolderFiles(files);
        setFilePreviews(previews || new Map());
        setActiveFilePath(null);
        setActiveFileName(null);
        setActiveFileContent(null);
    }, []);

    /**
     * 刷新已安装模型列表
     */
    const refreshModels = useCallback(async () => {
        if (!window.ollama) return;
        try {
            const result = await window.ollama.listModels();
            if (result && result.success && Array.isArray(result.models)) {
                const mappedModels: OllamaModel[] = result.models.map((m: any) => ({
                    name: m.name,
                    size: parseInt(m.size) || 0,
                    digest: m.id,
                    modified_at: m.modified,
                    formattedSize: m.size
                }));
                setOllamaModels(mappedModels);
                logger.info('已安装模型列表:', mappedModels.map(m => m.name));
            }
        } catch (e) {
            logger.error('刷新模型列表失败:', e);
        }
    }, []);

    /**
     * 下载模型
     */
    const pullModel = useCallback(async (modelName: string) => {
        if (!window.ollama) return;

        // 设置初始下载状态
        setDownloadProgressMap(prev => {
            const next = new Map(prev);
            next.set(modelName, { output: '开始下载...', progress: 0 });
            return next;
        });

        try {
            const result = await window.ollama.pullModel(modelName);
            if (result.success) {
                logger.info(`模型 ${modelName} 下载成功`);
                await refreshModels();
            } else {
                throw new Error(result.output || '下载失败');
            }
        } catch (error) {
            logger.error(`模型 ${modelName} 下载失败:`, error);
            setErrorMessage(`下载失败: ${error instanceof Error ? error.message : String(error)}`);
            setTimeout(() => setErrorMessage(null), 3000);
        } finally {
            // 清除该模型的下载进度
            setDownloadProgressMap(prev => {
                const next = new Map(prev);
                next.delete(modelName);
                return next;
            });
        }
    }, [refreshModels]);

    /**
     * 删除模型
     */
    const deleteModel = useCallback(async (modelName: string) => {
        if (!window.ollama) return;
        if (!confirm(`确定要删除模型 ${modelName} 吗？`)) return;

        try {
            const result = await window.ollama.deleteModel(modelName);
            if (result.success) {
                logger.info(`模型 ${modelName} 删除成功`);
                await refreshModels();
                if (modelName === selectedOllamaModel) {
                    setSelectedOllamaModel(ollamaModels[0]?.name || '');
                }
            }
        } catch (error) {
            logger.error(`模型 ${modelName} 删除失败:`, error);
        }
    }, [refreshModels, selectedOllamaModel, ollamaModels]);

    /**
     * 取消下载 - 支持取消特定模型
     */
    const cancelPull = useCallback(async (modelName?: string) => {
        if (!window.ollama) return;

        try {
            const result = await window.ollama.cancelPull(modelName);
            if (result.success) {
                logger.info(`已取消下载: ${result.cancelled}`);
                // 清除被取消模型的下载进度
                if (result.cancelled) {
                    // 可能是多个模型名（逗号分隔）
                    const cancelledNames = result.cancelled.split(', ');
                    setDownloadProgressMap(prev => {
                        const next = new Map(prev);
                        cancelledNames.forEach(name => next.delete(name));
                        return next;
                    });
                } else {
                    // 如果没有返回具体模型名，清除所有
                    setDownloadProgressMap(new Map());
                }
                await refreshModels();
            }
        } catch (error) {
            logger.error('取消下载失败:', error);
            // 如果指定了模型名，只清除该模型
            if (modelName) {
                setDownloadProgressMap(prev => {
                    const next = new Map(prev);
                    next.delete(modelName);
                    return next;
                });
            } else {
                setDownloadProgressMap(new Map());
            }
        }
    }, [refreshModels]);

    /**
     * 初始化 Ollama
     */
    const initializeOllama = useCallback(async (models: OllamaModel[]) => {
        logger.info('初始化 Ollama，模型数:', models.length);
        setOllamaModels(models);

        // 如果没有模型，直接设置为 ready 状态让用户下载模型
        if (models.length === 0) {
            logger.warn('Ollama 服务在线但没有模型，用户可以下载模型');
            setSelectedOllamaModel('');
            setModelName('');
            setStatus('ready'); // 允许用户下载模型
            return;
        }

        // 从 localStorage 恢复已保存的模型选择，如果不存在或无效则使用第一个模型
        const savedModel = localStorage.getItem('zen-selected-ollama-model');
        const modelToUse = savedModel && models.some(m => m.name === savedModel)
            ? savedModel
            : models[0].name;

        setSelectedOllamaModel(modelToUse);
        setModelName(modelToUse);

        const ollamaService = new OllamaService(modelToUse);
        try {
            await ollamaService.initialize();
            ollamaServiceRef.current = ollamaService;
            setStatus('ready');
            logger.info('Ollama 初始化成功，使用模型:', modelToUse);
        } catch (error) {
            logger.error('Ollama 初始化失败:', error);
            setErrorMessage('Ollama 初始化失败');
            setStatus('error');
        }
    }, []);

    /**
     * 检测并初始化（根据当前选择的引擎）
     */
    const detectAndInitialize = useCallback(async () => {
        logger.info('开始检测引擎:', engineStore.currentEngine);
        setLoadProgress(null);
        setErrorMessage(null);

        switch (engineStore.currentEngine) {
            case 'webllm':
                // WebLLM 由 engineStore 自动管理，这里只更新状态
                if (engineStore.webllmReady) {
                    setStatus('ready');
                    logger.info('WebLLM 已就绪');
                } else if (engineStore.webllmLoading) {
                    setStatus('loading');
                    logger.info('WebLLM 正在加载...');
                } else if (!engineStore.webllmFirstTimeSetup) {
                    // 只有在非首次使用时才自动初始化（已有缓存）
                    setStatus('detecting');
                    logger.info('触发 WebLLM 初始化（已有缓存）');
                    await engineStore.initWebLLM();
                } else {
                    // 首次使用，等待用户点击下载按钮
                    setStatus('detecting');
                    logger.info('首次使用，等待用户确认下载');
                }
                break;

            case 'ollama':
                // Ollama 检测逻辑
                setStatus('detecting');
                let ollamaOnline = false;
                const httpModels = await OllamaService.detect();
                if (httpModels !== null) {
                    ollamaOnline = true;
                    logger.info('Ollama HTTP 检测成功，发现模型:', httpModels.length);
                }

                let models: OllamaModel[] = [];
                if (window.ollama) {
                    try {
                        const listResult = await window.ollama.listModels();
                        if (listResult && listResult.success) {
                            ollamaOnline = true;
                            if (Array.isArray(listResult.models)) {
                                models = listResult.models.map((m: any) => ({
                                    name: m.name,
                                    size: 0,
                                    digest: m.id,
                                    modified_at: m.modified,
                                    formattedSize: m.size
                                }));
                            }
                        }
                    } catch (e) {
                        logger.debug('IPC listModels 失败:', e);
                    }
                }

                if (models.length === 0 && httpModels && httpModels.length > 0) {
                    models = httpModels;
                }

                if (ollamaOnline) {
                    logger.info('Ollama 服务在线，模型数:', models.length);
                    await initializeOllama(models);
                } else {
                    logger.warn('未检测到 Ollama 服务');
                    setErrorMessage('未检测到 Ollama 服务。请确保应用已正确启动。');
                    setStatus('error');
                }
                break;

            case 'openai':
                // Cloud API 检测逻辑
                if (engineStore.cloudConfig.apiKey) {
                    if (engineStore.cloudApiStatus === 'success') {
                        setStatus('ready');
                        logger.info('Cloud API 已配置并验证');
                    } else {
                        setStatus('detecting');
                        logger.info('测试 Cloud API 连接...');
                        await engineStore.testCloudApi();
                    }
                } else {
                    setStatus('error');
                    setErrorMessage('请先配置 API Key');
                    logger.warn('Cloud API 未配置');
                }
                break;
        }
    }, [engineStore, initializeOllama]);

    /**
     * 获取系统提示词
     * 如果用户设置了自定义提示词则使用，否则根据引擎类型和当前语言使用对应级别的内置提示词
     */
    const getSystemPrompt = useCallback(() => {
        if (userSystemPrompt && userSystemPrompt.trim()) {
            return userSystemPrompt.trim();
        }
        // 根据引擎类型和当前语言获取对应级别的提示词
        return getSystemPromptByEngine(engineStore.currentEngine, getCurrentLanguage());
    }, [userSystemPrompt, engineStore.currentEngine]);

    /**
     * 构建上下文信息
     */
    const buildContextInfo = useCallback((): string | null => {
        if (activeFileContent && activeFileName) {
            const truncatedContent = activeFileContent.slice(0, MAX_CONTEXT_LENGTH);
            const isTruncated = activeFileContent.length > MAX_CONTEXT_LENGTH;
            return `【当前状态】用户正在编辑文章「${activeFileName}」

文章内容:
"""
${truncatedContent}${isTruncated ? '\n... (内容已截断)' : ''}
"""`;
        }

        if (activeFolderName && activeFolderFiles.length > 0) {
            const filesToShow = activeFolderFiles.slice(0, 20);
            const hasMore = activeFolderFiles.length > 20;
            const fileListWithPreviews = filesToShow.map((f, i) => {
                const preview = filePreviews.get(f);
                return preview ? `${i + 1}. ${f}：${preview}` : `${i + 1}. ${f}`;
            }).join('\n');

            return `【当前状态】用户正在浏览文件夹「${activeFolderName}」
【文件列表】共 ${activeFolderFiles.length} 个：
${fileListWithPreviews}${hasMore ? '\n... (更多文件)' : ''}`;
        }

        if (activeFolderFiles.length > 0) {
            const filesToShow = activeFolderFiles.slice(0, 30);
            const hasMore = activeFolderFiles.length > 30;
            const fileListWithPreviews = filesToShow.map((f, i) => {
                const preview = filePreviews.get(f);
                return preview ? `${i + 1}. ${f}：${preview}` : `${i + 1}. ${f}`;
            }).join('\n');

            return `【当前状态】用户正在查看全部笔记（根目录）
【文件列表】共 ${activeFolderFiles.length} 篇：
${fileListWithPreviews}${hasMore ? '\n... (更多文章)' : ''}`;
        }

        return null;
    }, [activeFileContent, activeFileName, activeFolderName, activeFolderFiles, filePreviews]);

    /**
     * 搜索文件
     */
    const searchFiles = useCallback((userMessage: string): string | null => {
        if (filePreviews.size === 0) return null;

        const searchIntentWords = ['有没有', '有什么', '关于', '找', '搜索', '查', '哪里', '哪个', '哪些'];
        const hasSearchIntent = searchIntentWords.some(word => userMessage.includes(word));
        if (!hasSearchIntent) return null;

        const stopWords = ['有没有', '有什么', '关于', '的', '吗', '呢', '文章', '文件', '找', '搜索'];
        let query = userMessage;
        stopWords.forEach(word => {
            query = query.replace(new RegExp(word, 'g'), '');
        });
        query = query.trim();
        if (!query || query.length < 2) return null;

        const matches: Array<{ name: string, preview: string }> = [];
        filePreviews.forEach((preview, name) => {
            if (name.includes(query) || preview.includes(query)) {
                matches.push({ name, preview });
            }
        });

        if (matches.length === 0) return null;

        const resultList = matches.slice(0, 5).map((m, i) =>
            `${i + 1}. ${m.name}${m.preview ? `\n   摘要：${m.preview}` : ''}`
        ).join('\n');

        return `【搜索结果】"${query}"匹配到 ${matches.length} 个文件：\n${resultList}`;
    }, [filePreviews]);

    /**
     * 发送消息
     */
    const sendMessage = useCallback(async (content: string) => {
        if (!content.trim() || isGenerating) return;
        if (status !== 'ready') {
            logger.warn('Ollama 服务未就绪');
            return;
        }

        const userMessage: ChatMessage = {
            id: generateId(),
            role: 'user',
            content: content.trim(),
            timestamp: Date.now()
        };

        const assistantMessage: ChatMessage = {
            id: generateId(),
            role: 'assistant',
            content: '',
            timestamp: Date.now(),
            isStreaming: true
        };

        const newMessages = [...messages, userMessage, assistantMessage];
        setMessages(newMessages);
        setIsGenerating(true);

        // 构建 LLM 消息
        const llmMessages: LLMMessage[] = [];
        const contextInfo = buildContextInfo();
        const searchResult = searchFiles(content.trim());

        let systemContent = getSystemPrompt();

        // 对于 Cloud API (如 ChatGPT)，Context 放在 System Prompt 中效果较好
        // 对于本地小模型 (WebLLM/Ollama)，放在 User Prompt 中往往被注视得更多
        const isSmallModel = engineStore.currentEngine === 'webllm' || engineStore.currentEngine === 'ollama';

        if (!isSmallModel) {
            if (contextInfo) systemContent += '\n\n' + contextInfo;
            if (searchResult) systemContent += '\n\n' + searchResult;
        }

        llmMessages.push({ role: 'system', content: systemContent });

        messages.forEach(m => {
            llmMessages.push({ role: m.role, content: m.content });
        });

        // 处理最后一条用户消息
        let finalUserContent = content.trim();
        if (isSmallModel) {
            // 将上下文前置到用户问题之前
            const parts = [];
            if (contextInfo) parts.push(contextInfo);
            if (searchResult) parts.push(searchResult);
            parts.push(`【用户问题】${finalUserContent}`);

            if (parts.length > 1) {
                finalUserContent = parts.join('\n\n----------------\n\n');
            }
        }

        llmMessages.push({ role: 'user', content: finalUserContent });

        logger.debug('--- LLM Debug Info ---');
        logger.debug('Engine:', engineStore.currentEngine);
        logger.debug('Context Info:', contextInfo ? 'Present' : 'None');
        logger.debug('Final Input Length:', finalUserContent.length);
        logger.debug('Full Prompt:', JSON.stringify(llmMessages, null, 2));
        logger.debug('-------------------------');

        const onToken = (token: string) => {
            setMessages(prev => {
                const updated = [...prev];
                const lastMsg = updated[updated.length - 1];
                if (lastMsg && lastMsg.role === 'assistant') {
                    lastMsg.content += token;
                }
                return updated;
            });
        };

        const onComplete = async () => {
            // 在 setMessages 回调中获取最新消息并保存，避免异步竞态问题
            let messagesToSave: ChatMessage[] = [];

            setMessages(prev => {
                const updated = [...prev];
                const lastMsg = updated[updated.length - 1];
                if (lastMsg) lastMsg.isStreaming = false;
                // 在回调中同步捕获最新消息
                messagesToSave = updated.map(m => ({ ...m, isStreaming: false }));
                return updated;
            });
            setIsGenerating(false);

            // 使用微任务延迟保存，确保 setMessages 同步回调已执行完毕
            setTimeout(async () => {
                if (activeChatPath && window.chat && messagesToSave.length > 0) {
                    // 应用存储限制（使用用户设置）
                    const limitedMessages = limitMessages(
                        messagesToSave,
                        settings.chatMaxMessages,
                        settings.chatMaxSizeKB,
                        settings.chatRetentionDays
                    );

                    try {
                        await window.chat.save(activeChatPath, limitedMessages);
                        logger.info('聊天记录已保存:', activeChatPath, `(${limitedMessages.length} 条消息)`);
                    } catch (error) {
                        logger.error('保存聊天记录失败:', error);
                    }
                }
            }, 0);
        };

        const onError = (error: Error) => {
            logger.error('生成错误:', error);
            setMessages(prev => {
                const updated = [...prev];
                const lastMsg = updated[updated.length - 1];
                if (lastMsg && lastMsg.role === 'assistant') {
                    lastMsg.content = `❌ 生成出错: ${error.message}`;
                    lastMsg.isStreaming = false;
                }
                return updated;
            });
            setIsGenerating(false);
        };

        try {
            // 根据当前引擎调度
            switch (engineStore.currentEngine) {
                case 'webllm': {
                    // WebLLM 引擎 - 尝试重新初始化以避免 BindingError
                    const engine = engineStore.getEngine();
                    if (!engine || !engineStore.webllmReady) {
                        throw new Error('WebLLM 引擎未就绪');
                    }
                    try {
                        // 获取最新用户消息
                        const lastUserMessage = llmMessages.filter(m => m.role === 'user').pop();
                        if (!lastUserMessage) {
                            throw new Error('没有用户消息');
                        }


                        // 修正：使用构建好的完整消息历史 (包含 injected context)，而不是只发送单条 prompt
                        // 这确保模型能看到文件上下文
                        // 同时调用 resetChat() 确保状态干净 (或者让 engine 自动管理，WebLLM 通常会自动处理)
                        // 但为了安全，如果 engine 是 stateful 的，我们应该传递完整 history 并让它处理

                        // 使用 forwardTokensAndSample 或 chat.completions
                        let response = '';
                        try {
                            // 先尝试流式生成
                            const chunks = await engine.chat.completions.create({
                                messages: llmMessages, // <--- 使用完整历史，包含 system prompt 和 context
                                stream: false,
                                max_tokens: 512
                            });
                            response = chunks.choices?.[0]?.message?.content || '';
                        } catch (chatError) {
                            // 如果 chat API 失败，尝试直接 generate
                            logger.warn('chat.completions 失败:', chatError);
                            throw chatError;
                        }

                        onToken(response);
                        onComplete();

                        // WebLLM 是同步调用，手动将 response 更新到 assistantMessage 并保存
                        // 因为 React state 更新是异步的，onComplete 中的保存可能拿不到最新内容
                        if (activeChatPath && window.chat && response) {
                            // 直接构建完整消息（不依赖 React state）
                            const messagesWithResponse = [...newMessages];
                            messagesWithResponse[messagesWithResponse.length - 1] = {
                                ...assistantMessage,
                                content: response,
                                isStreaming: false
                            };
                            const limitedMessages = limitMessages(
                                messagesWithResponse,
                                settings.chatMaxMessages,
                                settings.chatMaxSizeKB,
                                settings.chatRetentionDays
                            );
                            try {
                                await window.chat.save(activeChatPath, limitedMessages);
                                logger.info('[WebLLM] 聊天记录已保存:', activeChatPath, `(${limitedMessages.length} 条消息)`);
                            } catch (error) {
                                logger.error('保存聊天记录失败:', error);
                            }
                        }
                    } catch (webllmError) {
                        const errorMsg = webllmError instanceof Error ? webllmError.message : String(webllmError);
                        logger.error('WebLLM 内部错误:', webllmError);

                        // 检测"模型未加载"错误并提示重新初始化
                        if (errorMsg.includes('Model not loaded') || errorMsg.includes('not loaded before')) {
                            throw new Error('WebLLM 内部错误，请刷新页面或尝试重新加载模型');
                        }


                        // BindingError 是 MLC 库的已知问题

                        // BindingError 是 MLC 库的已知问题
                        if (errorMsg.includes('BindingError') || errorMsg.includes('VectorInt')) {
                            logger.warn('检测到 WebLLM BindingError，报告严重错误...');
                            const friendlyError = 'WebLLM 内部错误，请尝试点击"重新下载模型"';

                            // 报告错误给 store，这会更新全局状态
                            engineStore.reportError(friendlyError);
                            setErrorMessage(friendlyError);

                            // 停止生成状态
                            setIsGenerating(false);

                            // 更新最后一条消息显示错误和建议
                            setMessages(prev => {
                                const updated = [...prev];
                                const lastMsg = updated[updated.length - 1];
                                if (lastMsg && lastMsg.role === 'assistant') {
                                    lastMsg.content = `❌ WebLLM 内部错误: ${errorMsg}\n\n建议尝试重新下载模型。`;
                                    lastMsg.isStreaming = false;
                                }
                                return updated;
                            });

                            throw new Error(friendlyError);
                        }
                        throw new Error(`WebLLM 错误: ${errorMsg}`);
                    }
                    break;
                }

                case 'ollama': {
                    // Ollama 引擎
                    if (!ollamaServiceRef.current) {
                        throw new Error('Ollama 服务未初始化');
                    }
                    await ollamaServiceRef.current.streamChat(llmMessages, onToken, onComplete, onError);
                    break;
                }

                case 'openai': {
                    // Cloud API 引擎 - 使用 callbacks 对象
                    const engine = engineStore.getEngine();
                    if (!engine || !('updateConfig' in engine)) {
                        throw new Error('Cloud API 引擎未初始化');
                    }
                    await (engine as OpenAIEngine).streamChat(llmMessages, { onToken, onComplete, onError });
                    break;
                }

                default:
                    throw new Error(`未知引擎类型: ${engineStore.currentEngine}`);
            }
        } catch (error) {
            onError(error instanceof Error ? error : new Error('未知错误'));
        }
    }, [messages, isGenerating, status, activeChatPath, buildContextInfo, getSystemPrompt, searchFiles, engineStore]);

    /**
     * 加载聊天历史
     */
    const loadChatHistory = useCallback(async (chatPath: string): Promise<ChatMessage[]> => {
        setActiveChatPath(chatPath);

        // 统一从磁盘加载（不再区分文件和文件夹）
        if (!window.chat) return [];
        try {
            const history = await window.chat.load(chatPath) as ChatMessage[];
            // 过滤掉 content 为空的消息（防止空气泡）
            const loadedMessages = (history || []).filter(m => m.content && m.content.trim() !== '');
            setMessages(loadedMessages);
            logger.info('加载聊天记录:', chatPath, `(${loadedMessages.length} 条消息)`);
            return loadedMessages;
        } catch (error) {
            logger.error('加载聊天记录失败:', error);
            setMessages([]);
            return [];
        }
    }, []);

    /**
     * 中止生成
     */
    const abortGeneration = useCallback(() => {
        setIsGenerating(false);
        setMessages(prev => {
            const updated = [...prev];
            const lastMsg = updated[updated.length - 1];
            if (lastMsg && lastMsg.role === 'assistant') {
                lastMsg.isStreaming = false;
                if (!lastMsg.content) {
                    lastMsg.content = '(已取消)';
                }
            }
            return updated;
        });

        // 根据当前引擎调用不同的中止方法
        switch (engineStore.currentEngine) {
            case 'webllm': {
                const engine = engineStore.getEngine();
                if (engine && engine.abort) {
                    engine.abort();
                }
                break;
            }
            case 'ollama': {
                if (ollamaServiceRef.current) {
                    ollamaServiceRef.current.abort();
                }
                break;
            }
            case 'openai': {
                const engine = engineStore.getEngine();
                if (engine && typeof engine.abort === 'function') {
                    engine.abort();
                }
                break;
            }
        }
    }, [engineStore]);

    /**
     * 清空消息
     */
    const clearMessages = useCallback(() => {
        setMessages([]);
    }, []);

    /**
     * 重新下载当前 WebLLM 模型
     */
    const redownloadModel = useCallback(async () => {
        if (engineStore.currentEngine !== 'webllm' || !engineStore.selectedModel) return;

        logger.info('开始重新下载模型:', engineStore.selectedModel);

        try {
            // 1. 删除缓存
            await engineStore.deleteWebLLMModel(engineStore.selectedModel);

            // 2. 重新初始化（会触发下载）
            await engineStore.initWebLLM(engineStore.selectedModel);
        } catch (error) {
            logger.error('重新下载失败:', error);
            setErrorMessage('重新下载失败: ' + (error instanceof Error ? error.message : String(error)));
        }
    }, [engineStore]);

    /**
     * 重新检测
     */
    const retryDetection = useCallback(() => {
        detectAndInitialize();
    }, [detectAndInitialize]);

    /**
     * 切换 Ollama 模型
     */
    const handleSetSelectedOllamaModel = useCallback((model: string) => {
        setSelectedOllamaModel(model);
        setModelName(model);
        // 保存到 localStorage
        localStorage.setItem('zen-selected-ollama-model', model);
        // 同步更新 engineStore，确保 Vault 持久化和全局状态一致
        engineStore.selectModel(model);
        if (ollamaServiceRef.current) {
            ollamaServiceRef.current.setModel(model);
        }
    }, [engineStore]);

    /**
     * 卸载模型
     */
    const unloadModel = useCallback(() => {
        logger.info('卸载 Ollama 模型...');
        ollamaServiceRef.current = null;
        setStatus('detecting');
        setModelName('');
    }, []);

    /**
     * 注入消息
     */
    const injectMessage = useCallback((role: 'system' | 'user' | 'assistant', content: string) => {
        const newMessage: ChatMessage = {
            id: generateId(),
            role,
            content,
            timestamp: Date.now()
        };
        setMessages(prev => [...prev, newMessage]);
    }, []);

    // 启动时检测 - 只在组件挂载和引擎切换时执行
    // 移除 hasInitializedRef 检查，确保每次切换引擎都重新检测
    useEffect(() => {
        detectAndInitialize();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [engineStore.currentEngine]);

    return {
        status,
        modelName,
        loadProgress,
        errorMessage,
        ollamaModels,
        selectedOllamaModel,
        setSelectedOllamaModel: handleSetSelectedOllamaModel,
        messages,
        isGenerating,
        contextType,
        activeFilePath,
        activeFileName,
        activeFileContent,
        activeFolderName,
        activeFolderFiles,
        setActiveFileContext,
        setActiveFolderContext,
        sendMessage,
        abortGeneration,
        clearMessages,
        injectMessage,
        setMessages,
        retryDetection,
        loadChatHistory,
        unloadModel,
        refreshModels,
        pullModel,
        deleteModel,
        redownloadModel,
        cancelPull,
        downloadProgressMap
    };
}

export default useLLM;

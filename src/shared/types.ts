/**
 * 共享类型定义
 * 前后端（Electron 主进程 + 渲染进程）共用
 */

// ============ 应用设置 ============

export interface PromptTemplate {
    id: string
    name: string
    content: string
}

export interface AppSettings {
    // 外观
    theme: 'light' | 'dark' | 'tea'
    fontFamily: 'system' | 'serif'
    fontSize: number // 12-18

    // Ollama 配置
    ollamaBaseUrl: string
    ollamaEnabled: boolean

    // AI 策略
    preferredEngine: 'ollama' | 'webllm'
    autoFallback: boolean

    // 角色设定
    systemPrompt: string
    promptTemplates: PromptTemplate[]

    // 编辑器偏好
    defaultFormat: 'txt' | 'md'
    smartFormatConversion: boolean

    // 自动补齐配置
    autocompleteEnabled: boolean
    autocompletePrompt: string
    autocompleteDelay: number
    autocompleteUseRolePrompt: boolean
    autocompleteContextLength: number

    // 聊天记录管理
    chatRetentionDays: number
    chatMaxMessages: number
    chatMaxSizeKB: number
}

// ============ 文件系统 ============

export interface FileNode {
    name: string
    path: string
    isDirectory: boolean
    children?: FileNode[]
    extension?: string
    createdAt?: number
    modifiedAt?: number
}

export interface FileChangeEvent {
    type: 'add' | 'unlink' | 'change' | 'addDir' | 'unlinkDir'
    path: string
}

// ============ 聊天/消息 ============

export interface ChatMessage {
    id: string
    role: 'system' | 'user' | 'assistant'
    content: string
    timestamp: number
    isStreaming?: boolean
}

export interface LLMMessage {
    role: 'system' | 'user' | 'assistant'
    content: string
}

// ============ LLM 引擎 ============

export type EngineType = 'webllm' | 'ollama' | 'openai'

export type LLMStatus = 'detecting' | 'loading' | 'ready' | 'error'

export interface LoadProgress {
    progress: number
    text: string
    stage: 'download' | 'loading'
}

export interface OllamaModel {
    name: string
    size: number
    digest: string
    modified_at: string
    formattedSize?: string
}

// ============ 布局 ============

export type LayoutMode = 'three-col' | 'two-col' | 'one-col' | 'focus'

export type PreviewMode = 'edit' | 'preview' | 'split'

// ============ 颜色标签 ============

export type ColorKey = 'none' | 'red' | 'yellow' | 'green' | 'blue'

// ============ 工具函数 ============

export function generateId(): string {
    return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`
}

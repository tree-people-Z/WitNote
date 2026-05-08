/**
 * 统一日志工具
 * 生产环境自动抑制非关键日志，开发环境保留全部日志
 *
 * 使用方式：
 *   import { logger } from '../utils/logger'
 *   logger.info('消息')   // 开发环境输出，生产环境抑制
 *   logger.error('错误')  // 始终输出
 */

// 是否开发环境 - 通过检查 window 上的标志判断
let _isDev: boolean | null = null

function isDev(): boolean {
    if (_isDev !== null) return _isDev
    try {
        // Vite 环境
        if (typeof (window as any).__VITE_DEV__ !== 'undefined') {
            _isDev = (window as any).__VITE_DEV__ === true
            return _isDev
        }
    } catch {
        // ignore
    }
    // 默认：开发环境
    _isDev = true
    return _isDev
}

// 设置开发模式（供外部调用，例如在 main.tsx 中初始化）
export function setDevMode(dev: boolean): void {
    _isDev = dev
}

// 日志级别
type LogLevel = 'debug' | 'info' | 'warn' | 'error'

// 日志级别优先级（数字越大越重要）
const LEVEL_PRIORITY: Record<LogLevel, number> = {
    debug: 0,
    info: 1,
    warn: 2,
    error: 3,
}

// 当前最低输出级别（开发环境输出 debug+，生产环境输出 warn+）
function getMinLevel(): LogLevel {
    return isDev() ? 'debug' : 'warn'
}

// 判断是否应该输出
function shouldLog(level: LogLevel): boolean {
    return LEVEL_PRIORITY[level] >= LEVEL_PRIORITY[getMinLevel()]
}

// 格式化标签
function tag(level: LogLevel): string {
    const icons: Record<LogLevel, string> = {
        debug: '🔍',
        info: 'ℹ️',
        warn: '⚠️',
        error: '❌',
    }
    return icons[level]
}

export const logger = {
    debug: (...args: unknown[]) => {
        if (shouldLog('debug')) {
            console.debug(tag('debug'), ...args)
        }
    },

    info: (...args: unknown[]) => {
        if (shouldLog('info')) {
            console.log(tag('info'), ...args)
        }
    },

    warn: (...args: unknown[]) => {
        if (shouldLog('warn')) {
            console.warn(tag('warn'), ...args)
        }
    },

    error: (...args: unknown[]) => {
        // 错误始终输出
        console.error(tag('error'), ...args)
    },
}

export default logger

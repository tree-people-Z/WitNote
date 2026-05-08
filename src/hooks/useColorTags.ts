/**
 * 颜色标签系统
 * 使用 .zennote/color_tags.json 存储到用户文件夹
 * 统一颜色定义，使用 FileTree 的 ColorKey 类型
 */

import { useCallback } from 'react'
import type { ColorKey } from '../components/FileTree'
import { useVaultStorage } from './useVaultStorage'
import { logger } from '../utils/logger'

// 重新导出 ColorKey 类型方便使用
export type { ColorKey } from '../components/FileTree'

// 颜色配置 - 红黄绿蓝（与 FileTree.tsx 保持一致）
export const TAG_COLORS: { key: ColorKey; hex: string; name: string }[] = [
    { key: 'none', hex: 'transparent', name: '无' },
    { key: 'red', hex: '#ff453a', name: '红' },
    { key: 'yellow', hex: '#ffcc00', name: '黄' },
    { key: 'green', hex: '#30d158', name: '绿' },
    { key: 'blue', hex: '#007aff', name: '蓝' },
]

interface ColorTagsState {
    [path: string]: ColorKey
}

// 相对路径 (fs API 会自动加上 vaultPath)
const TAGS_FILE = '.zennote/color_tags.json'

export function useColorTags() {
    const {
        data: colorTags,
        isLoaded,
        setData: setColorTags,
        reload,
    } = useVaultStorage<ColorTagsState>({
        filePath: TAGS_FILE,
        defaultValue: {},
    })

    // 设置颜色标签
    const setColorTag = useCallback((path: string, color: ColorKey) => {
        setColorTags(prev => {
            const newTags = { ...prev }
            if (color === 'none') {
                delete newTags[path]
            } else {
                newTags[path] = color
            }
            return newTags
        })
    }, [setColorTags])

    // 获取颜色标签
    const getColorTag = useCallback((path: string): ColorKey => {
        return colorTags[path] || 'none'
    }, [colorTags])

    // 获取颜色 hex 值
    const getColorHex = useCallback((path: string): string => {
        const color = getColorTag(path)
        return TAG_COLORS.find(c => c.key === color)?.hex || 'transparent'
    }, [getColorTag])

    // 更新路径（当文件移动时调用）
    const updatePath = useCallback((oldPath: string, newPath: string) => {
        setColorTags(prev => {
            const color = prev[oldPath]
            if (color) {
                const newTags = { ...prev }
                delete newTags[oldPath]
                newTags[newPath] = color
                logger.info('🎨 颜色标签路径更新:', oldPath, '→', newPath)
                return newTags
            }
            return prev
        })
    }, [setColorTags])

    return {
        colorTags,
        isLoaded,
        setColorTag,
        getColorTag,
        getColorHex,
        updatePath,
        reload,
    }
}

export default useColorTags

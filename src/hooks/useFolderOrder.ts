/**
 * 文件夹排序和图钉存储
 * 使用相对路径存储 (fs API 会自动添加 vaultPath)
 */

import { useCallback } from 'react'
import { useVaultStorage } from './useVaultStorage'
import { logger } from '../utils/logger'

// 存储文件路径
const ORDER_FILE = '.zennote/folder_order.json'

// 排序数据：父路径 -> 子项路径数组（按顺序）
interface FolderOrderState {
    [parentPath: string]: string[]
}

// 存储结构
interface StorageData {
    folderOrder: FolderOrderState
    pinnedFiles: string[]  // 固定的文件路径列表
    expandedFolders: string[]  // 展开的文件夹路径列表
}

// 默认数据
const DEFAULT_DATA: StorageData = {
    folderOrder: {},
    pinnedFiles: [],
    expandedFolders: [],
}

export function useFolderOrder() {
    const {
        data: storageData,
        isLoaded,
        setData: setStorageData,
        reload,
    } = useVaultStorage<StorageData>({
        filePath: ORDER_FILE,
        defaultValue: DEFAULT_DATA,
        // 兼容旧格式：旧格式直接是 folderOrder 对象
        migrate: (data: unknown): StorageData => {
            if (data && typeof data === 'object' && !('folderOrder' in data)) {
                return {
                    folderOrder: data as FolderOrderState,
                    pinnedFiles: [],
                    expandedFolders: [],
                }
            }
            return data as StorageData
        },
    })

    const { folderOrder, pinnedFiles, expandedFolders } = storageData

    // 保存数据
    const saveData = useCallback(async (
        order: FolderOrderState,
        pinned: string[],
        expanded: string[]
    ) => {
        await setStorageData({ folderOrder: order, pinnedFiles: pinned, expandedFolders: expanded })
    }, [setStorageData])

    // 设置排序（针对特定父目录）
    const setOrder = useCallback((parentPath: string, orderedPaths: string[]) => {
        const newOrder = { ...folderOrder, [parentPath]: orderedPaths }
        saveData(newOrder, pinnedFiles, expandedFolders)
    }, [saveData, folderOrder, pinnedFiles, expandedFolders])

    // 获取排序数组
    const getOrder = useCallback((parentPath: string): string[] => {
        return folderOrder[parentPath] || []
    }, [folderOrder])

    // 切换图钉状态（同时更新排序列表，置顶时移至首位）
    const togglePin = useCallback((filePath: string, parentKey?: string) => {
        const isPinning = !pinnedFiles.includes(filePath)

        // 更新图钉列表
        const newPinned = isPinning
            ? [filePath, ...pinnedFiles.filter(p => p !== filePath)]  // 置顶到首位
            : pinnedFiles.filter(p => p !== filePath)

        // 如果是置顶操作且有 parentKey，同时更新排序列表
        if (isPinning && parentKey) {
            const order = folderOrder[parentKey] || []
            // 将文件移至排序列表首位
            const newOrderList = [filePath, ...order.filter(p => p !== filePath)]
            const newOrder = { ...folderOrder, [parentKey]: newOrderList }
            saveData(newOrder, newPinned, expandedFolders)
            logger.info('📌 图钉置顶:', filePath, '→ 移至', parentKey, '首位')
        } else {
            saveData(folderOrder, newPinned, expandedFolders)
            logger.info('📌 图钉切换:', filePath, isPinning ? '固定' : '取消固定')
        }
    }, [saveData, folderOrder, pinnedFiles, expandedFolders])

    // 检查是否固定
    const isPinned = useCallback((filePath: string): boolean => {
        return pinnedFiles.includes(filePath)
    }, [pinnedFiles])

    // 对节点数组应用排序
    const applyOrder = useCallback(<T extends { path: string }>(parentPath: string, items: T[]): T[] => {
        const order = folderOrder[parentPath]
        if (!order || order.length === 0) {
            return items
        }

        // 根据保存的顺序排序
        return [...items].sort((a, b) => {
            const indexA = order.indexOf(a.path)
            const indexB = order.indexOf(b.path)

            // 不在列表中的放到最后
            if (indexA === -1 && indexB === -1) return 0
            if (indexA === -1) return 1
            if (indexB === -1) return -1

            return indexA - indexB
        })
    }, [folderOrder])

    // 更新图钉路径（当文件移动时调用）
    const updatePinnedPath = useCallback((oldPath: string, newPath: string) => {
        const index = pinnedFiles.indexOf(oldPath)
        if (index !== -1) {
            const newPinned = [...pinnedFiles]
            newPinned[index] = newPath
            saveData(folderOrder, newPinned, expandedFolders)
            logger.info('📌 图钉路径更新:', oldPath, '→', newPath)
        }
    }, [saveData, folderOrder, pinnedFiles, expandedFolders])

    // 更新排序列表中的路径（当文件移动时调用）
    const updateOrderPath = useCallback((oldPath: string, newPath: string, oldParentKey: string, newParentKey: string) => {
        const newOrder = { ...folderOrder }

        // 从旧父目录移除
        if (newOrder[oldParentKey]) {
            newOrder[oldParentKey] = newOrder[oldParentKey].filter(p => p !== oldPath)
        }

        // 添加到新父目录
        if (!newOrder[newParentKey]) {
            newOrder[newParentKey] = []
        }
        if (!newOrder[newParentKey].includes(newPath)) {
            newOrder[newParentKey].unshift(newPath)  // 添加到开头
        }

        saveData(newOrder, pinnedFiles, expandedFolders)
        logger.info('📂 排序路径更新:', oldPath, '→', newPath)
    }, [saveData, pinnedFiles, expandedFolders])

    // 检查文件夹是否展开
    const isExpanded = useCallback((folderPath: string): boolean => {
        return expandedFolders.includes(folderPath)
    }, [expandedFolders])

    // 切换文件夹展开状态
    const toggleExpanded = useCallback((folderPath: string) => {
        const newExpanded = expandedFolders.includes(folderPath)
            ? expandedFolders.filter(p => p !== folderPath)
            : [...expandedFolders, folderPath]
        saveData(folderOrder, pinnedFiles, newExpanded)
    }, [saveData, folderOrder, pinnedFiles])

    // 展开指定文件夹（确保展开，不是切换）
    const expandFolder = useCallback((folderPath: string) => {
        if (expandedFolders.includes(folderPath)) {
            return  // 已展开，不变
        }
        const newExpanded = [...expandedFolders, folderPath]
        saveData(folderOrder, pinnedFiles, newExpanded)
    }, [saveData, folderOrder, pinnedFiles])

    // 展开到指定文件路径（展开所有父级文件夹）
    const expandToPath = useCallback((filePath: string) => {
        // 从文件路径提取所有父文件夹路径
        const parts = filePath.split('/')
        const parentPaths: string[] = []

        // 构建所有父路径（不包括文件本身）
        for (let i = 1; i < parts.length; i++) {
            parentPaths.push(parts.slice(0, i).join('/'))
        }

        if (parentPaths.length === 0) return  // 根目录文件无需展开

        const needToExpand = parentPaths.filter(p => !expandedFolders.includes(p))
        if (needToExpand.length === 0) {
            return  // 所有父级已展开
        }
        const newExpanded = [...expandedFolders, ...needToExpand]
        saveData(folderOrder, pinnedFiles, newExpanded)
    }, [saveData, folderOrder, pinnedFiles])

    return {
        folderOrder,
        pinnedFiles,
        expandedFolders,
        isLoaded,
        setOrder,
        getOrder,
        applyOrder,
        togglePin,
        isPinned,
        updatePinnedPath,
        updateOrderPath,
        isExpanded,
        toggleExpanded,
        expandFolder,
        expandToPath,
        reload,
    }
}

export default useFolderOrder

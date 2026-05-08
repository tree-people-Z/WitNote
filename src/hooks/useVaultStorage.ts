/**
 * useVaultStorage Hook
 * 通用的 Vault 存储 Hook，封装了从 vault 读取/写入 JSON 文件、监听 vault 变化等逻辑
 * 减少 useColorTags 和 useFolderOrder 中的重复代码
 */

import { useState, useEffect, useCallback } from 'react'
import { logger } from '../utils/logger'

interface UseVaultStorageOptions<T> {
    /** 存储文件的相对路径（相对于 vault 根目录） */
    filePath: string
    /** 默认值（文件不存在时使用） */
    defaultValue: T
    /** 数据迁移函数（用于兼容旧格式） */
    migrate?: (data: unknown) => T
}

type SetDataFunction<T> = (prev: T) => T

interface UseVaultStorageReturn<T> {
    /** 当前数据 */
    data: T
    /** 是否已加载完成 */
    isLoaded: boolean
    /** 更新数据并保存到 vault（支持直接值或函数式更新） */
    setData: (newData: T | SetDataFunction<T>) => Promise<void>
    /** 手动重新加载 */
    reload: () => void
}

export function useVaultStorage<T>(
    options: UseVaultStorageOptions<T>
): UseVaultStorageReturn<T> {
    const { filePath, defaultValue, migrate } = options
    const [data, setDataState] = useState<T>(defaultValue)
    const [isLoaded, setIsLoaded] = useState(false)

    // 加载数据的核心逻辑
    const loadData = useCallback(async () => {
        try {
            if (window.fs) {
                const vaultPath = await window.fs.getVaultPath()
                if (vaultPath) {
                    try {
                        const content = await window.fs.readFile(filePath)
                        const parsed = JSON.parse(content)
                        // 如果有迁移函数，执行数据迁移
                        const result = migrate ? migrate(parsed) : (parsed as T)
                        setDataState(result)
                        logger.info(`📂 数据已加载: ${filePath}`)
                    } catch {
                        // 文件不存在，使用默认值
                        setDataState(defaultValue)
                    }
                } else {
                    // 没有连接 vault，清空状态
                    setDataState(defaultValue)
                }
            }
        } catch (error) {
            logger.error(`加载数据失败 (${filePath}):`, error)
            setDataState(defaultValue)
        }
        setIsLoaded(true)
    }, [filePath, defaultValue, migrate])

    // 初始加载
    useEffect(() => {
        loadData()
    }, [loadData])

    // 监听 vault 变化事件
    useEffect(() => {
        const handleVaultChange = () => {
            logger.info(`🔄 检测到 Vault 变化，重新加载: ${filePath}`)
            loadData()
        }
        window.addEventListener('vault-changed', handleVaultChange)
        return () => {
            window.removeEventListener('vault-changed', handleVaultChange)
        }
    }, [loadData, filePath])

    // 保存数据
    const saveData = useCallback(async (newData: T) => {
        try {
            if (window.fs) {
                await window.fs.writeFile(filePath, JSON.stringify(newData, null, 2))
            }
        } catch (error) {
            logger.error(`保存数据失败 (${filePath}):`, error)
        }
    }, [filePath])

    // 更新数据并保存（支持直接值或函数式更新）
    const setData = useCallback(async (newData: T | SetDataFunction<T>) => {
        const resolvedData = typeof newData === 'function'
            ? (newData as SetDataFunction<T>)(data)
            : newData
        setDataState(resolvedData)
        await saveData(resolvedData)
    }, [saveData, data])

    // 手动重新加载
    const reload = useCallback(() => {
        loadData()
    }, [loadData])

    return {
        data,
        isLoaded,
        setData,
        reload,
    }
}

export default useVaultStorage

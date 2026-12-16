// Darmowy utwór (bez karty): null = pełna wersja, obiekt = konto bez subskrypcji, z jednym utworem.
import { createContext, useContext } from 'react'
import type { FreeStatus } from '../lib/api'

export const FreeCtx = createContext<FreeStatus | null>(null)
export const useFree = () => useContext(FreeCtx)
export const planPath = (projectId?: string) => (projectId ? `/plan?from=${encodeURIComponent(`/p/${projectId}`)}` : '/plan')

import Dexie, { type Table } from 'dexie'
import {
  FileProposalStatus,
  McpTransportType,
  SessionStatus,
  type FileProposalStatus as FileProposalStatusType,
  type McpTransportType as McpTransportTypeValue,
  type SessionStatus as SessionStatusType,
} from '../enums'
import { clearSessionPrimaryApiKey, getLlmConfig } from '../llm/llm-config'
import { getPersistentEngram, resetEngramMemoryDatabase } from './engram-memory'
import { CHECKPOINT_DB_NAME, getSharedIndexedDBSaver } from './indexeddb-saver'
import { resetWebGuidanceDatabase } from './web-guidance-manager'
import type { Phase0ThreeStepData, SdlcPhase } from '../agent/sdlc-state'

export interface AgentSession {
  id?: number
  threadId: string
  title: string
  goal: string
  workspaceName: string
  workspacePath?: string
  skill: string
  status: SessionStatusType
  currentPhase?: SdlcPhase
  phase0Data?: Phase0ThreeStepData
  turnsUsed: number
  maxTurns: number
  tokensUsed: number
  maxTokenBudget: number
  model: string
  createdAt: string
  updated: string
}

export interface StoredChatMessage {
  id?: number
  sessionId: number
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  thought?: string
  toolName?: string
  toolCallId?: string
  tokenUsage?: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
  }
  phaseName?: string
  createdAt: string
}

export interface StoredFileWriteProposal {
  id?: number
  sessionId: number
  path: string
  originalContent: string
  proposedContent: string
  reason: string
  status: FileProposalStatusType
  createdAt: string
}

export interface StoredWorkspaceHandle {
  id: string // 'active-workspace' or `session-${id}`
  name: string
  path?: string
  handle: FileSystemDirectoryHandle
  updatedAt: string
}

export type McpServerAuthStatus = 'none' | 'pending_approval' | 'authorized' | 'failed'

export interface StoredWorkspaceAuthToken {
  token: string
  agentId?: string
  authorizedAt: string
}

export interface StoredMcpServer {
  id?: number
  name: string
  url: string
  transport: McpTransportTypeValue
  enabled: boolean
  authToken?: string
  /** Tokens Bearer de Tether aislados por carpeta de workspace normalizada */
  authTokensByWorkspace?: Record<string, StoredWorkspaceAuthToken>
  agentId?: string
  agentName?: string
  /** @deprecated Ya no se usa para Tether; cada sesión define su propio workspace */
  workspace?: string
  authStatus?: McpServerAuthStatus
  createdAt: string
}

class LocalLoopDatabase extends Dexie {
  sessions!: Table<AgentSession, number>
  messages!: Table<StoredChatMessage, number>
  fileProposals!: Table<StoredFileWriteProposal, number>
  workspaceHandles!: Table<StoredWorkspaceHandle, string>
  mcpServers!: Table<StoredMcpServer, number>

  constructor() {
    super('localloop-app-db')
    this.version(1).stores({
      sessions: '++id, threadId, status, updated',
      messages: '++id, sessionId, createdAt',
      fileProposals: '++id, sessionId, status, [sessionId+path]',
      workspaceHandles: 'id, updatedAt',
      mcpServers: '++id, name, enabled',
    })
  }
}

const hasIndexedDb = typeof indexedDB !== 'undefined'
const database = hasIndexedDb ? new LocalLoopDatabase() : undefined

// Fallback in-memory stores for Node unit test environments
const memSessions: AgentSession[] = []
const memMessages: StoredChatMessage[] = []
const memProposals: StoredFileWriteProposal[] = []
const memHandles = new Map<string, StoredWorkspaceHandle>()
const memMcpServers: StoredMcpServer[] = []
let memAutoId = 1

export async function listSessions(): Promise<AgentSession[]> {
  if (database) {
    const all = await database.sessions.toArray()
    for (const s of all) {
      if ((!s.tokensUsed || s.tokensUsed === 0) && s.id) {
        const msgs = await database.messages.where('sessionId').equals(s.id).toArray()
        const total = msgs.reduce((acc, m) => acc + (m.tokenUsage?.totalTokens || 0), 0)
        if (total > 0) {
          s.tokensUsed = total
          await database.sessions.update(s.id, { tokensUsed: total })
        }
      }
    }
    return all.sort((a, b) => b.updated.localeCompare(a.updated))
  }
  for (const s of memSessions) {
    if ((!s.tokensUsed || s.tokensUsed === 0) && s.id) {
      const msgs = memMessages.filter((m) => m.sessionId === s.id)
      const total = msgs.reduce((acc, m) => acc + (m.tokenUsage?.totalTokens || 0), 0)
      if (total > 0) {
        s.tokensUsed = total
      }
    }
  }
  return [...memSessions].sort((a, b) => b.updated.localeCompare(a.updated))
}

export async function getSessionById(id: number): Promise<AgentSession | undefined> {
  if (database) return database.sessions.get(id)
  return memSessions.find((s) => s.id === id)
}

export async function createSession(input: {
  title: string
  goal: string
  workspaceName?: string
  workspacePath?: string
  skill?: string
  threadId?: string
}): Promise<number> {
  const now = new Date().toISOString()
  const config = getLlmConfig()
  const generatedGuid = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2, 10)
  const session: AgentSession = {
    threadId: input.threadId?.trim() || `session-${generatedGuid}`,
    title: input.title.trim(),
    goal: input.goal.trim(),
    workspaceName: input.workspaceName?.trim() || 'Workspace local',
    workspacePath: input.workspacePath?.trim() || undefined,
    skill: input.skill || 'ProjectRigor_Interviewer',
    status: SessionStatus.IDLE,
    turnsUsed: 0,
    maxTurns: config.maxTurns,
    tokensUsed: 0,
    maxTokenBudget: config.maxTokenBudget,
    model: config.model,
    createdAt: now,
    updated: now,
  }

  let sessionId: number
  if (database) {
    sessionId = await database.sessions.add(session)
  } else {
    sessionId = memAutoId++
    memSessions.push({ ...session, id: sessionId })
  }

  if (input.goal.trim().length > 0) {
    await appendSessionMessage({
      sessionId,
      role: 'user',
      content: input.goal.trim(),
    })
  }

  return sessionId
}

export async function updateSessionTitle(id: number, title: string): Promise<void> {
  const updated = new Date().toISOString()
  if (database) {
    await database.sessions.update(id, { title: title.trim(), updated })
    return
  }
  const target = memSessions.find((s) => s.id === id)
  if (target) {
    target.title = title.trim()
    target.updated = updated
  }
}

export async function updateSessionMetrics(
  id: number,
  changes: Partial<Pick<AgentSession, 'status' | 'turnsUsed' | 'tokensUsed' | 'workspaceName' | 'workspacePath' | 'model' | 'title' | 'skill' | 'currentPhase' | 'phase0Data'>>,
): Promise<void> {
  const updated = new Date().toISOString()
  if (database) {
    await database.sessions.update(id, { ...changes, updated })
    return
  }
  const target = memSessions.find((s) => s.id === id)
  if (target) {
    Object.assign(target, changes, { updated })
  }
}

export async function deleteSession(id: number): Promise<void> {
  const session = await getSessionById(id)
  if (session?.threadId) {
    await getSharedIndexedDBSaver().deleteThread(session.threadId)
  }
  if (database) {
    await database.transaction('rw', database.sessions, database.messages, database.fileProposals, async () => {
      await database.sessions.delete(id)
      await database.messages.where('sessionId').equals(id).delete()
      await database.fileProposals.where('sessionId').equals(id).delete()
    })
    return
  }
  const idx = memSessions.findIndex((s) => s.id === id)
  if (idx >= 0) memSessions.splice(idx, 1)
}

/**
 * Reinicia completamente el ciclo agéntico de una sesión desde cero:
 * 1. Purga los checkpoints en IndexedDBSaver del thread anterior.
 * 2. Asigna un nuevo threadId único para garantizar aislamiento total en LangGraph.
 * 3. Purga el historial de mensajes de chat y propuestas de ficheros de la sesión.
 * 4. Restablece la fase a Fase 0 (Descubrimiento), turnos y tokens a 0, y estado a IDLE.
 * 5. Inserta un mensaje de inicialización limpio para arrancar el descubrimiento desde cero.
 */
export async function resetSessionFromScratch(
  id: number,
  newGoal?: string,
): Promise<AgentSession | undefined> {
  const session = await getSessionById(id)
  if (!session) return undefined

  if (session.threadId) {
    try {
      await getSharedIndexedDBSaver().deleteThread(session.threadId)
    } catch {
      // Ignore if thread checkpoints were already empty
    }
  }

  const generatedGuid =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2, 10)
  const newThreadId = `session-${generatedGuid}`
  const now = new Date().toISOString()
  const initialGoal = newGoal ?? session.goal ?? 'Definición y elaboración de software con SDLC Graph'

  if (database) {
    await database.transaction('rw', database.sessions, database.messages, database.fileProposals, async () => {
      await database.messages.where('sessionId').equals(id).delete()
      await database.fileProposals.where('sessionId').equals(id).delete()
      await database.sessions.update(id, {
        threadId: newThreadId,
        status: SessionStatus.IDLE,
        currentPhase: '0_DISCOVERY_RIGOR',
        turnsUsed: 0,
        tokensUsed: 0,
        goal: initialGoal,
        phase0Data: session.phase0Data,
        updated: now,
      })
    })
  } else {
    for (let i = memMessages.length - 1; i >= 0; i--) {
      if (memMessages[i].sessionId === id) {
        memMessages.splice(i, 1)
      }
    }
    for (let i = memProposals.length - 1; i >= 0; i--) {
      if (memProposals[i].sessionId === id) {
        memProposals.splice(i, 1)
      }
    }
    const target = memSessions.find((s) => s.id === id)
    if (target) {
      target.threadId = newThreadId
      target.status = SessionStatus.IDLE
      target.currentPhase = '0_DISCOVERY_RIGOR'
      target.turnsUsed = 0
      target.tokensUsed = 0
      target.goal = initialGoal
      target.phase0Data = session.phase0Data
      target.updated = now
    }
  }

  await appendSessionMessage({
    sessionId: id,
    role: 'user',
    content: initialGoal,
  })

  return getSessionById(id)
}

export async function listSessionMessages(sessionId: number): Promise<StoredChatMessage[]> {
  if (database) {
    const msgs = await database.messages.where('sessionId').equals(sessionId).toArray()
    return msgs.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }
  return memMessages.filter((m) => m.sessionId === sessionId)
}

export async function appendSessionMessage(
  msg: Omit<StoredChatMessage, 'id' | 'createdAt'>,
): Promise<number> {
  const entry: StoredChatMessage = {
    ...msg,
    createdAt: new Date().toISOString(),
  }
  const addedTokens = msg.tokenUsage?.totalTokens || 0
  if (database) {
    const id = await database.messages.add(entry)
    const currentSession = await database.sessions.get(msg.sessionId)
    const newTokens = (currentSession?.tokensUsed || 0) + addedTokens
    await database.sessions.update(msg.sessionId, {
      updated: entry.createdAt,
      tokensUsed: newTokens,
    })
    return id
  }
  const id = memAutoId++
  memMessages.push({ ...entry, id })
  const target = memSessions.find((s) => s.id === msg.sessionId)
  if (target) {
    target.updated = entry.createdAt
    target.tokensUsed = (target.tokensUsed || 0) + addedTokens
  }
  return id
}

export async function listFileProposals(sessionId?: number): Promise<StoredFileWriteProposal[]> {
  if (database) {
    const rows =
      sessionId !== undefined
        ? await database.fileProposals.where('sessionId').equals(sessionId).toArray()
        : await database.fileProposals.toArray()
    return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }
  return memProposals.filter((p) => sessionId === undefined || p.sessionId === sessionId)
}

export async function createFileProposal(
  input: Omit<StoredFileWriteProposal, 'id' | 'createdAt'>,
): Promise<number> {
  const row: StoredFileWriteProposal = {
    ...input,
    createdAt: new Date().toISOString(),
  }
  if (database) {
    return database.fileProposals.add(row)
  }
  const id = memAutoId++
  memProposals.push({ ...row, id })
  return id
}

export async function updateFileProposalStatus(
  id: number,
  status: FileProposalStatusType,
): Promise<StoredFileWriteProposal | undefined> {
  if (database) {
    await database.fileProposals.update(id, { status })
    return database.fileProposals.get(id)
  }
  const target = memProposals.find((p) => p.id === id)
  if (target) target.status = status
  return target
}

export async function saveWorkspaceHandle(
  handle: FileSystemDirectoryHandle,
  key = 'active-workspace',
  path?: string,
): Promise<void> {
  const row: StoredWorkspaceHandle = {
    id: key,
    name: handle.name,
    path: path?.trim() || undefined,
    handle,
    updatedAt: new Date().toISOString(),
  }
  if (database) {
    await database.workspaceHandles.put(row)
    return
  }
  memHandles.set(key, row)
}

export async function getSavedWorkspaceHandle(
  key = 'active-workspace',
): Promise<StoredWorkspaceHandle | undefined> {
  if (database) {
    return database.workspaceHandles.get(key)
  }
  return memHandles.get(key)
}

export async function listMcpServers(): Promise<StoredMcpServer[]> {
  if (database) {
    return database.mcpServers.toArray()
  }
  return [...memMcpServers]
}

export async function addMcpServer(input: {
  name: string
  url: string
  transport?: McpTransportTypeValue
  authToken?: string
  agentId?: string
  agentName?: string
  workspace?: string
  authStatus?: McpServerAuthStatus
}): Promise<number> {
  const generatedGuid =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10)
  const row: StoredMcpServer = {
    name: input.name.trim(),
    url: input.url.trim(),
    transport: input.transport ?? McpTransportType.SSE,
    enabled: true,
    authToken: input.authToken,
    agentId: input.agentId ?? `localloop-agent-${generatedGuid}`,
    agentName: input.agentName ?? 'LocalLoop SDLC Agent',
    workspace: input.workspace,
    authStatus: input.authStatus ?? 'none',
    createdAt: new Date().toISOString(),
  }
  if (database) {
    return database.mcpServers.add(row)
  }
  const id = memAutoId++
  memMcpServers.push({ ...row, id })
  return id
}

export async function updateMcpServer(
  id: number,
  changes: Partial<Omit<StoredMcpServer, 'id' | 'createdAt'>>,
): Promise<void> {
  if (database) {
    await database.mcpServers.update(id, changes)
    return
  }
  const target = memMcpServers.find((s) => s.id === id)
  if (target) {
    Object.assign(target, changes)
  }
}

export async function deleteMcpServer(id: number): Promise<void> {
  if (database) {
    await database.mcpServers.delete(id)
    return
  }
  const idx = memMcpServers.findIndex((s) => s.id === id)
  if (idx >= 0) memMcpServers.splice(idx, 1)
}

export async function getDashboardKpis(): Promise<{
  activeSessions: number
  pendingApprovals: number
  engramMemories: number
}> {
  const [sessions, proposals] = await Promise.all([listSessions(), listFileProposals()])
  const activeSessions = sessions.filter(
    (s) => s.status !== SessionStatus.COMPLETED && s.status !== SessionStatus.BUDGET_EXCEEDED,
  ).length
  const pendingApprovals = proposals.filter((p) => p.status === FileProposalStatus.PENDING).length

  let engramMemories = 0
  try {
    const engram = getPersistentEngram()
    const results = await engram.search({ query: '', limit: 200 })
    engramMemories = results.length
  } catch {
    engramMemories = 0
  }

  return { activeSessions, pendingApprovals, engramMemories }
}

export async function resetDatabaseAndCache(): Promise<void> {
  try {
    if (database) await database.delete()
    await Dexie.delete(CHECKPOINT_DB_NAME)
    await resetEngramMemoryDatabase()
    await resetWebGuidanceDatabase()
  } catch (err) {
    console.warn('[DB] Error eliminando bases de datos Dexie:', err)
  }

  try {
    if (typeof window !== 'undefined' && 'caches' in window) {
      const cacheKeys = await caches.keys()
      await Promise.all(cacheKeys.map((key) => caches.delete(key)))
    }
  } catch (err) {
    console.warn('[DB] Error eliminando caches:', err)
  }

  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations()
      await Promise.all(registrations.map((reg) => reg.unregister()))
    }
  } catch (err) {
    console.warn('[DB] Error desregistrando service workers:', err)
  }

  try {
    clearSessionPrimaryApiKey()
    if (typeof localStorage !== 'undefined') localStorage.clear()
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
  } catch (err) {
    console.warn('[DB] Error limpiando storage:', err)
  }

  if (typeof window !== 'undefined') {
    window.location.reload()
  }
}

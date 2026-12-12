import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { api, getToken } from '../api/client'
import type { RealtimeMessage } from '../api/types'
import { useAuth } from '../auth/AuthContext'

type Handler = (message: RealtimeMessage) => void
type ConnectionStatus = 'connecting' | 'open' | 'closed'

interface RealtimeContextValue {
  status: ConnectionStatus
  subscribe: (mapId: string, handler: Handler) => () => void
}

const RealtimeContext = createContext<RealtimeContextValue | null>(null)

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const [status, setStatus] = useState<ConnectionStatus>('closed')
  const handlers = useRef(new Map<string, Set<Handler>>())
  const activeMap = useRef('')
  const socket = useRef<WebSocket | null>(null)
  const retryTimer = useRef<number | null>(null)
  const attempt = useRef(0)
  const disposed = useRef(false)

  const dispatch = useCallback((message: RealtimeMessage) => {
    const targets = new Set<Handler>()
    for (const [key, set] of handlers.current) {
      if (key === '' || key === message.map_id || message.map_id === '') {
        for (const handler of set) targets.add(handler)
      }
    }
    for (const handler of targets) handler(message)
  }, [])

  const sendSubscribe = useCallback((mapId: string) => {
    const ws = socket.current
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'subscribe', map_id: mapId }))
    }
  }, [])

  useEffect(() => {
    disposed.current = false
    if (!user || !getToken()) {
      setStatus('closed')
      return
    }

    const connect = async () => {
      if (disposed.current || !getToken()) return
      setStatus('connecting')
      try {
        const { ticket } = await api.wsTicket()
        if (disposed.current) return
        const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws'
        const ws = new WebSocket(
          `${scheme}://${window.location.host}/api/v1/ws?ticket=${encodeURIComponent(ticket)}`,
        )
        socket.current = ws
        ws.onopen = () => {
          if (disposed.current) {
            ws.close()
            return
          }
          attempt.current = 0
          setStatus('open')
          sendSubscribe(activeMap.current)
        }
        ws.onmessage = (event) => {
          try {
            dispatch(JSON.parse(event.data as string) as RealtimeMessage)
          } catch {
            // Ignore malformed frames.
          }
        }
        ws.onclose = () => {
          socket.current = null
          setStatus('closed')
          if (disposed.current) return
          attempt.current = Math.min(attempt.current + 1, 6)
          const delay = Math.min(1000 * 2 ** attempt.current, 15000)
          retryTimer.current = window.setTimeout(connect, delay)
        }
        ws.onerror = () => ws.close()
      } catch {
        if (disposed.current) return
        setStatus('closed')
        attempt.current = Math.min(attempt.current + 1, 6)
        retryTimer.current = window.setTimeout(connect, Math.min(1000 * 2 ** attempt.current, 15000))
      }
    }

    connect()
    return () => {
      disposed.current = true
      if (retryTimer.current) window.clearTimeout(retryTimer.current)
      if (socket.current) {
        socket.current.onclose = null
        socket.current.close()
        socket.current = null
      }
    }
  }, [user, dispatch, sendSubscribe])

  const subscribe = useCallback(
    (mapId: string, handler: Handler) => {
      let set = handlers.current.get(mapId)
      if (!set) {
        set = new Set()
        handlers.current.set(mapId, set)
      }
      set.add(handler)
      if (activeMap.current !== mapId) {
        activeMap.current = mapId
        sendSubscribe(mapId)
      }
      return () => {
        const current = handlers.current.get(mapId)
        if (current) {
          current.delete(handler)
          if (current.size === 0) handlers.current.delete(mapId)
        }
      }
    },
    [sendSubscribe],
  )

  const value = useMemo(() => ({ status, subscribe }), [status, subscribe])
  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>
}

export function useRealtime(): RealtimeContextValue {
  const value = useContext(RealtimeContext)
  if (!value) throw new Error('useRealtime must be used inside RealtimeProvider')
  return value
}

declare module 'claude-code' {
  interface PluginState {
    yah: { filter: Shaped<string>; view: Shaped<string>; everyRole: Shaped<boolean>; personTurn: Shaped<number>; stack: Shaped<{ path: string; kind: string; content: string; parent?: string }[]>; announced: Shaped<Record<string, number>>; toldUnread: Shaped<Record<string, { upTo: number; unread: number }>>; waitingSince: Shaped<Record<string, number>>; askedContexts: Shaped<Record<string, string>>; opened: Shaped<boolean>; turnOn: Shaped<number>; awaits: Shaped<{ sid: string; pid: number; at: number; agents: string[]; hasProcess: boolean; hasOther: boolean; wakeAt?: number } | null>; pendingBand: Shaped<{ org?: string; id: number; key: string; at: number; subject: string; said: string; upTo: number; gesture: 'read' | 'choice' | 'close' | 'hand' | 'putoff'; until?: string; choice?: number; status?: 'faite' | 'abandonnee'; result?: string; version?: number; isFinal?: boolean }[]> }
  }
}

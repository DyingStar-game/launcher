import * as fs from 'fs'
import { DOWNLOAD_RECONNECT } from '../../config/constants'

/** What the download watchdog remembers across the connections of one download (ADR 0039). */
export type ConnectionWatch = {
  /** Speed of the connection replaced for slowness, until the next one is measured. */
  replacedRate: number | null
  /** False once a new connection did not help: the player's line is the limit. */
  replaceWhenSlow: boolean
  /** Connections in a row that received nothing (stalled, dropped or refused). */
  stalls: number
}

/** A watch for a download that starts. */
export function newWatch(): ConnectionWatch {
  return { replacedRate: null, replaceWhenSlow: true, stalls: 0 }
}

/** How one connection ended: all it had to give is there, or a new connection must resume it. */
export type ConnectionOutcome = 'complete' | 'reconnect'

type Reception = {
  stream: NodeJS.ReadableStream & { destroy(): void }
  filePath: string
  /** Whether what is received goes after what the file holds, or replaces it. */
  append: boolean
  watch: ConnectionWatch
  signal: AbortSignal
  /** Whether a new connection can go on from what is on disk: a slow one is then replaced. */
  canResume: boolean
  /** Called with each chunk; gives what to write of it. */
  onChunk: (chunk: Buffer) => Buffer
}

/**
 * Writes what a connection receives to a file. A connection that stalls, drops, or turns slow is
 * closed, for a new one to resume (ADR 0039); `signal` stops it, leaving what was received on disk.
 */
export function receive(reception: Reception): Promise<ConnectionOutcome> {
  const { stream, filePath, append, watch, signal, canResume, onChunk } = reception
  const writer = fs.createWriteStream(filePath, { flags: append ? 'a' : 'w' })

  return new Promise<ConnectionOutcome>((resolve, reject) => {
    let stopped = false
    let failure: unknown = null
    let outcome: ConnectionOutcome = 'complete'
    let received = 0
    // Bytes received over time; the first sample is the latest one at least a window old
    const samples = [{ at: Date.now(), bytes: 0 }]

    const onAbort = (): void => fail(signal.reason)
    const watchdog = setInterval(() => {
      const now = Date.now()
      samples.push({ at: now, bytes: received })
      while (samples.length > 1 && now - samples[1].at >= DOWNLOAD_RECONNECT.windowMs) {
        samples.shift()
      }
      const oldest = samples[0]
      if (now - oldest.at < DOWNLOAD_RECONNECT.windowMs) return
      const rate = ((received - oldest.bytes) * 1000) / (now - oldest.at)
      if (rate === 0) {
        replaceConnection()
        return
      }
      if (watch.replacedRate !== null) {
        // The first measure since a reconnection for slowness: did it help?
        if (rate < watch.replacedRate * DOWNLOAD_RECONNECT.speedUpFactor) {
          watch.replaceWhenSlow = false
        }
        watch.replacedRate = null
        return
      }
      if (rate < DOWNLOAD_RECONNECT.slowBytesPerSecond && watch.replaceWhenSlow && canResume) {
        watch.replacedRate = rate
        replaceConnection()
      }
    }, DOWNLOAD_RECONNECT.checkEveryMs)

    // The file is closed before settling, so it can be resumed or deleted right away
    const stop = (): void => {
      stopped = true
      stream.destroy()
      writer.end()
    }
    const fail = (err: unknown): void => {
      if (stopped) return
      failure = err
      stop()
    }
    /** Closes this connection: the download goes on over a new one, from what is on disk. */
    const replaceConnection = (): void => {
      if (stopped) return
      outcome = 'reconnect'
      stop()
    }
    writer.on('close', () => {
      clearInterval(watchdog)
      signal.removeEventListener('abort', onAbort)
      if (received > 0) watch.stalls = 0
      else if (outcome === 'reconnect') watch.stalls += 1
      if (failure === null) resolve(outcome)
      else reject(failure)
    })
    writer.on('error', fail)
    // A connection reset or dropped mid-way: a new one resumes from what was received
    stream.on('error', replaceConnection)
    signal.addEventListener('abort', onAbort, { once: true })

    stream.on('data', (chunk: Buffer) => {
      if (stopped) return
      received += chunk.length
      if (!writer.write(onChunk(chunk))) {
        stream.pause()
        writer.once('drain', () => stream.resume())
      }
    })

    let ended = false
    stream.on('end', () => {
      ended = true
      writer.end()
    })
    stream.on('close', () => {
      if (!ended) replaceConnection()
    })
  })
}

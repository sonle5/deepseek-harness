import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { HostConnectionService } from '../src/rpc-host.ts'
import { ConnectionAuthentication } from '../src/authentication.ts'
import type { ConnectionRpcHandler } from '../src/rpc.ts'

async function mounted(): Promise<{
  readonly ctx: Context
  readonly connection: HostConnectionService
  readonly dispose: () => Promise<void>
}> {
  const ctx = new Context()
  const fiber = ctx.plugin((pluginCtx) => {
    new ConnectionAuthentication(pluginCtx)
    new HostConnectionService(pluginCtx, [])
  })
  await fiber.await()
  return { ctx, connection: ctx.get('connection') as HostConnectionService, dispose: () => fiber.dispose() }
}

/** Call one endpoint through the shared handler, as the `/api` route does. */
async function call(connection: HostConnectionService, path: string, endpoint = path): Promise<Response> {
  return await connection.createSharedFetchHandler('/api').fetch(new Request(`http://host${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: 'one', method: endpoint, payload: { at: path } }),
  }), connection.browserPeer)
}

describe('Connection shared-channel claims', () => {
  it('answers a claimed path and every request beneath it before the interceptor', async () => {
    const { connection, dispose } = await mounted()
    const interceptor = vi.fn<ConnectionRpcHandler>(async (_endpoint, payload) => ({ ok: true, value: { interceptor: payload } }))
    connection.rpc.intercept('/api', () => true, interceptor)
    const claim = vi.fn<ConnectionRpcHandler>(async (endpoint, payload) => ({ ok: true, value: { endpoint, payload } }))
    const withdraw = connection.rpc.contribute('/api', [{ endpoint: '/api/shell', handler: claim }])

    const at = await call(connection, '/api/shell', 'shell')
    expect(await at.json()).toMatchObject({ result: { value: { endpoint: 'shell', payload: { at: '/api/shell' } } } })
    const below = await call(connection, '/api/shell/injections', 'shell/injections')
    expect(await below.json()).toMatchObject({ result: { value: { endpoint: 'shell/injections' } } })
    expect(claim).toHaveBeenCalledTimes(2)
    expect(interceptor).not.toHaveBeenCalled()

    // A neighbour that shares the prefix but not the path stays with the interceptor.
    expect((await call(connection, '/api/shellfish', 'shellfish')).status).toBe(200)
    expect(interceptor).toHaveBeenCalledOnce()

    await withdraw()
    expect((await call(connection, '/api/shell/injections', 'shell/injections')).status).toBe(200)
    expect(interceptor).toHaveBeenCalledTimes(2)
    await dispose()
  })

  it('rejects a path claimed twice and a path that is not claimable', async () => {
    const { connection, dispose } = await mounted()
    const handler: ConnectionRpcHandler = async () => ({ ok: true, value: undefined })
    const withdraw = connection.rpc.contribute('/api', [{ endpoint: '/api/shell', handler }])
    expect(() => connection.rpc.contribute('/api', [{ endpoint: '/api/shell', handler }]))
      .toThrow('already claimed')
    for (const endpoint of ['/api/', '/api/../x', '/api//x', 'api/shell', '/api/a b']) {
      expect(() => connection.rpc.contribute('/api', [{ endpoint, handler }]), endpoint).toThrow('invalid shared RPC endpoint')
    }
    await withdraw()
    await connection.rpc.contribute('/api', [{ endpoint: '/api/shell', handler }])()
    await dispose()
  })

  it('refuses a channel other than the shared one', async () => {
    const { connection, dispose } = await mounted()
    const handler: ConnectionRpcHandler = async () => ({ ok: true, value: undefined })
    expect(() => connection.rpc.contribute('/rpc' as '/api', [{ endpoint: '/rpc/x', handler }]))
      .toThrow('invalid shared RPC channel')
    await dispose()
  })
})

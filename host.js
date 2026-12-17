import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { handleApiRequest } from './lib/api.js'
import { createWorkbenchService } from './lib/service.js'

export const name = 'dsh-db-workbench'
export const inject = ['workspaceRegistry', 'connection']
const PLUGIN_ID = 'dsh-plugin-db-workbench'

/**
 * The profile's private plugin-data directory. DSH Desktop injects
 * DSH_PROFILE_DIR; official CLI runs can be redirected with DSH_HOME alone.
 * An explicit test launch sets DSH_HOME/DSH_PROFILE_DIR to an isolated folder.
 */
export function resolvePluginDataDirectory(env = process.env, home = homedir()) {
  if (typeof env.DSH_PROFILE_DIR === 'string' && env.DSH_PROFILE_DIR.trim() !== '') {
    return join(resolve(env.DSH_PROFILE_DIR), 'plugin-data', PLUGIN_ID)
  }
  if (typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '') {
    const profile = typeof env.DSH_PROFILE === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(env.DSH_PROFILE)
      ? env.DSH_PROFILE
      : 'web'
    return join(resolve(env.DSH_HOME), 'profiles', profile, 'plugin-data', PLUGIN_ID)
  }
  return join(home, '.dsh', 'plugin-data', PLUGIN_ID)
}

/**
 * Host entry. Registers one authenticated Fetch route; browser requests never
 * supply filesystem paths, database targets or stored credentials directly.
 */
export function apply(ctx) {
  const dataDirectory = resolvePluginDataDirectory()
  const service = createWorkbenchService({
    workspaceRegistry: ctx.workspaceRegistry,
    dataDirectory,
  })
  ctx.effect(() => {
    const disposeRoute = ctx.connection.fetch.register({
      path: '/api/dbWorkbench',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: (request) => handleApiRequest(request, service),
    })
    let disposed = false
    return async () => {
      if (disposed) return
      disposed = true
      try {
        disposeRoute?.()
      } finally {
        await service.dispose()
      }
    }
  })
}

// A small REST client for the issue automation scripts: one repository, a fixed host, an explicit token.
import { URL } from 'node:url'

export function repositoryFrom(value) {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(value ?? '')) throw new Error('github-rest: invalid repository')
  return value
}

/** request(method, path, body) and paginate(path) against /repos/<repo>/... only. */
export function githubRest({ token, repository, fetch = globalThis.fetch }) {
  if (!token) throw new Error('github-rest: missing token')
  const base = '/repos/' + repositoryFrom(repository) + '/'
  async function send(method, url, body) {
    const response = await fetch(url, {
      method, redirect: 'error', signal: globalThis.AbortSignal.timeout(30_000),
      headers: { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (!response.ok) throw new Error(`GitHub ${method} ${new URL(url).pathname} failed (${response.status})`)
    return response
  }
  function url(path) {
    if (!path.startsWith(base)) throw new Error('github-rest: path outside the repository')
    return 'https://api.github.com' + path
  }
  return {
    async request(method, path, body) {
      const response = await send(method, url(path), body)
      return response.status === 204 ? null : response.json()
    },
    async paginate(path) {
      const items = []
      let next = url(path)
      for (let page = 0; next && page < 50; page++) {
        const response = await send('GET', next, undefined)
        items.push(...(await response.json()))
        const link = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get('link') ?? '')
        next = link && link[1].startsWith('https://api.github.com/') ? link[1] : null
      }
      return items
    },
  }
}

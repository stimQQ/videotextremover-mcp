import { EnvHttpProxyAgent, fetch as undiciFetch, setGlobalDispatcher } from 'undici'

// Node's own fetch ignores HTTPS_PROXY and HTTP_PROXY. People who reach TikTok, Instagram or X through a proxy
// set them for their AI app, and this server inherits them, so every request here goes through undici, with a
// proxy agent when one of them is set (NO_PROXY is honoured). Found 2026-10-30: behind a proxy, a TikTok sound
// failed to download while curl, which reads the variables, got it.

if (['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'].some((v) => process.env[v])) setGlobalDispatcher(new EnvHttpProxyAgent())

export const fetch = undiciFetch

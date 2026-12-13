/**
 * 🕷️ SPIDER CLASSES - CLOUDFLARE WORKER STREAM PROXY (0MB RENDER BANDWIDTH)
 * 
 * Paste this into your Cloudflare Worker (video-play-api or dedicated stream worker).
 * Egress Bandwidth on Cloudflare Workers is 100% UNLIMITED and FREE.
 */

const STREAM_SECRET = 'spider_classes_master_vault_key_2026';

// 🛡️ Web Crypto AES-256-CBC Decryption (Zero external packages needed)
async function decryptStreamToken(token) {
  try {
    let b64 = token.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';

    const binaryStr = atob(b64);
    const encBytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      encBytes[i] = binaryStr.charCodeAt(i);
    }

    const keyHash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(STREAM_SECRET));
    const key = await crypto.subtle.importKey(
      'raw',
      keyHash,
      { name: 'AES-CBC' },
      false,
      ['decrypt']
    );

    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-CBC', iv: new Uint8Array(16) },
      key,
      encBytes
    );

    const parsed = JSON.parse(new TextDecoder().decode(decrypted));
    if (!parsed || !parsed.u) return null;
    if (parsed.e && Date.now() > parsed.e) return null; // Expired token
    return parsed.u;
  } catch (e) {
    return null;
  }
}

// 🛡️ Web Crypto AES-256-CBC Encryption
async function encryptStreamToken(url, expMinutes = 180) {
  const exp = Date.now() + (expMinutes * 60 * 1000);
  const payload = JSON.stringify({ u: url, e: exp });

  const keyHash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(STREAM_SECRET));
  const key = await crypto.subtle.importKey(
    'raw',
    keyHash,
    { name: 'AES-CBC' },
    false,
    ['encrypt']
  );

  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-CBC', iv: new Uint8Array(16) },
    key,
    new TextEncoder().encode(payload)
  );

  let binary = '';
  const bytes = new Uint8Array(encrypted);
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64 = btoa(binary);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// 🛡️ CORS Headers
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Range',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range'
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 1. Handle CORS Preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // 2. Generate Secure Stream Token
    if (url.pathname === '/api/secure-stream-token' || url.pathname === '/secure-stream-token') {
      const rawUrl = url.searchParams.get('url');
      if (!rawUrl) {
        return new Response(JSON.stringify({ error: 'Missing url parameter' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS }
        });
      }
      const token = await encryptStreamToken(rawUrl, 180);
      return new Response(JSON.stringify({
        success: true,
        secureStreamUrl: `${url.origin}/stream-proxy.bin?t=${token}`
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS }
      });
    }

    // 3. Stream Proxy Handler (/stream-proxy.bin)
    if (url.pathname.startsWith('/stream-proxy.bin') || url.pathname.startsWith('/stream-proxy')) {
      const token = url.searchParams.get('t');
      if (!token) {
        return new Response('Access Denied: Missing stream token', {
          status: 403,
          headers: CORS_HEADERS
        });
      }

      const targetUrl = await decryptStreamToken(token);
      if (!targetUrl) {
        return new Response('Access Denied: Invalid or expired stream token', {
          status: 403,
          headers: CORS_HEADERS
        });
      }

      try {
        const upstreamRes = await fetch(targetUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) SpiderStreamer/2.0',
            'Referer': targetUrl
          }
        });

        if (!upstreamRes.ok) {
          return new Response(`Upstream Error: ${upstreamRes.status}`, {
            status: upstreamRes.status,
            headers: CORS_HEADERS
          });
        }

        const contentType = upstreamRes.headers.get('content-type') || '';
        const isManifest = targetUrl.toLowerCase().includes('.m3u8') ||
                           contentType.includes('mpegurl') ||
                           contentType.includes('application/x-mpegURL');

        // A. If HLS Manifest (.m3u8), rewrite all chunk URLs to stay on this Cloudflare Worker
        if (isManifest) {
          const text = await upstreamRes.text();
          const workerOrigin = url.origin;
          const lines = text.split(/\r?\n/);
          const rewrittenLines = [];

          for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const trimmed = line.trim();
            if (!trimmed) {
              rewrittenLines.push(line);
              continue;
            }

            if (trimmed.startsWith('#')) {
              // Rewrite Key URIs if present (e.g. #EXT-X-KEY:METHOD=...,URI="key.bin")
              if (trimmed.includes('URI=')) {
                let replaced = trimmed;
                const uriMatches = [...trimmed.matchAll(/URI=["']([^"']+)["']/g)];
                for (const m of uriMatches) {
                  try {
                    const resolved = new URL(m[1], targetUrl).href;
                    const enc = await encryptStreamToken(resolved, 180);
                    replaced = replaced.replace(m[0], `URI="${workerOrigin}/stream-proxy.bin?t=${enc}"`);
                  } catch(e) {}
                }
                rewrittenLines.push(replaced);
              } else {
                rewrittenLines.push(trimmed);
              }
            } else {
              // Video chunk URL (.ts, etc.)
              try {
                const resolved = new URL(trimmed, targetUrl).href;
                const enc = await encryptStreamToken(resolved, 180);
                rewrittenLines.push(`${workerOrigin}/stream-proxy.bin?t=${enc}`);
              } catch(e) {
                rewrittenLines.push(trimmed);
              }
            }
          }

          return new Response(rewrittenLines.join('\n'), {
            status: 200,
            headers: {
              'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
              'Cache-Control': 'no-store, no-cache, must-revalidate, private, max-age=0',
              ...CORS_HEADERS
            }
          });
        }

        // B. Binary Video Chunk (.ts, .m4s, .aac, .mp4)
        // 🔥 ZERO BUFFERING STREAMING PIPE - Unlimited Free Cloudflare Egress!
        return new Response(upstreamRes.body, {
          status: upstreamRes.status,
          headers: {
            'Content-Type': contentType || 'video/mp2t',
            'Cache-Control': 'public, max-age=86400',
            ...CORS_HEADERS
          }
        });

      } catch (err) {
        return new Response('Proxy Error: ' + (err.message || err), {
          status: 502,
          headers: CORS_HEADERS
        });
      }
    }

    // 4. Fallback / Health check
    return new Response(JSON.stringify({
      status: 'Spider Classes Cloudflare Stream Proxy Active',
      timestamp: new Date().toISOString()
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', ...CORS_HEADERS }
    });
  }
};

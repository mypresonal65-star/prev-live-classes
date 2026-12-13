/**
 * 🕷️ SPIDER CLASSES - DEDICATED ZERO-BANDWIDTH STREAM PROXY WORKER
 * 
 * 100% Independent Cloudflare Worker for Video Streams only.
 * No Database (D1/Supabase) required - completely risk-free!
 * Egress Bandwidth is 100% Free & Unlimited on Cloudflare.
 */

// 🔐 Master Secret for AES-256-CBC Token Encryption
const STREAM_SECRET = 'spider_classes_master_vault_key_2026';

// 🛡️ Web Crypto AES-256-CBC Decryption (Single & Double Base64 Safe)
async function decryptStreamToken(token) {
  try {
    let cleanToken = (token || '').trim();
    let b64 = cleanToken.replace(/-/g, '+').replace(/_/g, '/').replace(/ /g, '+');
    while (b64.length % 4) b64 += '=';

    const keyHash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(STREAM_SECRET));
    const key = await crypto.subtle.importKey(
      'raw',
      keyHash,
      { name: 'AES-CBC' },
      false,
      ['decrypt']
    );

    async function tryDecrypt(bytes) {
      try {
        const decrypted = await crypto.subtle.decrypt(
          { name: 'AES-CBC', iv: new Uint8Array(16) },
          key,
          bytes
        );
        const parsed = JSON.parse(new TextDecoder().decode(decrypted));
        if (parsed && parsed.u) {
          if (parsed.e && Date.now() > parsed.e) return null; // Expired
          return parsed.u;
        }
      } catch (e) {}
      return null;
    }

    // Pass 1: Standard Base64
    const binaryStr = atob(b64);
    const encBytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      encBytes[i] = binaryStr.charCodeAt(i);
    }
    let res = await tryDecrypt(encBytes);
    if (res) return res;

    // Pass 2: Nested / Double Base64 Fallback
    try {
      let b64_2 = binaryStr.trim().replace(/-/g, '+').replace(/_/g, '/').replace(/ /g, '+');
      while (b64_2.length % 4) b64_2 += '=';
      const binaryStr2 = atob(b64_2);
      const encBytes2 = new Uint8Array(binaryStr2.length);
      for (let i = 0; i < binaryStr2.length; i++) {
        encBytes2[i] = binaryStr2.charCodeAt(i);
      }
      res = await tryDecrypt(encBytes2);
      if (res) return res;
    } catch (e) {}

    return null;
  } catch (e) {
    return null;
  }
}

// 🛡️ Web Crypto AES-256-CBC Encryption
async function encryptStreamToken(rawUrl, expMinutes = 720) {
  const exp = Date.now() + (expMinutes * 60 * 1000);
  const payload = JSON.stringify({ u: rawUrl, e: exp });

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

// 🛡️ CORS Headers for High-Performance HLS Playback
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Range, X-Requested-With',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range'
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    // 1. CORS Preflight
    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // 2. Token Generation Endpoint
    if (path === '/api/secure-stream-token' || path === '/secure-stream-token') {
      const targetStreamUrl = url.searchParams.get('url');
      if (!targetStreamUrl) {
        return new Response(JSON.stringify({ success: false, error: 'Missing url parameter' }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
        });
      }
      const token = await encryptStreamToken(targetStreamUrl, 720); // 12-hour valid stream token
      return new Response(JSON.stringify({
        success: true,
        secureStreamUrl: `${url.origin}/stream-proxy.bin?t=${token}`
      }), {
        status: 200,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
      });
    }

    // 3. Binary Stream Proxy Endpoint
    if (path.startsWith('/stream-proxy.bin') || path.startsWith('/stream-proxy')) {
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

        // A. HLS Manifest (.m3u8): Rewrite chunks & key URIs to stay on this dedicated proxy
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
              // Rewrite Key URIs if DRM or AES-128 is present
              if (trimmed.includes('URI=')) {
                let replaced = trimmed;
                const uriRegex = /URI=["']([^"']+)["']/g;
                let match;
                while ((match = uriRegex.exec(trimmed)) !== null) {
                  try {
                    const resolved = new URL(match[1], targetUrl).href;
                    const enc = await encryptStreamToken(resolved, 720);
                    replaced = replaced.replace(match[0], `URI="${workerOrigin}/stream-proxy.bin?t=${enc}"`);
                  } catch (e) {}
                }
                rewrittenLines.push(replaced);
              } else {
                rewrittenLines.push(trimmed);
              }
            } else {
              // Video chunk (.ts / .m4s / etc.)
              try {
                const resolved = new URL(trimmed, targetUrl).href;
                const enc = await encryptStreamToken(resolved, 720);
                rewrittenLines.push(`${workerOrigin}/stream-proxy.bin?t=${enc}`);
              } catch (e) {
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

        // B. Binary Video Chunk (.ts, .m4s, .mp4, .aac)
        // High-Performance Streaming Pipe with Zero Buffering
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

    // 4. Health Check / Status
    return new Response(JSON.stringify({
      status: 'active',
      service: 'Spider Classes Dedicated Stream Proxy',
      version: '2.0',
      timestamp: new Date().toISOString()
    }), {
      status: 200,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
    });
  }
};

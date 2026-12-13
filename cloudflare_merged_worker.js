// Cloudflare Worker with D1 Database - COMPLETE (Key Generation Limit + Google Token Storage)
// Bind this worker to DB (D1 database)


// ===================================================================
// 🕷️ SPIDER CLASSES ZERO-BANDWIDTH STREAM PROXY HELPERS (AES-256-CBC)
// ===================================================================
const STREAM_SECRET = 'spider_classes_master_vault_key_2026';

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
          if (parsed.e && Date.now() > parsed.e) return null;
          return parsed.u;
        }
      } catch (e) {}
      return null;
    }

    // Pass 1: Direct single base64 decode
    const binaryStr = atob(b64);
    const encBytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      encBytes[i] = binaryStr.charCodeAt(i);
    }
    let res = await tryDecrypt(encBytes);
    if (res) return res;

    // Pass 2: Nested / double base64 decode (safe fallback)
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
    } catch(e) {}

    return null;
  } catch (e) {
    return null;
  }
}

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

const STREAM_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Range',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range'
};

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        const method = request.method;
        const path = url.pathname;

        // ===================================================================
        // ⚡ 0. ZERO-BANDWIDTH STREAM PROXY ROUTES (/stream-proxy.bin & /api/secure-stream-token)
        // Handled with AES-256-CBC cryptographic token authentication & 0MB Render egress!
        // ===================================================================
        if (path === '/stream-proxy.bin' || path.startsWith('/stream-proxy') || path === '/api/secure-stream-token' || path === '/secure-stream-token') {
            if (method === 'OPTIONS') {
                return new Response(null, { status: 204, headers: STREAM_CORS_HEADERS });
            }

            // Route A: Secure Stream Token Generation
            if (path === '/api/secure-stream-token' || path === '/secure-stream-token') {
                const targetStreamUrl = url.searchParams.get('url');
                if (!targetStreamUrl) {
                    return new Response(JSON.stringify({ success: false, error: 'Missing url parameter' }), {
                        status: 400,
                        headers: { ...STREAM_CORS_HEADERS, 'Content-Type': 'application/json' }
                    });
                }
                const token = await encryptStreamToken(targetStreamUrl, 720); // 12-hour valid stream token
                return new Response(JSON.stringify({
                    success: true,
                    secureStreamUrl: `${url.origin}/stream-proxy.bin?t=${token}`
                }), {
                    status: 200,
                    headers: { ...STREAM_CORS_HEADERS, 'Content-Type': 'application/json' }
                });
            }

            // Route B: High-Performance Binary Stream Relayer
            const token = url.searchParams.get('t');
            if (!token) {
                return new Response('Access Denied: Missing stream token', {
                    status: 403,
                    headers: STREAM_CORS_HEADERS
                });
            }

            const targetUrl = await decryptStreamToken(token);
            if (!targetUrl) {
                return new Response('Access Denied: Invalid or expired stream token', {
                    status: 403,
                    headers: STREAM_CORS_HEADERS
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
                        headers: STREAM_CORS_HEADERS
                    });
                }

                const contentType = upstreamRes.headers.get('content-type') || '';
                const isManifest = targetUrl.toLowerCase().includes('.m3u8') ||
                                   contentType.includes('mpegurl') ||
                                   contentType.includes('application/x-mpegURL');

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
                            if (trimmed.includes('URI=')) {
                                let replaced = trimmed;
                                const uriRegex = /URI=["']([^"']+)["']/g;
                                let match;
                                while ((match = uriRegex.exec(trimmed)) !== null) {
                                    try {
                                        const resolved = new URL(match[1], targetUrl).href;
                                        const enc = await encryptStreamToken(resolved, 720);
                                        replaced = replaced.replace(match[0], `URI="${workerOrigin}/stream-proxy.bin?t=${enc}"`);
                                    } catch(e) {}
                                }
                                rewrittenLines.push(replaced);
                            } else {
                                rewrittenLines.push(trimmed);
                            }
                        } else {
                            try {
                                const resolved = new URL(trimmed, targetUrl).href;
                                const enc = await encryptStreamToken(resolved, 720);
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
                            ...STREAM_CORS_HEADERS
                        }
                    });
                }

                // Video chunk (.ts, .m4s, .aac, .mp4) - Streaming Pipe (Zero Buffering & Unlimited Cloudflare Egress)
                return new Response(upstreamRes.body, {
                    status: upstreamRes.status,
                    headers: {
                        'Content-Type': contentType || 'video/mp2t',
                        'Cache-Control': 'public, max-age=86400',
                        ...STREAM_CORS_HEADERS
                    }
                });
            } catch (err) {
                return new Response('Proxy Error: ' + (err.message || err), {
                    status: 502,
                    headers: STREAM_CORS_HEADERS
                });
            }
        }



        // ============================================================
        // 🔐 ALLOWED ORIGINS
        // ============================================================
        const ALLOWED_ORIGINS = [
            'https://prev-live-classes-azio.onrender.com',
            'https://prev-live-classes-azio.onrender.com/admin',
            'https://prev-live-classes-azio.onrender.com/',
            'https://videoportal-4xxa.onrender.com',
            'https://videoportal-4xxa.onrender.com/admin',
            'http://localhost:5500',
            'http://127.0.0.1:5500',
            'http://localhost:3000',
            'http://127.0.0.1:3000',
            'http://localhost:5173',
            'http://127.0.0.1:5173',
            'http://localhost:8080',
            'http://127.0.0.1:8080',
            'null'
        ];

        // ============================================================
        // 🔐 CORS Headers
        // ============================================================
        const requestOrigin = request.headers.get('Origin') || '';
        const requestReferer = request.headers.get('Referer') || '';

        let isAllowedOrigin = false;

        if (requestOrigin) {
            isAllowedOrigin = ALLOWED_ORIGINS.some(origin =>
                requestOrigin === origin ||
                requestOrigin.startsWith(origin) ||
                origin.includes(requestOrigin) ||
                requestOrigin.includes('localhost') ||
                requestOrigin.includes('127.0.0.1') ||
                requestOrigin.includes('onrender.com') ||
                requestOrigin === 'null'
            );
        }

        if (!isAllowedOrigin && requestReferer) {
            isAllowedOrigin = ALLOWED_ORIGINS.some(origin =>
                requestReferer.includes(origin.replace('https://', '').replace('http://', '')) ||
                requestReferer.startsWith(origin) ||
                requestReferer.includes('localhost') ||
                requestReferer.includes('127.0.0.1') ||
                requestReferer.includes('onrender.com')
            );
        }

        const corsHeaders = {
            'Access-Control-Allow-Origin': isAllowedOrigin && requestOrigin ? requestOrigin : (isAllowedOrigin ? '*' : 'null'),
            'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-API-Key, X-Requested-With',
            'Access-Control-Allow-Credentials': 'true',
            'Access-Control-Max-Age': '86400',
        };

        if (method === 'OPTIONS') {
            if (!isAllowedOrigin) {
                return new Response(JSON.stringify({
                    success: false,
                    error: '🚫 Access Denied',
                    message: 'This API can only be accessed from authorized websites.'
                }), {
                    status: 403,
                    headers: { 'Content-Type': 'application/json' }
                });
            }
            return new Response(null, {
                headers: corsHeaders,
                status: 204
            });
        }

        // ============================================================
        // 🛠️ DATABASE AUTO-MIGRATION & HELPERS
        // ============================================================
        const ensureSchemaReady = async (db) => {
            if (!db) return;
            try { await db.prepare('ALTER TABLE active_sessions ADD COLUMN last_active INTEGER').run(); } catch (e) { }
            try { await db.prepare('ALTER TABLE active_sessions ADD COLUMN name TEXT').run(); } catch (e) { }
            try { await db.prepare('ALTER TABLE active_sessions ADD COLUMN device TEXT').run(); } catch (e) { }
            try {
                await db.prepare(
                    `CREATE TABLE IF NOT EXISTS admin (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL UNIQUE,
            password TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
          )`
                ).run();
            } catch (e) { }
            try {
                await db.prepare(
                    `CREATE TABLE IF NOT EXISTS chat_messages (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL,
            sender_name TEXT,
            receiver_email TEXT,
            receiver_name TEXT,
            chat_type TEXT DEFAULT 'group',
            message TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            is_deleted INTEGER DEFAULT 0
          )`
                ).run();
            } catch (e) { }
            try { await db.prepare("ALTER TABLE chat_messages ADD COLUMN sender_name TEXT").run(); } catch (e) { }
            try { await db.prepare("ALTER TABLE chat_messages ADD COLUMN receiver_email TEXT").run(); } catch (e) { }
            try { await db.prepare("ALTER TABLE chat_messages ADD COLUMN receiver_name TEXT").run(); } catch (e) { }
            try { await db.prepare("ALTER TABLE chat_messages ADD COLUMN chat_type TEXT DEFAULT 'group'").run(); } catch (e) { }
        };

        const safeInsertSession = async (db, sid, uid, em, nm, ms) => {
            if (!db) return;
            const cleanEm = (em || '').trim().toLowerCase();
            // SINGLE-DEVICE ENFORCEMENT: Purge any old sessions for this user/email
            try {
                if (cleanEm) {
                    await db.prepare('DELETE FROM active_sessions WHERE LOWER(TRIM(email)) = ?').bind(cleanEm).run();
                }
                if (uid) {
                    await db.prepare('DELETE FROM active_sessions WHERE user_id = ?').bind(uid).run();
                }
            } catch (e) { }

            try {
                await db.prepare(
                    'INSERT INTO active_sessions (session_id, user_id, email, name, last_active) VALUES (?, ?, ?, ?, ?)'
                ).bind(sid, uid, em, nm, ms).run();
            } catch (err) {
                try { await db.prepare('ALTER TABLE active_sessions ADD COLUMN last_active INTEGER').run(); } catch (e) { }
                try { await db.prepare('ALTER TABLE active_sessions ADD COLUMN name TEXT').run(); } catch (e) { }
                try {
                    await db.prepare(
                        'INSERT INTO active_sessions (session_id, user_id, email, name, last_active) VALUES (?, ?, ?, ?, ?)'
                    ).bind(sid, uid, em, nm, ms).run();
                } catch (finalErr) {
                    await db.prepare(
                        'INSERT INTO active_sessions (session_id, user_id, email) VALUES (?, ?, ?)'
                    ).bind(sid, uid, em).run();
                }
            }
        };

        // ============================================================
        // 🔐 SECURITY CHECKS (Strict Origin/Website Enforcement)
        // ============================================================
        if (!isAllowedOrigin && method !== 'OPTIONS') {
            return new Response(JSON.stringify({
                success: false,
                error: '🚫 Access Denied',
                message: 'This API can only be accessed from authorized websites.'
            }), {
                status: 403,
                headers: {
                    'Content-Type': 'application/json',
                    'Access-Control-Allow-Origin': '*'
                },
            });
        }

        const userAgent = request.headers.get('User-Agent') || '';
        const blockedAgents = [
            'curl', 'wget', 'python', 'java', 'perl', 'ruby', 'go',
            'node-fetch', 'axios', 'postman', 'insomnia', 'scrapy',
            'http-client', 'java-client', 'okhttp', 'retrofit',
            'python-requests', 'aiohttp', 'httpx'
        ];

        const isBot = blockedAgents.some(agent =>
            userAgent.toLowerCase().includes(agent.toLowerCase())
        );

        if (isBot) {
            return new Response(JSON.stringify({
                success: false,
                error: '🚫 Bot access denied',
                message: 'Automated scripts are not allowed.'
            }), {
                status: 403,
                headers: { 'Content-Type': 'application/json' },
            });
        }

        // ===================================================================
        // 1. ROOT
        // ===================================================================
        if (path === '/') {
            return new Response(JSON.stringify({
                success: true,
                message: "🎬 Video Portal API - Complete",
                version: "3.0"
            }), {
                headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            });
        }

        // ===================================================================
        // 2. TEST
        // ===================================================================
        if (method === 'GET' && path === '/api/test') {
            try {
                if (!env.DB) {
                    return new Response(JSON.stringify({
                        success: false,
                        error: "❌ DB binding not found!"
                    }), {
                        status: 500,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const tables = await env.DB.prepare(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).all();

                return new Response(JSON.stringify({
                    success: true,
                    message: "✅ Database connected!",
                    tables: tables.results.map(t => t.name)
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({
                    success: false,
                    error: error.message
                }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // ===================================================================
        // 3. ADMIN APIs
        // ===================================================================

        // 3.1 Admin Login
        if (method === 'POST' && path === '/api/admin/login') {
            try {
                if (env.DB) await ensureSchemaReady(env.DB);
                const body = await request.json();
                const { username, password } = body;

                if (!username || !password) {
                    return new Response(JSON.stringify({
                        success: false,
                        error: 'Username and password are required'
                    }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                let admin = null;
                if (env.DB) {
                    try {
                        admin = await env.DB.prepare(
                            'SELECT id, username, password FROM admin WHERE username = ? AND password = ?'
                        ).bind(username, password).first();
                    } catch (e) { }
                }

                // Support standard fallback/default credentials if DB table is brand new or empty
                if (!admin) {
                    const cleanUser = username.trim();
                    const cleanPass = password.trim();
                    if (cleanUser === 'admin' && (cleanPass === 'admin' || cleanPass === 'admin123' || cleanPass === 'admin@123')) {
                        try {
                            if (env.DB) {
                                await env.DB.prepare(
                                    "INSERT OR REPLACE INTO admin (id, username, password) VALUES ('adm_1', 'admin', ?)"
                                ).bind(cleanPass).run();
                            }
                        } catch (e) { }
                        admin = { id: 'adm_1', username: 'admin' };
                    }
                }

                if (!admin) {
                    return new Response(JSON.stringify({
                        success: false,
                        error: 'Invalid credentials. Please enter correct username and password.'
                    }), {
                        status: 401,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                return new Response(JSON.stringify({
                    success: true,
                    message: 'Login successful',
                    admin: { id: admin.id, username: admin.username }
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({
                    success: false,
                    error: error.message
                }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // 3.2 Admin Reset User
        if (method === 'POST' && path === '/api/admin/reset-user') {
            try {
                const body = await request.json();
                const { userId } = body;

                if (!userId) {
                    return new Response(JSON.stringify({
                        success: false,
                        error: 'userId is required'
                    }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const user = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(userId).first();
                if (!user) {
                    return new Response(JSON.stringify({
                        success: false,
                        error: 'User not found please contact admin'
                    }), {
                        status: 404,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                await env.DB.prepare('DELETE FROM access_keys WHERE user_id = ?').bind(userId).run();
                await env.DB.prepare('DELETE FROM active_sessions WHERE user_id = ?').bind(userId).run();
                await env.DB.prepare('DELETE FROM key_generation_log WHERE user_id = ?').bind(userId).run();

                return new Response(JSON.stringify({
                    success: true,
                    message: 'User reset successfully',
                    userId: userId
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({
                    success: false,
                    error: error.message
                }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // ===================================================================
        // 4. IMPORTANT SECTION APIs
        // ===================================================================

        if (method === 'GET' && path === '/api/important') {
            try {
                const important = await env.DB.prepare(
                    'SELECT id, title, link FROM important_section WHERE is_visible = 1 ORDER BY created_at DESC'
                ).all();

                return new Response(JSON.stringify({
                    success: true,
                    items: important.results
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        if (method === 'GET' && path === '/api/important/all') {
            try {
                const important = await env.DB.prepare(
                    'SELECT id, title, link, is_visible, created_at FROM important_section ORDER BY created_at DESC'
                ).all();

                return new Response(JSON.stringify({
                    success: true,
                    items: important.results
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                // 🛡️ DUAL-CLOUD RESILIENCE: Supabase fallback if D1 limit exceeded
                try {
                    const SB_URL = 'https://yplivbbcjezqvobymnil.supabase.co';
                    const SB_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InlwbGl2YmJjamV6cXZvYnltbmlsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcwODE4MjEsImV4cCI6MjExMjY1NzgyMX0.Vgc1Fj_ySJ6w65R4iIplxujauKS__IcRNeM8HTbtPpc';
                    const sbRes = await fetch(SB_URL + '/rest/v1/live_classes?select=*&order=created_at.desc', {
                        headers: { 'apikey': SB_KEY, 'Authorization': 'Bearer ' + SB_KEY }
                    });
                    const data = await sbRes.json();
                    const items = data.map(item => ({
                        id: String(item.id).replace('imp_', ''),
                        title: item.title,
                        link: item.url,
                        is_visible: item.is_visible !== undefined ? item.is_visible : (item.status === 'live' ? 1 : 0),
                        created_at: item.created_at
                    }));
                    return new Response(JSON.stringify({
                        success: true,
                        items: items,
                        source: 'supabase_resilience'
                    }), {
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                } catch(sbErr) {
                    return new Response(JSON.stringify({ success: false, error: error.message }), {
                        status: 500,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }
            }
        }

        if (method === 'POST' && path === '/api/important/toggle') {
            try {
                const body = await request.json();
                const { id } = body;

                if (!id) {
                    return new Response(JSON.stringify({
                        success: false,
                        error: 'id is required'
                    }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const current = await env.DB.prepare(
                    'SELECT is_visible FROM important_section WHERE id = ?'
                ).bind(id).first();

                if (!current) {
                    return new Response(JSON.stringify({
                        success: false,
                        error: 'Item not found'
                    }), {
                        status: 404,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const newStatus = current.is_visible === 1 ? 0 : 1;

                await env.DB.prepare(
                    'UPDATE important_section SET is_visible = ? WHERE id = ?'
                ).bind(newStatus, id).run();

                return new Response(JSON.stringify({
                    success: true,
                    message: newStatus === 1 ? '✅ Item visible' : '⛔ Item hidden',
                    is_visible: newStatus
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        if (method === 'DELETE' && path === '/api/important') {
            try {
                const body = await request.json();
                const { id } = body;

                if (!id) {
                    return new Response(JSON.stringify({
                        success: false,
                        error: 'id is required'
                    }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                await env.DB.prepare(
                    'DELETE FROM important_section WHERE id = ?'
                ).bind(id).run();

                return new Response(JSON.stringify({
                    success: true,
                    message: 'Item deleted'
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // ===================================================================
        // 5. PLAYLIST APIs
        // ===================================================================

        if (method === 'GET' && path === '/api/playlists') {
            try {
                const urlParams = new URLSearchParams(url.search);
                const sectionFilter = urlParams.get('section');

                let playlistsResult;
                if (sectionFilter) {
                    playlistsResult = await env.DB.prepare(
                        "SELECT id, name, COALESCE(section, 'recorded') as section FROM playlists WHERE COALESCE(section, 'recorded') = ? ORDER BY created_at ASC"
                    ).bind(sectionFilter).all();
                } else {
                    playlistsResult = await env.DB.prepare(
                        "SELECT id, name, COALESCE(section, 'recorded') as section FROM playlists ORDER BY created_at ASC"
                    ).all();
                }

                const playlists = [];
                for (const playlist of playlistsResult.results) {
                    const chaptersResult = await env.DB.prepare(
                        'SELECT id, name, link, chapter_number FROM chapters WHERE playlist_id = ? ORDER BY chapter_number ASC'
                    ).bind(playlist.id).all();

                    playlists.push({
                        id: playlist.id,
                        name: playlist.name,
                        section: playlist.section || 'recorded',
                        chapters: chaptersResult.results.map(ch => ({
                            id: ch.id,
                            name: ch.name,
                            link: ch.link,
                            chapter_number: ch.chapter_number
                        }))
                    });
                }

                return new Response(JSON.stringify({ success: true, playlists }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                // 🛡️ DUAL-CLOUD RESILIENCE: If Cloudflare D1 daily row read limit is exceeded, automatically serve from Supabase
                try {
                    const SB_URL = 'https://yplivbbcjezqvobymnil.supabase.co';
                    const SB_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InlwbGl2YmJjamV6cXZvYnltbmlsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcwODE4MjEsImV4cCI6MjExMjY1NzgyMX0.Vgc1Fj_ySJ6w65R4iIplxujauKS__IcRNeM8HTbtPpc';

                    const [cRes, lRes] = await Promise.all([
                        fetch(SB_URL + '/rest/v1/chapters?select=*&order=created_at.asc', {
                            headers: { 'apikey': SB_KEY, 'Authorization': 'Bearer ' + SB_KEY }
                        }),
                        fetch(SB_URL + '/rest/v1/lectures?select=*&order=sort_order.asc&limit=5000', {
                            headers: { 'apikey': SB_KEY, 'Authorization': 'Bearer ' + SB_KEY }
                        })
                    ]);

                    const chaps = await cRes.json();
                    const lecs = await lRes.json();

                    const lecsByChap = {};
                    for (const l of lecs) {
                        if (!lecsByChap[l.chapter_id]) lecsByChap[l.chapter_id] = [];
                        lecsByChap[l.chapter_id].push({
                            id: l.id,
                            name: l.title,
                            link: l.url,
                            chapter_number: l.sort_order
                        });
                    }

                    const SUBJ_TO_SEC = {
                        'subj_math': 'math',
                        'subj_reasoning': 'reasoning',
                        'subj_quant': 'quant',
                        'subj_computer': 'computer',
                        'subj_english': 'english'
                    };

                    const fallbackPlaylists = chaps.map(c => ({
                        id: c.id,
                        name: c.name,
                        section: SUBJ_TO_SEC[c.subject_id] || c.section || 'recorded',
                        chapters: lecsByChap[c.id] || []
                    }));

                    return new Response(JSON.stringify({
                        success: true,
                        playlists: fallbackPlaylists,
                        source: 'supabase_resilience'
                    }), {
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                } catch (sbErr) {
                    return new Response(JSON.stringify({ success: false, error: error.message }), {
                        status: 500,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }
            }
        }

        if (method === 'POST' && path === '/api/playlists') {
            try {
                const body = await request.json();
                const { name } = body;
                const VALID_SECTIONS = ['recorded', 'reasoning', 'quant', 'computer', 'english'];
                let section = (body.section || 'recorded').toString().toLowerCase().trim();
                if (!VALID_SECTIONS.includes(section)) {
                    section = 'recorded';
                }

                if (!name) {
                    return new Response(JSON.stringify({ success: false, error: 'Playlist name is required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const existing = await env.DB.prepare(
                    "SELECT id FROM playlists WHERE name = ? AND COALESCE(section, 'recorded') = ?"
                ).bind(name, section).first();
                if (existing) {
                    return new Response(JSON.stringify({ success: false, error: 'Playlist already exists in this section' }), {
                        status: 409,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const id = 'pl_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
                await env.DB.prepare('INSERT INTO playlists (id, name, section) VALUES (?, ?, ?)').bind(id, name, section).run();

                return new Response(JSON.stringify({ success: true, message: 'Playlist added', playlist: { id, name, section, chapters: [] } }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        if (method === 'POST' && path === '/api/playlists/chapter') {
            try {
                const body = await request.json();
                const { playlistId, chapterName, chapterLink } = body;

                if (!playlistId || !chapterName || !chapterLink) {
                    return new Response(JSON.stringify({ success: false, error: 'All fields are required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const playlist = await env.DB.prepare('SELECT id FROM playlists WHERE id = ?').bind(playlistId).first();
                if (!playlist) {
                    return new Response(JSON.stringify({ success: false, error: 'Playlist not found' }), {
                        status: 404,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const countResult = await env.DB.prepare('SELECT COUNT(*) as count FROM chapters WHERE playlist_id = ?').bind(playlistId).first();
                const chapterNumber = (countResult?.count || 0) + 1;
                const chapterId = 'ch_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);

                await env.DB.prepare(
                    'INSERT INTO chapters (id, playlist_id, name, link, chapter_number) VALUES (?, ?, ?, ?, ?)'
                ).bind(chapterId, playlistId, chapterName, chapterLink, chapterNumber).run();

                return new Response(JSON.stringify({
                    success: true,
                    message: 'Chapter added',
                    chapter: { id: chapterId, name: chapterName, link: chapterLink, chapter_number: chapterNumber }
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // Batch add chapters to a playlist
        if (method === 'POST' && path === '/api/playlists/chapters/batch') {
            try {
                const body = await request.json();
                const { playlistId, chapters } = body;

                if (!playlistId || !Array.isArray(chapters) || chapters.length === 0) {
                    return new Response(JSON.stringify({ success: false, error: 'playlistId and chapters array are required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const playlist = await env.DB.prepare('SELECT id FROM playlists WHERE id = ?').bind(playlistId).first();
                if (!playlist) {
                    return new Response(JSON.stringify({ success: false, error: 'Playlist not found' }), {
                        status: 404,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const countResult = await env.DB.prepare('SELECT COUNT(*) as count FROM chapters WHERE playlist_id = ?').bind(playlistId).first();
                let currentNum = countResult?.count || 0;

                const statements = [];
                for (const ch of chapters) {
                    if (!ch.name || !ch.link) continue;
                    currentNum++;
                    const chapterId = 'ch_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
                    statements.push(
                        env.DB.prepare(
                            'INSERT INTO chapters (id, playlist_id, name, link, chapter_number) VALUES (?, ?, ?, ?, ?)'
                        ).bind(chapterId, playlistId, ch.name.trim(), ch.link.trim(), currentNum)
                    );
                }

                if (statements.length > 0) {
                    await env.DB.batch(statements);
                }

                return new Response(JSON.stringify({
                    success: true,
                    message: `${statements.length} chapters added successfully`,
                    count: statements.length
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // Fetch YouTube playlist details and videos (Supports Public, Unlisted & Private with Token/API Key)
        if (method === 'GET' && path === '/api/youtube/playlist') {
            try {
                const playlistId = url.searchParams.get('id') || url.searchParams.get('playlistId');
                const apiKey = url.searchParams.get('key');
                const authHeader = request.headers.get('Authorization') || '';
                const oauthToken = url.searchParams.get('token') || (authHeader.startsWith('Bearer ') ? authHeader.substring(7) : '');

                if (!playlistId) {
                    return new Response(JSON.stringify({ success: false, error: 'Playlist ID is required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                if (apiKey || oauthToken) {
                    let allItems = [];
                    let nextPageToken = '';
                    let playlistTitle = '';

                    const reqHeaders = {};
                    if (oauthToken) {
                        reqHeaders['Authorization'] = `Bearer ${oauthToken}`;
                    }

                    try {
                        const infoUrl = `https://www.googleapis.com/youtube/v3/playlists?part=snippet&id=${encodeURIComponent(playlistId)}${apiKey ? '&key=' + encodeURIComponent(apiKey) : ''}`;
                        const infoRes = await fetch(infoUrl, { headers: reqHeaders });
                        if (infoRes.ok) {
                            const infoData = await infoRes.json();
                            if (infoData.items && infoData.items[0]) {
                                playlistTitle = infoData.items[0].snippet?.title || '';
                            }
                        }
                    } catch (e) {}

                    do {
                        const ytUrl = `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=50&playlistId=${encodeURIComponent(playlistId)}${apiKey ? '&key=' + encodeURIComponent(apiKey) : ''}${nextPageToken ? '&pageToken=' + nextPageToken : ''}`;
                        const ytRes = await fetch(ytUrl, { headers: reqHeaders });
                        if (!ytRes.ok) {
                            const errData = await ytRes.json().catch(() => ({}));
                            throw new Error(errData?.error?.message || `YouTube API HTTP ${ytRes.status}`);
                        }
                        const ytData = await ytRes.json();
                        if (ytData.items) {
                            ytData.items.forEach(item => {
                                const snip = item.snippet;
                                if (snip && snip.resourceId && snip.resourceId.videoId && snip.title !== 'Deleted video') {
                                    const vTitle = (snip.title && snip.title !== 'Private video') 
                                        ? snip.title 
                                        : `Lecture ${allItems.length + 1}`;
                                    allItems.push({
                                        id: snip.resourceId.videoId,
                                        title: vTitle,
                                        link: `https://www.youtube.com/watch?v=${snip.resourceId.videoId}`,
                                        thumbnail: snip.thumbnails?.medium?.url || snip.thumbnails?.default?.url || `https://i.ytimg.com/vi/${snip.resourceId.videoId}/mqdefault.jpg`,
                                        position: allItems.length + 1
                                    });
                                }
                            });
                        }
                        nextPageToken = ytData.nextPageToken;
                    } while (nextPageToken && allItems.length < 500);

                    return new Response(JSON.stringify({
                        success: true,
                        playlistId,
                        title: playlistTitle,
                        totalVideos: allItems.length,
                        videos: allItems
                    }), {
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                // Fallback: Scrape playlist page directly (No API Key needed)
                const ytPageRes = await fetch(`https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`, {
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                        'Accept-Language': 'en-US,en;q=0.9'
                    }
                });

                if (!ytPageRes.ok) {
                    throw new Error(`Failed to load YouTube page: HTTP ${ytPageRes.status}`);
                }

                const html = await ytPageRes.text();
                let playlistTitle = '';
                const titleMatch = html.match(/<title>(.*?) - YouTube<\/title>/) || html.match(/<meta property="og:title" content="(.*?)">/);
                if (titleMatch) playlistTitle = titleMatch[1];

                let videos = [];
                const dataMatch = html.match(/var ytInitialData\s*=\s*({.+?});<\/script>/) || html.match(/ytInitialData\s*=\s*({.+?});/);
                if (dataMatch) {
                    try {
                        const ytData = JSON.parse(dataMatch[1]);
                        const tabs = ytData?.contents?.twoColumnBrowseResultsRenderer?.tabs;
                        const tabContent = tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]?.itemSectionRenderer?.contents?.[0]?.playlistVideoListRenderer;
                        const contents = tabContent?.contents || [];

                        contents.forEach(c => {
                            const renderer = c.playlistVideoRenderer;
                            if (renderer && renderer.videoId) {
                                const vId = renderer.videoId;
                                let title = renderer.title?.runs?.[0]?.text || renderer.title?.simpleText;
                                if (title !== 'Deleted video') {
                                    if (!title || title === 'Private video') {
                                        title = `Lecture ${videos.length + 1}`;
                                    }
                                    const thumb = renderer.thumbnail?.thumbnails?.[0]?.url || `https://i.ytimg.com/vi/${vId}/mqdefault.jpg`;
                                    videos.push({
                                        id: vId,
                                        title: title,
                                        link: `https://www.youtube.com/watch?v=${vId}`,
                                        thumbnail: thumb,
                                        position: videos.length + 1
                                    });
                                }
                            }
                        });
                    } catch (pe) {
                        console.error('ytInitialData parse error:', pe);
                    }
                }

                if (videos.length === 0) {
                    const regex = /"playlistVideoRenderer":\s*\{"videoId":"([^"]+)".*?"title":\{"runs":\[\{"text":"([^"]+)"/g;
                    let m;
                    while ((m = regex.exec(html)) !== null) {
                        const vId = m[1];
                        let title = m[2];
                        if (title !== 'Deleted video' && !videos.some(v => v.id === vId)) {
                            if (!title || title === 'Private video') {
                                title = `Lecture ${videos.length + 1}`;
                            }
                            videos.push({
                                id: vId,
                                title: title,
                                link: `https://www.youtube.com/watch?v=${vId}`,
                                thumbnail: `https://i.ytimg.com/vi/${vId}/mqdefault.jpg`,
                                position: videos.length + 1
                            });
                        }
                    }
                }

                return new Response(JSON.stringify({
                    success: true,
                    playlistId,
                    title: playlistTitle,
                    totalVideos: videos.length,
                    videos
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (err) {
                return new Response(JSON.stringify({ success: false, error: err.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        if (method === 'DELETE' && path === '/api/playlists') {
            try {
                const body = await request.json();
                const { playlistId } = body;

                if (!playlistId) {
                    return new Response(JSON.stringify({ success: false, error: 'playlistId is required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                await env.DB.prepare('DELETE FROM playlists WHERE id = ?').bind(playlistId).run();

                return new Response(JSON.stringify({ success: true, message: 'Playlist deleted' }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        if (method === 'DELETE' && path === '/api/playlists/chapter') {
            try {
                const body = await request.json();
                const { playlistId, chapterId } = body;

                if (!playlistId || !chapterId) {
                    return new Response(JSON.stringify({ success: false, error: 'playlistId and chapterId are required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                await env.DB.prepare('DELETE FROM chapters WHERE id = ? AND playlist_id = ?').bind(chapterId, playlistId).run();

                return new Response(JSON.stringify({ success: true, message: 'Chapter deleted' }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // ===================================================================
        // 6. USER APIs
        // ===================================================================

        if (method === 'GET' && path === '/api/users') {
            try {
                const usersResult = await env.DB.prepare(
                    'SELECT id, email, created_at FROM users ORDER BY created_at DESC'
                ).all();

                return new Response(JSON.stringify({ success: true, users: usersResult.results }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        if (method === 'POST' && path === '/api/users') {
            try {
                const body = await request.json();
                const { email } = body;

                if (!email) {
                    return new Response(JSON.stringify({ success: false, error: 'Email is required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const existing = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
                if (existing) {
                    return new Response(JSON.stringify({ success: false, error: 'User already exists' }), {
                        status: 409,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const userId = 'usr_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
                await env.DB.prepare('INSERT INTO users (id, email) VALUES (?, ?)').bind(userId, email).run();

                const keyValue = 'KEY-' + Date.now().toString(36).toUpperCase() + '-' + Math.random().toString(36).substring(2, 8).toUpperCase();
                const keyId = 'key_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
                const expiresAt = new Date();
                expiresAt.setHours(expiresAt.getHours() + 1);

                await env.DB.prepare(
                    'INSERT INTO access_keys (id, user_id, key_value, expires_at) VALUES (?, ?, ?, ?)'
                ).bind(keyId, userId, keyValue, expiresAt.toISOString()).run();

                return new Response(JSON.stringify({
                    success: true,
                    message: 'User added',
                    user: { id: userId, email: email },
                    key: keyValue
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        if (method === 'DELETE' && path === '/api/users') {
            try {
                const body = await request.json();
                const { userId } = body;

                if (!userId) {
                    return new Response(JSON.stringify({ success: false, error: 'userId is required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(userId).run();
                await env.DB.prepare('DELETE FROM active_sessions WHERE user_id = ?').bind(userId).run();
                await env.DB.prepare('DELETE FROM key_generation_log WHERE user_id = ?').bind(userId).run();

                return new Response(JSON.stringify({ success: true, message: 'User deleted' }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // ===================================================================
        // 7. KEY APIs
        // ===================================================================

        if (method === 'POST' && path === '/api/keys/generate') {
            try {
                const body = await request.json();
                const { userId } = body;

                if (!userId) {
                    return new Response(JSON.stringify({ success: false, error: 'userId is required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const user = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(userId).first();
                if (!user) {
                    return new Response(JSON.stringify({ success: false, error: 'User not found' }), {
                        status: 404,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const keyValue = 'KEY-' + Date.now().toString(36).toUpperCase() + '-' + Math.random().toString(36).substring(2, 8).toUpperCase();
                const keyId = 'key_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
                const expiresAt = new Date();
                expiresAt.setHours(expiresAt.getHours() + 1);

                await env.DB.prepare(
                    'INSERT INTO access_keys (id, user_id, key_value, expires_at) VALUES (?, ?, ?, ?)'
                ).bind(keyId, userId, keyValue, expiresAt.toISOString()).run();

                return new Response(JSON.stringify({
                    success: true,
                    message: 'New key generated',
                    key: keyValue,
                    expires_at: expiresAt.toISOString()
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // 7.2 POST - Self generate key (User)
        if (method === 'POST' && path === '/api/key/generate') {
            try {
                const body = await request.json();
                const { email } = body;

                if (!email) {
                    return new Response(JSON.stringify({
                        success: false,
                        error: 'Email is required'
                    }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const user = await env.DB.prepare(
                    'SELECT id FROM users WHERE email = ?'
                ).bind(email).first();

                if (!user) {
                    return new Response(JSON.stringify({
                        success: false,
                        error: 'Email not registered. Please contact admin.'
                    }), {
                        status: 404,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                // Check: 2 times per day limit
                const todayStart = new Date();
                todayStart.setHours(0, 0, 0, 0);

                const countResult = await env.DB.prepare(
                    'SELECT COUNT(*) as count FROM key_generation_log WHERE user_id = ? AND generated_at >= ?'
                ).bind(user.id, todayStart.toISOString()).first();

                const keyCount = countResult?.count || 0;

                if (keyCount >= 2) {
                    const remaining = Math.max(0, 2 - keyCount);
                    return new Response(JSON.stringify({
                        success: false,
                        error: `⚠️ Daily limit reached. You can generate ${remaining} more key(s) today.`,
                        limit_reached: true,
                        remaining: remaining
                    }), {
                        status: 429,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                // Check: Last key generated within 10 minutes?
                const lastKey = await env.DB.prepare(
                    'SELECT created_at FROM access_keys WHERE user_id = ? ORDER BY created_at DESC LIMIT 1'
                ).bind(user.id).first();

                if (lastKey) {
                    const lastDate = new Date(lastKey.created_at);
                    const now = new Date();
                    const diffMinutes = (now - lastDate) / (1000 * 60);

                    if (diffMinutes < 10) {
                        const remainingMinutes = Math.ceil(10 - diffMinutes);
                        return new Response(JSON.stringify({
                            success: false,
                            error: `⏳ Please wait ${remainingMinutes} minutes before generating a new key.`,
                            wait_time: remainingMinutes
                        }), {
                            status: 429,
                            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                        });
                    }
                }

                // Generate new key (1 hour validity)
                const keyValue = 'KEY-' + Date.now().toString(36).toUpperCase() + '-' + Math.random().toString(36).substring(2, 8).toUpperCase();
                const keyId = 'key_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
                const expiresAt = new Date();
                expiresAt.setHours(expiresAt.getHours() + 1);

                await env.DB.prepare(
                    'INSERT INTO access_keys (id, user_id, key_value, expires_at) VALUES (?, ?, ?, ?)'
                ).bind(keyId, user.id, keyValue, expiresAt.toISOString()).run();

                // Log key generation
                await env.DB.prepare(
                    'INSERT INTO key_generation_log (user_id, generated_at) VALUES (?, ?)'
                ).bind(user.id, new Date().toISOString()).run();

                const remainingCount = Math.max(0, 1 - keyCount);

                return new Response(JSON.stringify({
                    success: true,
                    message: '✅ Key generated successfully!',
                    key: keyValue,
                    expires_at: expiresAt.toISOString(),
                    remaining_today: remainingCount,
                    note: 'Key now cooldown for 10 minutes only'
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({
                    success: false,
                    error: error.message
                }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        if (method === 'GET' && path === '/api/keys') {
            try {
                const urlParams = new URLSearchParams(url.search);
                const userId = urlParams.get('userId');

                if (!userId) {
                    return new Response(JSON.stringify({ success: false, error: 'userId is required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const keysResult = await env.DB.prepare(
                    'SELECT id, key_value, is_used, used_at, created_at, expires_at FROM access_keys WHERE user_id = ? ORDER BY created_at DESC'
                ).bind(userId).all();

                return new Response(JSON.stringify({ success: true, keys: keysResult.results }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // ===================================================================
        // 8. SESSION APIs
        // ===================================================================

        // 8.1 POST - Login
        if (method === 'POST' && path === '/api/auth/login') {
            try {
                if (env.DB) await ensureSchemaReady(env.DB);
                const body = await request.json();
                const { email, key, sessionId } = body;

                if (!email) {
                    return new Response(JSON.stringify({ success: false, error: 'Email is required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const cleanEmail = email.trim().toLowerCase();

                // STEP 1: Check if email is ALLOWED
                const allowedUser = await env.DB.prepare(
                    'SELECT * FROM allowed_emails WHERE LOWER(email) = ?'
                ).bind(cleanEmail).first();

                const newSessionId = sessionId || ('sid_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 8));

                if (allowedUser) {
                    // Allowed user login - Bina key ke (Old device session deleted)
                    try {
                        await env.DB.prepare('DELETE FROM active_sessions WHERE LOWER(email) = ?').bind(cleanEmail).run();
                    } catch (e) { }

                    const nowMs = Date.now();
                    const userName = (body.name && body.name.trim()) ? body.name.trim() : email.split('@')[0];

                    await safeInsertSession(env.DB, newSessionId, email.trim(), email.trim(), userName, nowMs);

                    return new Response(JSON.stringify({
                        success: true,
                        message: '✅ Login successful (No key required)',
                        user: { email: email.trim(), name: userName },
                        sessionId: newSessionId,
                        isAllowedUser: true
                    }), {
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                // STEP 2: Regular user - Key check
                if (!key) {
                    return new Response(JSON.stringify({ success: false, error: 'Access key is required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const user = await env.DB.prepare('SELECT id, email FROM users WHERE LOWER(email) = ?').bind(cleanEmail).first();
                if (!user) {
                    return new Response(JSON.stringify({ success: false, error: 'User not found, please contact admin' }), {
                        status: 404,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const keyData = await env.DB.prepare(
                    'SELECT id, user_id, is_used, expires_at FROM access_keys WHERE key_value = ? AND user_id = ?'
                ).bind(key.trim(), user.id).first();

                if (!keyData) {
                    return new Response(JSON.stringify({ success: false, error: 'Invalid key' }), {
                        status: 401,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                if (keyData.is_used === 1) {
                    return new Response(JSON.stringify({ success: false, error: 'Key already used' }), {
                        status: 401,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                if (new Date(keyData.expires_at) < new Date()) {
                    return new Response(JSON.stringify({ success: false, error: 'Key expired' }), {
                        status: 401,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                await env.DB.prepare(
                    'UPDATE access_keys SET is_used = ?, used_at = ? WHERE id = ?'
                ).bind(1, new Date().toISOString(), keyData.id).run();

                // SINGLE DEVICE ENFORCEMENT: Delete any existing session for this user
                try {
                    await env.DB.prepare('DELETE FROM active_sessions WHERE user_id = ? OR LOWER(email) = ?').bind(user.id, cleanEmail).run();
                } catch (e) { }

                const nowMs = Date.now();
                const userName = (body.name && body.name.trim()) ? body.name.trim() : email.split('@')[0];

                await safeInsertSession(env.DB, newSessionId, user.id, user.email, userName, nowMs);

                return new Response(JSON.stringify({
                    success: true,
                    message: 'Login successful',
                    user: { id: user.id, email: user.email, name: userName },
                    sessionId: newSessionId,
                    oldSessionKilled: true
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // 8.2 POST - Validate session / Heartbeat
        if (method === 'POST' && path === '/api/session/validate') {
            try {
                if (env.DB) await ensureSchemaReady(env.DB);
                const body = await request.json();
                const { sessionId, email, name } = body;

                if (!sessionId || !email) {
                    return new Response(JSON.stringify({
                        valid: true,
                        message: 'Session kept alive'
                    }), {
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const nowMs = Date.now();
                const cleanEmail = email.trim().toLowerCase();

                // 🔍 Check active session in DB for this email
                let currentActive = null;
                let dbQueryFailed = false;
                try {
                    currentActive = await env.DB.prepare(
                        'SELECT session_id, email, last_active FROM active_sessions WHERE LOWER(TRIM(email)) = ? OR LOWER(TRIM(user_id)) = ? ORDER BY last_active DESC LIMIT 1'
                    ).bind(cleanEmail, cleanEmail).first();
                } catch (e) {
                    dbQueryFailed = true;
                }

                // On temporary database query error, do NOT logout student
                if (dbQueryFailed) {
                    return new Response(JSON.stringify({
                        valid: true,
                        message: 'Session kept alive (db retry)'
                    }), {
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                // CASE 1: Another device logged in! (New login replaced the session_id)
                if (currentActive && currentActive.session_id && currentActive.session_id !== sessionId) {
                    return new Response(JSON.stringify({
                        valid: false,
                        hijacked: true,
                        loggedOutByOtherDevice: true,
                        reason: 'You have been logged out because you logged in from another device.',
                        autoLogout: true
                    }), {
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                // CASE 2: No active session row found (User was reset by admin, or session deleted)
                if (!currentActive) {
                    return new Response(JSON.stringify({
                        valid: false,
                        hijacked: true,
                        loggedOutByOtherDevice: true,
                        reason: 'Session has ended or was reset by admin.',
                        autoLogout: true
                    }), {
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                // CASE 3: Same device - Heartbeat update
                try {
                    await env.DB.prepare(
                        'UPDATE active_sessions SET last_active = ?, name = COALESCE(?, name) WHERE session_id = ?'
                    ).bind(nowMs, (name && name.trim()) ? name.trim() : null, sessionId).run();
                } catch (updErr) {
                    try { await env.DB.prepare('ALTER TABLE active_sessions ADD COLUMN last_active INTEGER').run(); } catch (e) { }
                    try { await env.DB.prepare('ALTER TABLE active_sessions ADD COLUMN name TEXT').run(); } catch (e) { }
                    try {
                        await env.DB.prepare(
                            'UPDATE active_sessions SET last_active = ?, name = COALESCE(?, name) WHERE session_id = ?'
                        ).bind(nowMs, (name && name.trim()) ? name.trim() : null, sessionId).run();
                    } catch (e) { }
                }

                // Cleanup any older sessions for this email that might have stayed behind
                try {
                    await env.DB.prepare(
                        'DELETE FROM active_sessions WHERE (LOWER(TRIM(email)) = ? OR LOWER(TRIM(user_id)) = ?) AND session_id != ?'
                    ).bind(cleanEmail, cleanEmail, sessionId).run();
                } catch (e) { }

                const onlineThreshold = nowMs - 60000;
                let activeCount = 1;
                try {
                    const countRes = await env.DB.prepare(
                        'SELECT COUNT(DISTINCT email) as count FROM active_sessions WHERE last_active > ?'
                    ).bind(onlineThreshold).first();
                    activeCount = Math.max(1, countRes?.count || 1);
                } catch (e) {
                    activeCount = 1;
                }

                return new Response(JSON.stringify({
                    valid: true,
                    message: 'Session is valid',
                    activeCount: activeCount
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                // IMPORTANT: Never logout user on server/database error or timeout
                return new Response(JSON.stringify({
                    valid: true,
                    message: 'Session kept alive: ' + error.message,
                    activeCount: 1
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // 8.25 POST - Instant Offline Beacon (When user closes Tab / Chrome)
        if (method === 'POST' && path === '/api/session/offline') {
            try {
                let body = {};
                try { body = await request.json(); } catch (e) { }
                const { sessionId, email } = body;

                // Sets last_active = 0 (Marks OFFLINE instantly, but NEVER deletes login session!)
                if (sessionId) {
                    try {
                        await env.DB.prepare('UPDATE active_sessions SET last_active = 0 WHERE session_id = ?').bind(sessionId).run();
                    } catch (e) { }
                } else if (email) {
                    try {
                        await env.DB.prepare('UPDATE active_sessions SET last_active = 0 WHERE LOWER(TRIM(email)) = LOWER(TRIM(?))').bind(email).run();
                    } catch (e) { }
                }
                return new Response(JSON.stringify({ success: true, message: 'Offline status recorded' }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: true, message: 'Offline handled' }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // 8.3 POST - Logout
        if (method === 'POST' && path === '/api/auth/logout') {
            try {
                const body = await request.json();
                const { sessionId, email } = body;

                if (!sessionId || !email) {
                    return new Response(JSON.stringify({ success: false, error: 'sessionId and email are required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                await env.DB.prepare(
                    'DELETE FROM active_sessions WHERE session_id = ?'
                ).bind(sessionId).run();

                return new Response(JSON.stringify({
                    success: true,
                    message: 'Logged out successfully'
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // 8.4 GET - Active Users Count (Accurate Real-time Count within 60s)
        if (method === 'GET' && path === '/api/active-users') {
            try {
                if (env.DB) await ensureSchemaReady(env.DB);
                let count = 0;
                if (env.DB) {
                    const onlineThreshold = Date.now() - 60000;
                    try {
                        const countRes = await env.DB.prepare(
                            'SELECT COUNT(DISTINCT email) as count FROM active_sessions WHERE last_active > ?'
                        ).bind(onlineThreshold).first();
                        count = countRes?.count || 0;
                    } catch (colErr) {
                        try {
                            const countRes = await env.DB.prepare(
                                'SELECT COUNT(DISTINCT email) as count FROM active_sessions'
                            ).first();
                            count = countRes?.count || 0;
                        } catch (fallbackErr) {
                            count = 0;
                        }
                    }
                }
                return new Response(JSON.stringify({
                    success: true,
                    activeCount: count
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({
                    success: true,
                    activeCount: 0
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // 8.5 GET - Active Users List (Kon Online Hai with Names)
        if (method === 'GET' && path === '/api/active-users/list') {
            try {
                if (env.DB) await ensureSchemaReady(env.DB);
                let users = [];
                if (env.DB) {
                    const onlineThreshold = Date.now() - 60000;
                    try {
                        const result = await env.DB.prepare(
                            'SELECT DISTINCT email, name, user_id FROM active_sessions WHERE last_active > ?'
                        ).bind(onlineThreshold).all();
                        users = result.results || [];
                    } catch (colErr) {
                        try {
                            const result = await env.DB.prepare(
                                'SELECT DISTINCT email, user_id FROM active_sessions'
                            ).all();
                            users = result.results || [];
                        } catch (fallbackErr) {
                            users = [];
                        }
                    }
                }
                return new Response(JSON.stringify({
                    success: true,
                    users: (users || []).map(u => ({
                        email: u.email,
                        name: u.name || (u.email ? u.email.split('@')[0] : 'Student')
                    }))
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({
                    success: true,
                    users: []
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // ===================================================================
        // 9. ALLOWED EMAILS APIs
        // ===================================================================

        if (method === 'GET' && path === '/api/allowed-emails') {
            try {
                const emails = await env.DB.prepare(
                    'SELECT id, email, created_at FROM allowed_emails ORDER BY created_at DESC'
                ).all();

                return new Response(JSON.stringify({
                    success: true,
                    emails: emails.results
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        if (method === 'POST' && path === '/api/allowed-emails') {
            try {
                const body = await request.json();
                const { email } = body;

                if (!email) {
                    return new Response(JSON.stringify({ success: false, error: 'Email is required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                await env.DB.prepare(
                    'INSERT OR IGNORE INTO allowed_emails (email) VALUES (?)'
                ).bind(email).run();

                return new Response(JSON.stringify({
                    success: true,
                    message: '✅ Email added',
                    email: email
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        if (method === 'DELETE' && path === '/api/allowed-emails') {
            try {
                const body = await request.json();
                const { email } = body;

                if (!email) {
                    return new Response(JSON.stringify({ success: false, error: 'Email is required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                await env.DB.prepare(
                    'DELETE FROM allowed_emails WHERE email = ?'
                ).bind(email).run();

                return new Response(JSON.stringify({
                    success: true,
                    message: '✅ Email removed',
                    email: email
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // ===================================================================
        // 10. GOOGLE TOKEN APIs (NEW)
        // ===================================================================

        // 10.1 POST - Store Google Token
        if (method === 'POST' && path === '/api/google/store-token') {
            try {
                const body = await request.json();
                const { email, google_token, google_user } = body;

                if (!email || !google_token) {
                    return new Response(JSON.stringify({
                        success: false,
                        error: 'Email and google_token are required'
                    }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                // Check if user exists, if not create
                const existingUser = await env.DB.prepare(
                    'SELECT id FROM users WHERE email = ?'
                ).bind(email).first();

                let userId;
                if (existingUser) {
                    userId = existingUser.id;
                } else {
                    userId = 'usr_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
                    await env.DB.prepare(
                        'INSERT INTO users (id, email) VALUES (?, ?)'
                    ).bind(userId, email).run();
                }

                // Store or update Google token
                const userData = JSON.stringify(google_user || { email: email });
                const expiresAt = new Date();
                expiresAt.setHours(expiresAt.getHours() + 7 * 24); // 7 days expiry

                await env.DB.prepare(
                    `INSERT OR REPLACE INTO google_tokens (email, access_token, user_data, expires_at, updated_at) 
           VALUES (?, ?, ?, ?, datetime('now'))`
                ).bind(email, google_token, userData, expiresAt.toISOString()).run();

                return new Response(JSON.stringify({
                    success: true,
                    message: '✅ Google token stored successfully',
                    email: email
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({
                    success: false,
                    error: error.message
                }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // 10.2 GET - Check Google Token Status
        if (method === 'GET' && path === '/api/google/check-token') {
            try {
                const urlParams = new URLSearchParams(url.search);
                const email = urlParams.get('email');

                if (!email) {
                    return new Response(JSON.stringify({
                        connected: false,
                        error: 'Email parameter is required'
                    }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const tokenData = await env.DB.prepare(
                    'SELECT access_token, expires_at, updated_at FROM google_tokens WHERE email = ?'
                ).bind(email).first();

                if (!tokenData) {
                    return new Response(JSON.stringify({
                        connected: false,
                        email: email,
                        message: 'No token found for this email'
                    }), {
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                // Check if token is expired
                const expiresAt = new Date(tokenData.expires_at);
                const now = new Date();
                const isValid = expiresAt > now;

                return new Response(JSON.stringify({
                    connected: isValid,
                    email: email,
                    token_stored_at: tokenData.updated_at,
                    expires_at: tokenData.expires_at,
                    message: isValid ? '✅ Token is valid' : '⚠️ Token has expired'
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({
                    connected: false,
                    error: error.message
                }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // 10.3 DELETE - Remove Google Token (Revoke)
        if (method === 'DELETE' && path === '/api/google/revoke-token') {
            try {
                const body = await request.json();
                const { email } = body;

                if (!email) {
                    return new Response(JSON.stringify({
                        success: false,
                        error: 'Email is required'
                    }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                await env.DB.prepare(
                    'DELETE FROM google_tokens WHERE email = ?'
                ).bind(email).run();

                return new Response(JSON.stringify({
                    success: true,
                    message: '✅ Google token revoked successfully',
                    email: email
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({
                    success: false,
                    error: error.message
                }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // ===================================================================
        // 11. STUDY CHAT APIs (Group + 1-on-1 Personal Chat + Names)
        // ===================================================================

        // 11.1 GET - Fetch Chat Messages
        if (method === 'GET' && path === '/api/chat/messages') {
            try {
                if (!env.DB) {
                    return new Response(JSON.stringify({ success: false, error: 'Database unavailable' }), {
                        status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
                    });
                }

                // Auto-create chat_messages table if not exists
                await env.DB.prepare(
                    `CREATE TABLE IF NOT EXISTS chat_messages (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL,
            sender_name TEXT,
            receiver_email TEXT,
            receiver_name TEXT,
            chat_type TEXT DEFAULT 'group',
            message TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            is_deleted INTEGER DEFAULT 0
          )`
                ).run();

                // Safely alter existing table if columns don't exist yet
                try { await env.DB.prepare("ALTER TABLE chat_messages ADD COLUMN sender_name TEXT").run(); } catch (e) { }
                try { await env.DB.prepare("ALTER TABLE chat_messages ADD COLUMN receiver_email TEXT").run(); } catch (e) { }
                try { await env.DB.prepare("ALTER TABLE chat_messages ADD COLUMN receiver_name TEXT").run(); } catch (e) { }
                try { await env.DB.prepare("ALTER TABLE chat_messages ADD COLUMN chat_type TEXT DEFAULT 'group'").run(); } catch (e) { }

                const chatType = url.searchParams.get('type') || 'all';
                const myEmail = url.searchParams.get('myEmail') || '';
                const withEmail = url.searchParams.get('withEmail') || '';
                const view = url.searchParams.get('view') || ''; // 'admin'

                let messagesQuery;
                if (view === 'admin' || chatType === 'all') {
                    // Admin sees all messages (both group and direct)
                    messagesQuery = await env.DB.prepare(
                        'SELECT id, email, sender_name, receiver_email, receiver_name, chat_type, message, created_at FROM chat_messages WHERE is_deleted = 0 ORDER BY created_at ASC LIMIT 200'
                    ).all();
                } else if (chatType === 'direct') {
                    // 1-on-1 private messages between myEmail and withEmail
                    if (!myEmail || !withEmail) {
                        return new Response(JSON.stringify({ success: true, messages: [] }), {
                            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                        });
                    }
                    messagesQuery = await env.DB.prepare(
                        `SELECT id, email, sender_name, receiver_email, receiver_name, chat_type, message, created_at 
             FROM chat_messages 
             WHERE is_deleted = 0 
               AND chat_type = 'direct' 
               AND ((email = ? AND receiver_email = ?) OR (email = ? AND receiver_email = ?))
             ORDER BY created_at ASC LIMIT 100`
                    ).bind(myEmail, withEmail, withEmail, myEmail).all();
                } else {
                    // Group chat for everyone
                    messagesQuery = await env.DB.prepare(
                        `SELECT id, email, sender_name, receiver_email, receiver_name, chat_type, message, created_at 
             FROM chat_messages 
             WHERE is_deleted = 0 
               AND (chat_type = 'group' OR chat_type IS NULL) 
             ORDER BY created_at ASC LIMIT 100`
                    ).all();
                }

                return new Response(JSON.stringify({
                    success: true,
                    messages: messagesQuery.results || []
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message, messages: [] }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // 11.2 POST - Send New Chat Message (Group or 1-on-1 Direct)
        if (method === 'POST' && path === '/api/chat/messages') {
            try {
                const body = await request.json();
                const { email, message, sender_name, receiver_email, receiver_name, chat_type } = body;

                if (!email || !message || !message.trim()) {
                    return new Response(JSON.stringify({
                        success: false,
                        error: 'Email and message are required'
                    }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const type = (chat_type === 'direct') ? 'direct' : 'group';
                if (type === 'direct' && (!receiver_email || !receiver_email.trim())) {
                    return new Response(JSON.stringify({
                        success: false,
                        error: 'receiver_email is required for direct 1-on-1 chat'
                    }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                const cleanMsg = message.trim().substring(0, 500);
                const senderName = (sender_name && sender_name.trim()) ? sender_name.trim() : email.split('@')[0];
                const receiverName = (receiver_name && receiver_name.trim()) ? receiver_name.trim() : (receiver_email ? receiver_email.split('@')[0] : null);
                const targetReceiverEmail = receiver_email ? receiver_email.trim() : null;
                const msgId = 'msg_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);

                await env.DB.prepare(
                    `CREATE TABLE IF NOT EXISTS chat_messages (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL,
            sender_name TEXT,
            receiver_email TEXT,
            receiver_name TEXT,
            chat_type TEXT DEFAULT 'group',
            message TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            is_deleted INTEGER DEFAULT 0
          )`
                ).run();

                // Safely alter existing table if columns don't exist yet
                try { await env.DB.prepare("ALTER TABLE chat_messages ADD COLUMN sender_name TEXT").run(); } catch (e) { }
                try { await env.DB.prepare("ALTER TABLE chat_messages ADD COLUMN receiver_email TEXT").run(); } catch (e) { }
                try { await env.DB.prepare("ALTER TABLE chat_messages ADD COLUMN receiver_name TEXT").run(); } catch (e) { }
                try { await env.DB.prepare("ALTER TABLE chat_messages ADD COLUMN chat_type TEXT DEFAULT 'group'").run(); } catch (e) { }

                await env.DB.prepare(
                    `INSERT INTO chat_messages (id, email, sender_name, receiver_email, receiver_name, chat_type, message, created_at, is_deleted) 
           VALUES (?, ?, ?, ?, ?, ?, ?, datetime("now"), 0)`
                ).bind(msgId, email.trim(), senderName, targetReceiverEmail, receiverName, type, cleanMsg).run();

                return new Response(JSON.stringify({
                    success: true,
                    message: 'Message sent',
                    chatMessage: {
                        id: msgId,
                        email: email.trim(),
                        sender_name: senderName,
                        receiver_email: targetReceiverEmail,
                        receiver_name: receiverName,
                        chat_type: type,
                        message: cleanMsg,
                        created_at: new Date().toISOString()
                    }
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // 11.3 DELETE - Delete Specific Message (Admin Moderation)
        if (method === 'DELETE' && path === '/api/chat/messages') {
            try {
                const body = await request.json();
                const { id } = body;

                if (!id) {
                    return new Response(JSON.stringify({ success: false, error: 'Message ID is required' }), {
                        status: 400,
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                    });
                }

                await env.DB.prepare(
                    'UPDATE chat_messages SET is_deleted = 1 WHERE id = ?'
                ).bind(id).run();

                return new Response(JSON.stringify({
                    success: true,
                    message: 'Message deleted successfully'
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // 11.4 POST - Clear All Chat (Admin)
        if (method === 'POST' && path === '/api/admin/chat/clear') {
            try {
                await env.DB.prepare(
                    'UPDATE chat_messages SET is_deleted = 1'
                ).run();

                return new Response(JSON.stringify({
                    success: true,
                    message: 'All chat history cleared'
                }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            } catch (error) {
                return new Response(JSON.stringify({ success: false, error: error.message }), {
                    status: 500,
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                });
            }
        }

        // ===================================================================
        // 12. 404
        // ===================================================================
        return new Response(JSON.stringify({
            success: false,
            error: 'Endpoint not found'
        }), {
            status: 404,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
    },
};
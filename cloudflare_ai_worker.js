// ============================================================================
// SPIDER CLASSES - DEDICATED NIMCET AI MENTOR WORKER (Cloudflare Workers)
// Separate Cloudflare Account + Separate D1 Binding (AI_DB)
//
// Required Bindings & Secrets (Cloudflare Dashboard -> Settings -> Variables):
//   - D1 Database binding : AI_DB
//   - Secret              : GEMINI_API_KEY
//   - Secret              : GROQ_API_KEY
//   - Secret              : AI_SECRET          (shared secret with Render proxy)
//   - Env Var (optional)  : DAILY_CHAT_LIMIT   (default: "3")
//   - Env Var (optional)  : GROQ_MODEL         (default: "llama-3.3-70b-versatile")
//   - Env Var (optional)  : GEMINI_MODEL       (default: "gemini-2.5-flash")
//   - Env Var (optional)  : ALLOWED_ORIGINS    (comma-separated origins, optional)
// ============================================================================

const DEFAULT_DAILY_CHAT_LIMIT = 3;
const DEFAULT_GROQ_MODEL = 'llama-3.3-70b-versatile';
const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
const MAX_CHAT_HISTORY_CONTEXT = 8;      // Last 8 messages sent for context memory
const MAX_CHAT_HISTORY_STORED = 60;      // Keep max 60 rows per student in D1
const MAX_RECENT_ACTIVITY_STORED = 20;   // Keep max 20 recent lectures per student
const MAX_USER_MESSAGE_CHARS = 1500;
const GROQ_MAX_PROMPT_CHARS = 9000;      // Larger prompts go straight to Gemini
const PROVIDER_TIMEOUT_MS = 12000;

// In-memory Circuit Breaker (per isolate)
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_WINDOW_MS = 60 * 1000;
const CIRCUIT_COOLDOWN_MS = 45 * 1000;

const circuitState = {
  groq: { failures: [], openUntil: 0 },
  gemini: { failures: [], openUntil: 0 }
};

function isCircuitOpen(provider) {
  const s = circuitState[provider];
  if (!s) return false;
  if (Date.now() < s.openUntil) return true;
  if (s.openUntil && Date.now() >= s.openUntil) {
    s.openUntil = 0;
    s.failures = [];
  }
  return false;
}

function recordProviderFailure(provider) {
  const s = circuitState[provider];
  if (!s) return;
  const now = Date.now();
  s.failures = s.failures.filter(ts => now - ts < CIRCUIT_WINDOW_MS);
  s.failures.push(now);
  if (s.failures.length >= CIRCUIT_FAILURE_THRESHOLD) {
    s.openUntil = now + CIRCUIT_COOLDOWN_MS;
    s.failures = [];
  }
}

function recordProviderSuccess(provider) {
  const s = circuitState[provider];
  if (!s) return;
  s.failures = [];
  s.openUntil = 0;
}

// ============================================================================
// Helpers
// ============================================================================

function getIstDateString() {
  const now = new Date();
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10); // YYYY-MM-DD in IST
}

function getDailyLimit(env) {
  const parsed = parseInt(env.DAILY_CHAT_LIMIT, 10);
  if (Number.isFinite(parsed) && parsed > 0 && parsed <= 100) return parsed;
  return DEFAULT_DAILY_CHAT_LIMIT;
}

function normalizeUserId(raw) {
  const clean = String(raw || '').trim();
  if (!clean || clean.length < 2 || clean.length > 128) return '';
  if (!/^[a-zA-Z0-9._:@-]+$/.test(clean)) return '';
  return clean;
}

function safeStr(val, maxLen = 300) {
  return String(val === null || val === undefined ? '' : val).trim().slice(0, maxLen);
}

function timingSafeEqual(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function buildCorsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const configured = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  let allowOrigin = '*';
  if (configured.length > 0) {
    allowOrigin = configured.includes(origin) ? origin : configured[0];
  } else if (origin) {
    allowOrigin = origin;
  }

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-AI-Secret, Authorization',
    'Access-Control-Max-Age': '86400'
  };
}

function jsonResponse(data, status, corsHeaders) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function verifySecret(request, env) {
  const expected = String(env.AI_SECRET || '').trim();
  if (!expected) {
    return { ok: false, status: 500, error: 'AI_SECRET is not configured on AI Worker.' };
  }
  const provided = request.headers.get('X-AI-Secret') || '';
  if (!provided || !timingSafeEqual(provided, expected)) {
    return { ok: false, status: 401, error: 'Unauthorized: invalid or missing X-AI-Secret header.' };
  }
  return { ok: true };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchWithTimeout(url, options, timeoutMs = PROVIDER_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ============================================================================
// DB Helpers (AI_DB)
// ============================================================================

async function getStudentProfile(db, userId) {
  return db.prepare('SELECT * FROM ai_students WHERE user_id = ?').bind(userId).first();
}

async function getRecentActivity(db, userId, limit = 5) {
  const res = await db
    .prepare(
      'SELECT lecture_id, lecture_title, chapter_name, subject_name, watched_at FROM ai_recent_activity WHERE user_id = ? ORDER BY watched_at DESC, id DESC LIMIT ?'
    )
    .bind(userId, limit)
    .all();
  return res.results || [];
}

async function getChatHistory(db, userId, limit = 30) {
  const res = await db
    .prepare(
      'SELECT id, role, message, provider, created_at FROM ai_chat_history WHERE user_id = ? ORDER BY id DESC LIMIT ?'
    )
    .bind(userId, limit)
    .all();
  return (res.results || []).reverse();
}

async function getDailyUsageCount(db, userId, istDate) {
  const row = await db
    .prepare('SELECT msg_count FROM ai_daily_usage WHERE user_id = ? AND usage_date = ?')
    .bind(userId, istDate)
    .first();
  return row ? Number(row.msg_count || 0) : 0;
}

async function incrementDailyUsage(db, userId, istDate) {
  await db
    .prepare(
      `INSERT INTO ai_daily_usage (user_id, usage_date, msg_count, updated_at)
       VALUES (?, ?, 1, datetime('now'))
       ON CONFLICT(user_id, usage_date)
       DO UPDATE SET msg_count = msg_count + 1, updated_at = datetime('now')`
    )
    .bind(userId, istDate)
    .run();
}

function parseSubjectProgress(rawJson) {
  try {
    const parsed = JSON.parse(rawJson || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function formatStudentSummary(student) {
  const totalWatched = Number(student.total_watched || 0);
  const totalLectures = Number(student.total_lectures || 0);
  const backlog = Math.max(0, totalLectures - totalWatched);
  const subjects = parseSubjectProgress(student.subject_progress_json);

  return {
    user_id: student.user_id,
    name: student.name || 'Student',
    verified: true,
    total_watched: totalWatched,
    total_lectures: totalLectures,
    backlog,
    last_lecture_title: student.last_lecture_title || '',
    last_chapter_name: student.last_chapter_name || '',
    last_subject_name: student.last_subject_name || '',
    subject_progress: subjects
  };
}

async function trimOldRows(db, userId) {
  try {
    await db
      .prepare(
        `DELETE FROM ai_chat_history
         WHERE user_id = ? AND id NOT IN (
           SELECT id FROM ai_chat_history WHERE user_id = ? ORDER BY id DESC LIMIT ?
         )`
      )
      .bind(userId, userId, MAX_CHAT_HISTORY_STORED)
      .run();
  } catch (e) { }

  try {
    await db
      .prepare(
        `DELETE FROM ai_recent_activity
         WHERE user_id = ? AND id NOT IN (
           SELECT id FROM ai_recent_activity WHERE user_id = ? ORDER BY watched_at DESC, id DESC LIMIT ?
         )`
      )
      .bind(userId, userId, MAX_RECENT_ACTIVITY_STORED)
      .run();
  } catch (e) { }
}

// ============================================================================
// NIMCET-Only System Prompt Builder
// ============================================================================

function buildNimcetSystemPrompt(student, recentActivity) {
  const summary = formatStudentSummary(student);
  const subjectLines = summary.subject_progress.length
    ? summary.subject_progress
        .map(s => {
          const w = Number(s.watched || 0);
          const t = Number(s.total || 0);
          const p = Math.max(0, t - w);
          return `- ${safeStr(s.name || s.subject || 'Subject', 40)}: ${w}/${t} completed (${p} backlog)`;
        })
        .join('\n')
    : '- Subject breakdown not synced yet.';

  const recentLines = recentActivity.length
    ? recentActivity
        .map((r, i) => `${i + 1}. ${safeStr(r.lecture_title, 120)} (${safeStr(r.chapter_name, 60)} | ${safeStr(r.subject_name, 40)})`)
        .join('\n')
    : '- No recent lecture activity recorded yet.';

  return [
    'You are "Spider AI", the dedicated personal NIMCET Mentor for Spider Classes.',
    'STRICT SCOPE RULE:',
    '- Answer ONLY from the NIMCET exam perspective: Mathematics, Analytical Ability & Logical Reasoning, Computer Awareness, General English, Quantitative Aptitude, backlog recovery strategy, revision plan, timetable, and mock test strategy.',
    '- If the user asks anything unrelated to NIMCET/study/exams, politely refuse in 1-2 lines and steer them back to NIMCET preparation.',
    'STYLE:',
    '- Reply concisely in clear Hinglish (mix of simple Hindi in Latin script + English terms), supportive and focused.',
    '- Remember the conversation context and address the student by name naturally.',
    '- When discussing backlogs or "what to study next", use the EXACT verified numbers below.',
    '',
    'VERIFIED STUDENT SNAPSHOT:',
    `- Student Name: ${summary.name}`,
    `- Student ID: ${summary.user_id}`,
    `- Lectures Completed: ${summary.total_watched} / ${summary.total_lectures}`,
    `- Total Pending Backlog: ${summary.backlog} lectures`,
    `- Last Watched Lecture: ${summary.last_lecture_title || 'None yet'}${summary.last_chapter_name ? ' (' + summary.last_chapter_name + ')' : ''}`,
    'Subject-wise Progress:',
    subjectLines,
    'Recent Watched Lectures:',
    recentLines
  ].join('\n');
}

// ============================================================================
// LLM Providers (Groq Primary + Gemini Fallback, Backoff + Circuit Breaker)
// ============================================================================

async function callGroq(env, systemPrompt, historyMessages, userPrompt, maxTokens = 450) {
  const apiKey = String(env.GROQ_API_KEY || '').trim();
  if (!apiKey) throw new Error('GROQ_API_KEY not configured');
  if (isCircuitOpen('groq')) throw new Error('Groq circuit open (cooldown)');

  const model = safeStr(env.GROQ_MODEL || DEFAULT_GROQ_MODEL, 100);
  const messages = [{ role: 'system', content: systemPrompt }];
  for (const m of historyMessages) {
    messages.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.message || '') });
  }
  messages.push({ role: 'user', content: userPrompt });

  const bodyStr = JSON.stringify({
    model,
    messages,
    temperature: 0.45,
    max_tokens: maxTokens
  });

  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchWithTimeout('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: bodyStr
      });

      if (res.status === 413) {
        throw new Error('GROQ_PAYLOAD_TOO_LARGE');
      }

      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`Groq HTTP ${res.status}`);
        if (attempt === 0) {
          const retryAfter = parseFloat(res.headers.get('retry-after') || '0');
          const waitMs = retryAfter > 0 && retryAfter <= 3 ? retryAfter * 1000 : 700 + Math.floor(Math.random() * 350);
          await sleep(waitMs);
          continue;
        }
        recordProviderFailure('groq');
        throw lastErr;
      }

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        recordProviderFailure('groq');
        throw new Error(`Groq HTTP ${res.status}: ${errBody.slice(0, 180)}`);
      }

      const data = await res.json();
      const text = safeStr(data?.choices?.[0]?.message?.content || '', 4000);
      if (!text) {
        recordProviderFailure('groq');
        throw new Error('Groq returned empty output');
      }

      recordProviderSuccess('groq');
      return { text, provider: 'groq', model };
    } catch (err) {
      if (err && err.message === 'GROQ_PAYLOAD_TOO_LARGE') throw err;
      lastErr = err;
      if (attempt === 1) {
        recordProviderFailure('groq');
        throw lastErr;
      }
      await sleep(600);
    }
  }
  throw lastErr || new Error('Groq call failed');
}

async function callGemini(env, systemPrompt, historyMessages, userPrompt, maxTokens = 500) {
  const apiKey = String(env.GEMINI_API_KEY || '').trim();
  if (!apiKey) throw new Error('GEMINI_API_KEY not configured');
  if (isCircuitOpen('gemini')) throw new Error('Gemini circuit open (cooldown)');

  const model = safeStr(env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL, 100);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const contents = [];
  for (const m of historyMessages) {
    contents.push({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(m.message || '') }]
    });
  }
  contents.push({
    role: 'user',
    parts: [{ text: userPrompt }]
  });

  const bodyStr = JSON.stringify({
    system_instruction: { parts: [{ text: systemPrompt }] },
    contents,
    generationConfig: {
      temperature: 0.45,
      maxOutputTokens: maxTokens
    }
  });

  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bodyStr
      });

      if (res.status === 429 || res.status === 503 || res.status >= 500) {
        lastErr = new Error(`Gemini HTTP ${res.status}`);
        if (attempt === 0) {
          const retryAfter = parseFloat(res.headers.get('retry-after') || '0');
          const waitMs = retryAfter > 0 && retryAfter <= 3 ? retryAfter * 1000 : 900 + Math.floor(Math.random() * 400);
          await sleep(waitMs);
          continue;
        }
        recordProviderFailure('gemini');
        throw lastErr;
      }

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        recordProviderFailure('gemini');
        throw new Error(`Gemini HTTP ${res.status}: ${errBody.slice(0, 180)}`);
      }

      const data = await res.json();
      const candidate = data?.candidates?.[0];
      const parts = candidate?.content?.parts || [];
      const text = safeStr(parts.map(p => p.text || '').join('\n'), 4000);
      if (!text) {
        const finishReason = candidate?.finishReason || data?.promptFeedback?.blockReason || 'EMPTY';
        recordProviderFailure('gemini');
        throw new Error(`Gemini returned empty output (${finishReason})`);
      }

      recordProviderSuccess('gemini');
      return { text, provider: 'gemini', model };
    } catch (err) {
      lastErr = err;
      if (attempt === 1) {
        recordProviderFailure('gemini');
        throw lastErr;
      }
      await sleep(700);
    }
  }
  throw lastErr || new Error('Gemini call failed');
}

async function generateWithFailover(env, systemPrompt, historyMessages, userPrompt, opts = {}) {
  const maxTokens = opts.maxTokens || 450;
  const approxPromptLen = systemPrompt.length + userPrompt.length + historyMessages.reduce((s, m) => s + String(m.message || '').length, 0);
  const preferGemini = !!opts.preferGemini || approxPromptLen > GROQ_MAX_PROMPT_CHARS;

  const order = preferGemini ? ['gemini', 'groq'] : ['groq', 'gemini'];
  const errors = [];

  for (const provider of order) {
    try {
      if (provider === 'groq') {
        return await callGroq(env, systemPrompt, historyMessages, userPrompt, maxTokens);
      }
      return await callGemini(env, systemPrompt, historyMessages, userPrompt, maxTokens);
    } catch (err) {
      errors.push(`${provider}: ${err.message}`);
    }
  }

  throw new Error(`All AI providers unavailable (${errors.join(' | ')})`);
}

function buildFallbackDailyPlan(student) {
  const summary = formatStudentSummary(student);
  const topPending = [...summary.subject_progress]
    .map(s => ({ name: s.name || 'Math', pending: Math.max(0, Number(s.total || 0) - Number(s.watched || 0)) }))
    .filter(s => s.pending > 0)
    .sort((a, b) => b.pending - a.pending)
    .slice(0, 2);

  const headline = `Aaj ka NIMCET Target, ${summary.name}!`;
  const nextAction = summary.last_lecture_title
    ? `Continue after "${summary.last_lecture_title}"`
    : 'Aaj ka pehla pending lecture start karein';
  const focusLine = topPending.length
    ? topPending.map(s => `${s.name} (${s.pending} pending)`).join(' + ')
    : 'Revision & Mock Practice';

  const planText = [
    `1. Backlog Focus: ${focusLine}`,
    `2. Next Step: ${nextAction}`,
    `3. Daily Habit: 2 lectures + 20 min PYQ/revision zaroor karein.`
  ].join('\n');

  return { headline, planText, nextAction, backlogCount: summary.backlog, provider: 'rule_fallback' };
}

// ============================================================================
// Worker Fetch Handler
// ============================================================================

export default {
  async fetch(request, env, ctx) {
    const corsHeaders = buildCorsHeaders(request, env);
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const path = url.pathname;

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    // 1. Lightweight Health Check (no DB / no LLM call)
    if (method === 'GET' && (path === '/' || path === '/ai/health')) {
      return jsonResponse({
        success: true,
        service: 'Spider Classes NIMCET AI Mentor Worker',
        status: 'ok',
        istDate: getIstDateString(),
        dailyChatLimit: getDailyLimit(env),
        dbBound: !!env.AI_DB
      }, 200, corsHeaders);
    }

    // 2. Security Gate: Every /ai/* route requires X-AI-Secret
    const auth = verifySecret(request, env);
    if (!auth.ok) {
      return jsonResponse({ success: false, error: auth.error }, auth.status, corsHeaders);
    }

    if (!env.AI_DB) {
      return jsonResponse({ success: false, error: 'AI_DB D1 binding is missing.' }, 500, corsHeaders);
    }

    const db = env.AI_DB;
    const istDate = getIstDateString();
    const dailyLimit = getDailyLimit(env);

    // 3. POST /ai/sync-profile  (Register / update student snapshot from portal)
    if (method === 'POST' && path === '/ai/sync-profile') {
      try {
        const body = await request.json();
        const userId = normalizeUserId(body.user_id || body.userId);
        if (!userId) {
          return jsonResponse({ success: false, error: 'Valid user_id is required.' }, 400, corsHeaders);
        }

        const email = safeStr(body.email || '', 160).toLowerCase();
        const name = safeStr(body.name || 'Student', 80) || 'Student';
        const role = safeStr(body.role || 'student', 20) || 'student';
        const totalWatched = Math.max(0, parseInt(body.total_watched ?? body.totalWatched ?? 0, 10) || 0);
        const totalLectures = Math.max(0, parseInt(body.total_lectures ?? body.totalLectures ?? 0, 10) || 0);

        let subjectProgress = [];
        if (Array.isArray(body.subject_progress || body.subjectProgress)) {
          subjectProgress = (body.subject_progress || body.subjectProgress).slice(0, 15).map(s => ({
            name: safeStr(s.name || s.subject || 'Subject', 40),
            watched: Math.max(0, parseInt(s.watched || 0, 10) || 0),
            total: Math.max(0, parseInt(s.total || 0, 10) || 0)
          }));
        }

        const lastLec = body.last_lecture || body.lastLecture || null;
        const lastLectureId = safeStr(lastLec?.id || body.last_lecture_id || '', 120);
        const lastLectureTitle = safeStr(lastLec?.title || body.last_lecture_title || '', 180);
        const lastChapterName = safeStr(lastLec?.chapter_name || lastLec?.chapterName || body.last_chapter_name || '', 120);
        const lastSubjectName = safeStr(lastLec?.subject_name || lastLec?.subjectName || body.last_subject_name || '', 60);
        const lastWatchedAt = lastLectureTitle ? new Date().toISOString() : '';

        await db
          .prepare(
            `INSERT INTO ai_students (
               user_id, email, name, role, total_watched, total_lectures, subject_progress_json,
               last_lecture_id, last_lecture_title, last_chapter_name, last_subject_name,
               last_watched_at, verified_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
             ON CONFLICT(user_id) DO UPDATE SET
               email = CASE WHEN excluded.email != '' THEN excluded.email ELSE ai_students.email END,
               name = CASE WHEN excluded.name != '' THEN excluded.name ELSE ai_students.name END,
               role = excluded.role,
               total_watched = excluded.total_watched,
               total_lectures = CASE WHEN excluded.total_lectures > 0 THEN excluded.total_lectures ELSE ai_students.total_lectures END,
               subject_progress_json = CASE WHEN excluded.subject_progress_json != '[]' THEN excluded.subject_progress_json ELSE ai_students.subject_progress_json END,
               last_lecture_id = CASE WHEN excluded.last_lecture_id != '' THEN excluded.last_lecture_id ELSE ai_students.last_lecture_id END,
               last_lecture_title = CASE WHEN excluded.last_lecture_title != '' THEN excluded.last_lecture_title ELSE ai_students.last_lecture_title END,
               last_chapter_name = CASE WHEN excluded.last_chapter_name != '' THEN excluded.last_chapter_name ELSE ai_students.last_chapter_name END,
               last_subject_name = CASE WHEN excluded.last_subject_name != '' THEN excluded.last_subject_name ELSE ai_students.last_subject_name END,
               last_watched_at = CASE WHEN excluded.last_watched_at != '' THEN excluded.last_watched_at ELSE ai_students.last_watched_at END,
               verified_at = datetime('now'),
               updated_at = datetime('now')`
          )
          .bind(
            userId, email, name, role, totalWatched, totalLectures, JSON.stringify(subjectProgress),
            lastLectureId, lastLectureTitle, lastChapterName, lastSubjectName, lastWatchedAt
          )
          .run();

        if (lastLectureId && lastLectureTitle) {
          const lastRow = await db
            .prepare('SELECT lecture_id FROM ai_recent_activity WHERE user_id = ? ORDER BY id DESC LIMIT 1')
            .bind(userId)
            .first();
          if (!lastRow || lastRow.lecture_id !== lastLectureId) {
            await db
              .prepare(
                'INSERT INTO ai_recent_activity (user_id, lecture_id, lecture_title, chapter_name, subject_name, watched_at) VALUES (?, ?, ?, ?, ?, datetime(\'now\'))'
              )
              .bind(userId, lastLectureId, lastLectureTitle, lastChapterName, lastSubjectName)
              .run();
          }
          if (ctx && typeof ctx.waitUntil === 'function') {
            ctx.waitUntil(trimOldRows(db, userId));
          }
        }

        const updated = await getStudentProfile(db, userId);
        return jsonResponse({
          success: true,
          verified: true,
          student: formatStudentSummary(updated)
        }, 200, corsHeaders);
      } catch (err) {
        return jsonResponse({ success: false, error: 'Failed to sync profile: ' + err.message }, 500, corsHeaders);
      }
    }

    // 4. GET /ai/history?user_id=...  (Verifies student identity + returns isolated chat & quota)
    if (method === 'GET' && path === '/ai/history') {
      try {
        const userId = normalizeUserId(url.searchParams.get('user_id') || url.searchParams.get('userId'));
        if (!userId) {
          return jsonResponse({ success: false, verified: false, error: 'Valid user_id is required.' }, 400, corsHeaders);
        }

        const student = await getStudentProfile(db, userId);
        if (!student) {
          return jsonResponse({
            success: false,
            verified: false,
            error: 'Student identity not verified in AI database. Please sync profile first.'
          }, 403, corsHeaders);
        }

        const [messages, used, recent] = await Promise.all([
          getChatHistory(db, userId, 30),
          getDailyUsageCount(db, userId, istDate),
          getRecentActivity(db, userId, 5)
        ]);

        return jsonResponse({
          success: true,
          verified: true,
          student: formatStudentSummary(student),
          recentActivity: recent,
          messages,
          quota: {
            date: istDate,
            used,
            limit: dailyLimit,
            remaining: Math.max(0, dailyLimit - used),
            locked: used >= dailyLimit,
            resetsAt: '12:00 AM IST'
          }
        }, 200, corsHeaders);
      } catch (err) {
        return jsonResponse({ success: false, error: 'Failed to load history: ' + err.message }, 500, corsHeaders);
      }
    }

    // 5. POST /ai/chat  (Verifies user_id, checks hard daily limit, loads context, Groq <-> Gemini)
    if (method === 'POST' && path === '/ai/chat') {
      try {
        const body = await request.json();
        const userId = normalizeUserId(body.user_id || body.userId);
        const userMessage = safeStr(body.message || '', MAX_USER_MESSAGE_CHARS);

        if (!userId) {
          return jsonResponse({ success: false, verified: false, error: 'Valid user_id is required.' }, 400, corsHeaders);
        }
        if (!userMessage) {
          return jsonResponse({ success: false, error: 'Message cannot be empty.' }, 400, corsHeaders);
        }

        // Strict identity verification on every chat send
        const student = await getStudentProfile(db, userId);
        if (!student) {
          return jsonResponse({
            success: false,
            verified: false,
            error: 'Student identity not verified. Please sync your profile first.'
          }, 403, corsHeaders);
        }

        // Hard Server-Side Daily Lock Check (e.g., 3 messages/day per student)
        const used = await getDailyUsageCount(db, userId, istDate);
        if (used >= dailyLimit) {
          return jsonResponse({
            success: false,
            verified: true,
            locked: true,
            error: `Aaj ke aapke ${dailyLimit}/${dailyLimit} AI Mentor messages complete ho gaye hain. Kal 12:00 AM IST par dubara unlock hoga!`,
            quota: {
              date: istDate,
              used,
              limit: dailyLimit,
              remaining: 0,
              locked: true,
              resetsAt: '12:00 AM IST'
            }
          }, 429, corsHeaders);
        }

        // Load isolated context memory for this specific student
        const [history, recentActivity] = await Promise.all([
          getChatHistory(db, userId, MAX_CHAT_HISTORY_CONTEXT),
          getRecentActivity(db, userId, 5)
        ]);

        const systemPrompt = buildNimcetSystemPrompt(student, recentActivity);

        let aiResult;
        try {
          aiResult = await generateWithFailover(env, systemPrompt, history, userMessage, { maxTokens: 450 });
        } catch (aiErr) {
          // Do NOT increment usage quota when providers fail
          return jsonResponse({
            success: false,
            verified: true,
            error: 'AI abhi busy hai, thodi der baad dubara try karein. (Aapka daily message count nahi kata gaya.)',
            details: aiErr.message,
            quota: {
              date: istDate,
              used,
              limit: dailyLimit,
              remaining: Math.max(0, dailyLimit - used),
              locked: false,
              resetsAt: '12:00 AM IST'
            }
          }, 503, corsHeaders);
        }

        // Save user message + assistant reply + increment usage atomically
        await db.batch([
          db.prepare('INSERT INTO ai_chat_history (user_id, role, message, provider, created_at) VALUES (?, \'user\', ?, \'\', datetime(\'now\'))')
            .bind(userId, userMessage),
          db.prepare('INSERT INTO ai_chat_history (user_id, role, message, provider, created_at) VALUES (?, \'assistant\', ?, ?, datetime(\'now\'))')
            .bind(userId, aiResult.text, aiResult.provider),
          db.prepare(
            `INSERT INTO ai_daily_usage (user_id, usage_date, msg_count, updated_at)
             VALUES (?, ?, 1, datetime('now'))
             ON CONFLICT(user_id, usage_date)
             DO UPDATE SET msg_count = msg_count + 1, updated_at = datetime('now')`
          ).bind(userId, istDate)
        ]);

        if (ctx && typeof ctx.waitUntil === 'function') {
          ctx.waitUntil(trimOldRows(db, userId));
        }

        const newUsed = used + 1;
        return jsonResponse({
          success: true,
          verified: true,
          student: formatStudentSummary(student),
          reply: aiResult.text,
          provider: aiResult.provider,
          model: aiResult.model,
          quota: {
            date: istDate,
            used: newUsed,
            limit: dailyLimit,
            remaining: Math.max(0, dailyLimit - newUsed),
            locked: newUsed >= dailyLimit,
            resetsAt: '12:00 AM IST'
          }
        }, 200, corsHeaders);
      } catch (err) {
        return jsonResponse({ success: false, error: 'Chat error: ' + err.message }, 500, corsHeaders);
      }
    }

    // 6. GET /ai/daily-plan?user_id=...  (Generated ONCE/day per student; does NOT consume chat quota)
    if (method === 'GET' && path === '/ai/daily-plan') {
      try {
        const userId = normalizeUserId(url.searchParams.get('user_id') || url.searchParams.get('userId'));
        if (!userId) {
          return jsonResponse({ success: false, verified: false, error: 'Valid user_id is required.' }, 400, corsHeaders);
        }

        const student = await getStudentProfile(db, userId);
        if (!student) {
          return jsonResponse({
            success: false,
            verified: false,
            error: 'Student identity not verified in AI database.'
          }, 403, corsHeaders);
        }

        const existing = await db
          .prepare('SELECT * FROM ai_daily_plans WHERE user_id = ? AND plan_date = ?')
          .bind(userId, istDate)
          .first();

        if (existing) {
          return jsonResponse({
            success: true,
            verified: true,
            cached: true,
            student: formatStudentSummary(student),
            plan: {
              plan_date: existing.plan_date,
              headline: existing.headline,
              plan_text: existing.plan_text,
              next_action: existing.next_action,
              backlog_count: existing.backlog_count,
              is_seen: existing.is_seen === 1,
              provider: existing.provider
            }
          }, 200, corsHeaders);
        }

        const recentActivity = await getRecentActivity(db, userId, 5);
        const systemPrompt = buildNimcetSystemPrompt(student, recentActivity);
        const summary = formatStudentSummary(student);

        const planPrompt = [
          `Today's date is ${istDate} (IST).`,
          'Generate a crisp DAILY NIMCET TARGET notification for this student.',
          'Respond ONLY with raw valid JSON matching this schema:',
          '{"headline":"short motivating title","next_action":"1 concrete next lecture/topic","plan_text":"3 short bullet lines covering backlog, revision, and practice"}',
          'Keep it short, practical, and in simple Hinglish.'
        ].join('\n');

        let planObj;
        try {
          const aiRes = await generateWithFailover(env, systemPrompt, [], planPrompt, { maxTokens: 260 });
          const jsonMatch = aiRes.text.match(/\{[\s\S]*\}/);
          const parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : null;
          if (!parsed || !parsed.plan_text) throw new Error('Malformed plan JSON');
          planObj = {
            headline: safeStr(parsed.headline || `Aaj ka NIMCET Target, ${summary.name}!`, 120),
            nextAction: safeStr(parsed.next_action || 'Aaj ka next pending lecture complete karein', 160),
            planText: safeStr(parsed.plan_text, 600),
            backlogCount: summary.backlog,
            provider: aiRes.provider
          };
        } catch (err) {
          planObj = buildFallbackDailyPlan(student);
        }

        await db
          .prepare(
            `INSERT OR REPLACE INTO ai_daily_plans
             (user_id, plan_date, headline, plan_text, next_action, backlog_count, provider, is_seen, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, datetime('now'))`
          )
          .bind(userId, istDate, planObj.headline, planObj.planText, planObj.nextAction, planObj.backlogCount, planObj.provider)
          .run();

        return jsonResponse({
          success: true,
          verified: true,
          cached: false,
          student: summary,
          plan: {
            plan_date: istDate,
            headline: planObj.headline,
            plan_text: planObj.planText,
            next_action: planObj.nextAction,
            backlog_count: planObj.backlogCount,
            is_seen: false,
            provider: planObj.provider
          }
        }, 200, corsHeaders);
      } catch (err) {
        return jsonResponse({ success: false, error: 'Daily plan error: ' + err.message }, 500, corsHeaders);
      }
    }

    // 7. POST /ai/daily-plan/seen  (Mark today's notification as seen)
    if (method === 'POST' && path === '/ai/daily-plan/seen') {
      try {
        const body = await request.json();
        const userId = normalizeUserId(body.user_id || body.userId);
        if (!userId) {
          return jsonResponse({ success: false, error: 'Valid user_id is required.' }, 400, corsHeaders);
        }
        await db
          .prepare('UPDATE ai_daily_plans SET is_seen = 1 WHERE user_id = ? AND plan_date = ?')
          .bind(userId, istDate)
          .run();
        return jsonResponse({ success: true }, 200, corsHeaders);
      } catch (err) {
        return jsonResponse({ success: false, error: err.message }, 500, corsHeaders);
      }
    }

    // 8. DELETE /ai/clear  (Clear only THIS student's chat history; does NOT reset daily lock!)
    if (method === 'DELETE' && path === '/ai/clear') {
      try {
        const body = await request.json().catch(() => ({}));
        const userId = normalizeUserId(body.user_id || body.userId || url.searchParams.get('user_id'));
        if (!userId) {
          return jsonResponse({ success: false, error: 'Valid user_id is required.' }, 400, corsHeaders);
        }
        await db.prepare('DELETE FROM ai_chat_history WHERE user_id = ?').bind(userId).run();
        return jsonResponse({ success: true, message: 'Chat history cleared.' }, 200, corsHeaders);
      } catch (err) {
        return jsonResponse({ success: false, error: err.message }, 500, corsHeaders);
      }
    }

    // 9. POST /ai/admin/reset-usage  (Reset a student's daily chat lock for testing/support)
    if (method === 'POST' && path === '/ai/admin/reset-usage') {
      try {
        const isAdminReset = request.headers.get('X-Admin-Reset') === 'true';
        if (!isAdminReset) {
          return jsonResponse({ success: false, error: 'Forbidden: missing X-Admin-Reset header.' }, 403, corsHeaders);
        }
        const body = await request.json();
        const userId = normalizeUserId(body.user_id || body.userId);
        if (!userId) {
          return jsonResponse({ success: false, error: 'Valid user_id is required.' }, 400, corsHeaders);
        }
        await db
          .prepare('DELETE FROM ai_daily_usage WHERE user_id = ? AND usage_date = ?')
          .bind(userId, istDate)
          .run();
        return jsonResponse({ success: true, message: `Daily limit reset for ${userId} (${istDate})` }, 200, corsHeaders);
      } catch (err) {
        return jsonResponse({ success: false, error: err.message }, 500, corsHeaders);
      }
    }

    return jsonResponse({ success: false, error: 'Not found' }, 404, corsHeaders);
  }
};

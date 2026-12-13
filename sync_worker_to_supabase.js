// ==============================================================================
// 🕷️ SPIDER CLASSES - CLOUDFLARE WORKER & BACKUP TO SUPABASE FULL MIGRATION
// Run anytime via:
//   node sync_worker_to_supabase.js
//   node sync_worker_to_supabase.js backup.json
// ==============================================================================

const fs = require('fs');
const path = require('path');
const https = require('https');

const WORKER_URL = process.env.WORKER_URL || 'https://video-play-api.newstreamcp.workers.dev/api';

function loadSupabaseConfig() {
  let url = process.env.SUPABASE_URL || '';
  let key = process.env.SUPABASE_KEY || '';
  if (!url || !key) {
    try {
      const storeCode = fs.readFileSync(path.join(__dirname, 'store.js'), 'utf8');
      const urlMatch = storeCode.match(/const\s+SUPABASE_URL\s*=\s*['"]([^'"]+)['"]/);
      const keyMatch = storeCode.match(/const\s+SUPABASE_ANON_KEY\s*=\s*['"]([^'"]+)['"]/);
      if (!url && urlMatch) url = urlMatch[1];
      if (!key && keyMatch) key = keyMatch[1];
    } catch (e) { }
  }
  return { url: url.replace(/\/+$/, ''), key };
}

const { url: SUPABASE_URL, key: SUPABASE_KEY } = loadSupabaseConfig();

function workerGet(endpoint) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${WORKER_URL}${endpoint}`);
    const req = https.request(url, {
      method: 'GET',
      headers: {
        'Origin': 'http://localhost:8085',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) SpiderSync/2.0'
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { resolve(data); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function sbRequest(table, method, body = null, params = '') {
  return new Promise((resolve, reject) => {
    const url = new URL(`${SUPABASE_URL}/rest/v1/${table}${params}`);
    const headers = {
      'apikey': SUPABASE_KEY,
      'Authorization': `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json'
    };
    if (method === 'POST' || method === 'PATCH') {
      headers['Prefer'] = 'resolution=merge-duplicates,return=representation';
    }
    const req = https.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        let parsed = data;
        try { parsed = JSON.parse(data); } catch (e) { }
        resolve({ status: res.statusCode, data: parsed });
      });
    });
    req.on('error', reject);
    if (body !== null && body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

async function upsertInBatches(table, rows, conflictCol = 'id', batchSize = 100) {
  if (!Array.isArray(rows) || rows.length === 0) return { ok: 0, failed: 0 };
  let ok = 0;
  let failed = 0;
  const query = conflictCol ? `?on_conflict=${encodeURIComponent(conflictCol)}` : '';
  for (let i = 0; i < rows.length; i += batchSize) {
    const chunk = rows.slice(i, i + batchSize);
    const res = await sbRequest(table, 'POST', chunk, query);
    if (res.status >= 200 && res.status < 300) {
      ok += chunk.length;
    } else {
      failed += chunk.length;
      console.warn(`  ⚠️ ${table} batch ${i + 1}-${i + chunk.length} failed (${res.status}):`, res.data);
    }
  }
  return { ok, failed };
}

const SECTION_TO_SUBJ = {
  'recorded': 'subj_math',
  'math': 'subj_math',
  'reasoning': 'subj_reasoning',
  'quant': 'subj_quant',
  'computer': 'subj_computer',
  'english': 'subj_english'
};

const STANDARD_SUBJECTS = [
  { id: 'subj_math', name: 'Math', icon: '📐', color: 'blue' },
  { id: 'subj_reasoning', name: 'Reasoning', icon: '🧠', color: 'purple' },
  { id: 'subj_quant', name: 'Quant', icon: '🔢', color: 'emerald' },
  { id: 'subj_computer', name: 'Computer', icon: '💻', color: 'cyan' },
  { id: 'subj_english', name: 'English', icon: '📖', color: 'amber' }
];

function loadOptionalBackup(filePathArg) {
  if (!filePathArg) return null;
  const resolved = path.resolve(process.cwd(), filePathArg);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Backup file not found: ${resolved}`);
  }
  const raw = fs.readFileSync(resolved, 'utf8');
  let parsed = JSON.parse(raw);
  if (Array.isArray(parsed) && parsed.length === 1 && parsed[0] && parsed[0].backup) {
    parsed = parsed[0].backup;
  }
  return parsed;
}

function loadStudentsMetadata() {
  const metaPath = path.join(__dirname, 'students_metadata.json');
  try {
    if (fs.existsSync(metaPath)) {
      return JSON.parse(fs.readFileSync(metaPath, 'utf8') || '{}');
    }
  } catch (e) { }
  return {};
}

async function runSync() {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    console.error('❌ SUPABASE_URL or SUPABASE_ANON_KEY missing in store.js');
    process.exit(1);
  }
  console.log(`🚀 Sync target Supabase: ${SUPABASE_URL}`);
  if (SUPABASE_URL.includes('wpfiukvawwmevgkfqbdz')) {
    console.warn('⚠️ NOTE: store.js still points to the old restricted project (wpfiukvawwmevgkfqbdz). Update SUPABASE_URL and SUPABASE_ANON_KEY in store.js first for a new project.');
  }

  const backupArg = process.argv.slice(2).find(a => !a.startsWith('--'));
  const backup = loadOptionalBackup(backupArg);
  if (backup) {
    console.log(`📦 Loaded backup JSON from ${backupArg}`);
  }

  const studentsMeta = loadStudentsMetadata();

  // 1. Sync Subjects
  console.log('\n--- 1. Syncing Subjects ---');
  const backupSubjects = Array.isArray(backup?.subjects) ? backup.subjects : [];
  const subjMap = new Map();
  for (const s of [...STANDARD_SUBJECTS, ...backupSubjects]) {
    if (s && s.id) {
      subjMap.set(String(s.id), {
        id: String(s.id),
        name: s.name || 'Subject',
        icon: s.icon || '📚',
        color: s.color || 'blue',
        created_at: s.created_at || new Date().toISOString()
      });
    }
  }
  const subjRes = await upsertInBatches('subjects', Array.from(subjMap.values()), 'id');
  console.log(`  Subjects synced: ${subjRes.ok} ok, ${subjRes.failed} failed`);

  // 2. Sync Playlists/Chapters & Lectures from Cloudflare Worker (+ optional backup)
  console.log('\n--- 2. Syncing Chapters & Lectures ---');
  let playlists = [];
  try {
    const plResp = await workerGet('/playlists');
    playlists = plResp?.playlists || [];
    console.log(`Fetched ${playlists.length} playlists from Cloudflare Worker.`);
  } catch (e) {
    console.warn('⚠️ Worker /playlists fetch failed:', e.message);
  }

  const chaptersMap = new Map();
  const lecturesMap = new Map();

  for (const pl of playlists) {
    const secKey = (pl.section || 'recorded').toLowerCase();
    const subjId = SECTION_TO_SUBJ[secKey] || 'subj_math';
    chaptersMap.set(String(pl.id), {
      id: String(pl.id),
      name: (pl.name || '').trim(),
      subject_id: subjId,
      created_at: pl.created_at || new Date().toISOString()
    });
    if (Array.isArray(pl.chapters)) {
      pl.chapters.forEach((ch, idx) => {
        lecturesMap.set(String(ch.id), {
          id: String(ch.id),
          title: (ch.name || `Lecture ${idx + 1}`).trim(),
          url: ch.link || '',
          chapter_id: String(pl.id),
          sort_order: ch.chapter_number || (idx + 1),
          created_at: ch.created_at || new Date().toISOString()
        });
      });
    }
  }

  if (Array.isArray(backup?.chapters)) {
    for (const c of backup.chapters) {
      if (c && c.id) {
        chaptersMap.set(String(c.id), {
          id: String(c.id),
          name: (c.name || '').trim(),
          subject_id: c.subject_id || 'subj_math',
          created_at: c.created_at || new Date().toISOString()
        });
      }
    }
  }
  if (Array.isArray(backup?.lectures)) {
    for (const l of backup.lectures) {
      if (l && l.id) {
        lecturesMap.set(String(l.id), {
          id: String(l.id),
          title: (l.title || 'Untitled Lecture').trim(),
          url: l.url || '',
          chapter_id: String(l.chapter_id),
          sort_order: parseInt(l.sort_order, 10) || 1,
          created_at: l.created_at || new Date().toISOString()
        });
      }
    }
  }

  const chapRes = await upsertInBatches('chapters', Array.from(chaptersMap.values()), 'id');
  console.log(`  Chapters synced: ${chapRes.ok} ok, ${chapRes.failed} failed`);
  const lecRes = await upsertInBatches('lectures', Array.from(lecturesMap.values()), 'id', 200);
  console.log(`  Lectures synced: ${lecRes.ok} ok, ${lecRes.failed} failed`);

  // 3. Sync Live Classes from Cloudflare Worker (+ optional backup)
  console.log('\n--- 3. Syncing Live Classes ---');
  const liveMap = new Map();
  try {
    const impResp = await workerGet('/important/all');
    const impClasses = (impResp && impResp.success && Array.isArray(impResp.items)) ? impResp.items : [];
    console.log(`Fetched ${impClasses.length} live classes from Cloudflare Worker.`);
    for (const item of impClasses) {
      const isVis = item.is_visible !== undefined ? Number(item.is_visible) : (item.is_active !== undefined ? Number(item.is_active) : 1);
      liveMap.set('imp_' + item.id, {
        id: 'imp_' + item.id,
        title: item.title,
        url: item.link || '',
        status: isVis === 0 ? 'hidden' : 'live',
        subject_id: null,
        scheduled_at: item.created_at || new Date().toISOString(),
        instructor: 'Spider Classes',
        description: '',
        created_at: item.created_at || new Date().toISOString()
      });
    }
  } catch (e) {
    console.warn('⚠️ Worker /important/all fetch failed:', e.message);
  }

  const backupLives = Array.isArray(backup?.live_classes)
    ? backup.live_classes
    : (Array.isArray(backup?.cp_cached_live_classes) ? backup.cp_cached_live_classes : []);
  const isRawSupabaseLiveDump = Array.isArray(backup?.live_classes);
  for (const item of backupLives) {
    if (!item || !item.id) continue;
    const t = String(item.title || '');
    const isConfigRow = t.startsWith('__CONFIG_') || t.includes('CONFIG_CHAPTER_PLAYLISTS') || item.status === 'config' || item.url === 'config';
    if (isConfigRow && !isRawSupabaseLiveDump) continue;
    liveMap.set(String(item.id), {
      id: String(item.id),
      title: t,
      url: item.url || '',
      status: item.status || (item.is_visible === 0 ? 'hidden' : 'live'),
      subject_id: item.subject_id || null,
      scheduled_at: item.scheduled_at || item.created_at || new Date().toISOString(),
      instructor: item.instructor || 'Spider Classes',
      description: item.description || '',
      created_at: item.created_at || new Date().toISOString()
    });
  }
  const liveRes = await upsertInBatches('live_classes', Array.from(liveMap.values()), 'id');
  console.log(`  Live classes synced: ${liveRes.ok} ok, ${liveRes.failed} failed`);

  // 4. Sync Students / Users (from Backup JSON + Cloudflare Worker + students_metadata.json)
  console.log('\n--- 4. Syncing Students & Admins (app_users) ---');
  const usersByEmail = new Map();

  const backupUsers = Array.isArray(backup?.app_users)
    ? backup.app_users
    : (Array.isArray(backup?.cp_cached_users) ? backup.cp_cached_users : []);

  const isUuid = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

  for (const u of backupUsers) {
    const cleanEmail = (u?.email || '').toLowerCase().trim();
    if (!cleanEmail || !cleanEmail.includes('@')) continue;
    const row = {
      name: (u.name || studentsMeta[cleanEmail] || cleanEmail.split('@')[0]).trim(),
      email: cleanEmail,
      role: u.role || 'student',
      status: u.status || 'approved',
      created_at: u.created_at || new Date().toISOString()
    };
    if (isUuid(u.id)) row.id = u.id;
    if (u.password_hash) row.password_hash = u.password_hash;
    if (u.current_session_id) row.current_session_id = u.current_session_id;
    if (u.last_login) row.last_login = u.last_login;
    usersByEmail.set(cleanEmail, row);
  }

  try {
    const uResp = await workerGet('/users');
    const workerUsers = (uResp && uResp.success && Array.isArray(uResp.users)) ? uResp.users : [];
    console.log(`Fetched ${workerUsers.length} users from Cloudflare Worker.`);
    for (const u of workerUsers) {
      const cleanEmail = (u?.email || '').toLowerCase().trim();
      if (!cleanEmail || !cleanEmail.includes('@')) continue;
      if (!usersByEmail.has(cleanEmail)) {
        usersByEmail.set(cleanEmail, {
          name: (u.name || studentsMeta[cleanEmail] || cleanEmail.split('@')[0]).trim(),
          email: cleanEmail,
          role: u.role || 'student',
          status: u.status || 'approved',
          created_at: u.created_at || new Date().toISOString()
        });
      }
    }
  } catch (e) {
    console.warn('⚠️ Worker /users fetch failed:', e.message);
  }

  // Ensure any student in students_metadata.json not yet present is also added as approved
  for (const [em, nm] of Object.entries(studentsMeta)) {
    const cleanEmail = (em || '').toLowerCase().trim();
    if (!cleanEmail || !cleanEmail.includes('@') || usersByEmail.has(cleanEmail)) continue;
    usersByEmail.set(cleanEmail, {
      name: String(nm || cleanEmail.split('@')[0]).trim(),
      email: cleanEmail,
      role: (cleanEmail === 'stackbyujjwal@gmail.com' || cleanEmail === 'mj5000500@gmail.com') ? 'admin' : 'student',
      status: 'approved',
      created_at: new Date().toISOString()
    });
  }

  // Upsert in batches using on_conflict=email with uniform object keys (PostgREST requirement)
  const usersIdPwd = [];
  const usersIdNoPwd = [];
  const usersNoIdPwd = [];
  const usersNoIdNoPwd = [];
  for (const u of usersByEmail.values()) {
    const baseRow = {
      name: u.name,
      email: u.email,
      role: u.role,
      status: u.status,
      current_session_id: u.current_session_id || null,
      last_login: u.last_login || null,
      created_at: u.created_at
    };
    if (u.id && u.password_hash) usersIdPwd.push({ id: u.id, ...baseRow, password_hash: u.password_hash });
    else if (u.id) usersIdNoPwd.push({ id: u.id, ...baseRow });
    else if (u.password_hash) usersNoIdPwd.push({ ...baseRow, password_hash: u.password_hash });
    else usersNoIdNoPwd.push(baseRow);
  }
  const uRes1 = await upsertInBatches('app_users', usersIdPwd, 'email', 50);
  const uRes2 = await upsertInBatches('app_users', usersIdNoPwd, 'email', 50);
  const uRes3 = await upsertInBatches('app_users', usersNoIdPwd, 'email', 50);
  const uRes4 = await upsertInBatches('app_users', usersNoIdNoPwd, 'email', 50);
  const uOk = uRes1.ok + uRes2.ok + uRes3.ok + uRes4.ok;
  const uFail = uRes1.failed + uRes2.failed + uRes3.failed + uRes4.failed;
  console.log(`  Users synced: ${uOk} ok (${usersIdPwd.length + usersNoIdPwd.length} with password_hash), ${uFail} failed`);

  // 5. Optional Watched, Starred & Chat Messages from Backup JSON
  if (Array.isArray(backup?.watched) && backup.watched.length > 0) {
    console.log('\n--- 5a. Syncing Watched Progress ---');
    const wRows = backup.watched.filter(w => w && w.lecture_id).map(w => ({
      lecture_id: w.lecture_id,
      created_at: w.created_at || new Date().toISOString()
    }));
    const wRes = await upsertInBatches('watched', wRows, 'lecture_id');
    console.log(`  Watched synced: ${wRes.ok} ok, ${wRes.failed} failed`);
  }

  if (Array.isArray(backup?.starred) && backup.starred.length > 0) {
    console.log('\n--- 5b. Syncing Starred Lectures ---');
    const sRows = backup.starred.filter(s => s && s.lecture_id).map(s => ({
      lecture_id: s.lecture_id,
      created_at: s.created_at || new Date().toISOString()
    }));
    const sRes = await upsertInBatches('starred', sRows, 'lecture_id');
    console.log(`  Starred synced: ${sRes.ok} ok, ${sRes.failed} failed`);
  }

  const chatRows = Array.isArray(backup?.chat_messages)
    ? backup.chat_messages
    : (Array.isArray(backup?.sp_chat_messages) ? backup.sp_chat_messages : []);
  if (chatRows.length > 0) {
    console.log('\n--- 5c. Syncing Chat Messages ---');
    const cleanChats = chatRows.filter(m => m && m.id && m.message).map(m => ({
      id: String(m.id),
      sender_name: m.sender_name || 'Student',
      role: m.role || 'student',
      email: m.email || null,
      message: m.message,
      chat_type: m.chat_type || 'doubt',
      receiver_email: m.receiver_email || null,
      receiver_name: m.receiver_name || null,
      created_at: m.created_at || new Date().toISOString()
    }));
    const cRes = await upsertInBatches('chat_messages', cleanChats, 'id');
    console.log(`  Chat messages synced: ${cRes.ok} ok, ${cRes.failed} failed`);
  }

  console.log('\n🎉 MIGRATION SYNC COMPLETE!');
}

runSync().catch((err) => {
  console.error('❌ Migration failed:', err);
  process.exit(1);
});

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const QUIZZES_PATH = path.join(DATA_DIR, 'quizzes.json');
const DB_PATH = path.join(DATA_DIR, 'quiz.db');

// Ensure SQLite database & table exist
const db = new DatabaseSync(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_name TEXT NOT NULL,
    student_class TEXT NOT NULL,
    chapter_scope TEXT NOT NULL,
    score INTEGER NOT NULL,
    max_score INTEGER NOT NULL,
    percentage REAL NOT NULL,
    duration_seconds INTEGER DEFAULT 0,
    answers_json TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
  );
`);

function readQuizzes() {
  return JSON.parse(fs.readFileSync(QUIZZES_PATH, 'utf8'));
}

function writeQuizzes(data) {
  fs.writeFileSync(QUIZZES_PATH, JSON.stringify(data, null, 2), 'utf8');
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 15 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

// Minimal pure-JS ZIP builder (STORE method, no external deps)
function crc32(buf) {
  let crc = 0 ^ -1;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ -1) >>> 0;
}

function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const crc = crc32(dataBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(0, 8); // STORE
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function buildOfflineHtml() {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(PUBLIC_DIR, 'styles.css'), 'utf8');
  const romaji = fs.readFileSync(path.join(PUBLIC_DIR, 'romaji.js'), 'utf8');
  const app = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
  const quizzes = fs.readFileSync(QUIZZES_PATH, 'utf8');

  let bundled = html
    .replace('<link rel="stylesheet" href="/styles.css" />', `<style>\n${css}\n</style>`)
    .replace(
      '<script src="/romaji.js"></script>',
      `<script>\nwindow.__OFFLINE_MODE__ = true;\nwindow.__EMBEDDED_QUIZZES__ = ${quizzes};\n</script>\n<script>\n${romaji}\n</script>`
    )
    .replace('<script src="/app.js"></script>', `<script>\n${app}\n</script>`);

  return bundled;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = reqUrl.pathname;

  try {
    // API: Get quizzes
    if (req.method === 'GET' && pathname === '/api/quizzes') {
      return sendJson(res, 200, readQuizzes());
    }

    // API: Update question (admin edit)
    if (req.method === 'PUT' && pathname.startsWith('/api/questions/')) {
      const qId = decodeURIComponent(pathname.slice('/api/questions/'.length));
      const body = await readBody(req);
      const data = readQuizzes();
      let updated = null;
      for (const ch of data.chapters) {
        const q = ch.questions.find((item) => item.id === qId);
        if (q) {
          if (typeof body.answer === 'string') q.answer = body.answer.trim();
          if (Array.isArray(body.acceptAnswers)) {
            q.acceptAnswers = body.acceptAnswers.map((s) => String(s).trim()).filter(Boolean);
          }
          if (typeof body.meaning === 'string') q.meaning = body.meaning.trim();
          updated = q;
          break;
        }
      }
      if (!updated) return sendJson(res, 404, { error: 'Soal tidak ditemukan' });
      writeQuizzes(data);
      return sendJson(res, 200, { ok: true, question: updated });
    }

    // API: Submit exam result
    if (req.method === 'POST' && pathname === '/api/submissions') {
      const body = await readBody(req);
      const studentName = String(body.studentName || '').trim();
      const studentClass = String(body.studentClass || '').trim();
      const chapterScope = String(body.chapterScope || 'all').trim();
      const score = Number(body.score || 0);
      const maxScore = Number(body.maxScore || 0);
      const durationSeconds = Number(body.durationSeconds || 0);
      const answers = Array.isArray(body.answers) ? body.answers : [];

      if (!studentName || !studentClass) {
        return sendJson(res, 400, { error: 'Nama dan kelas wajib diisi' });
      }
      const percentage = maxScore > 0 ? Math.round((score / maxScore) * 1000) / 10 : 0;

      const stmt = db.prepare(`
        INSERT INTO submissions (student_name, student_class, chapter_scope, score, max_score, percentage, duration_seconds, answers_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const result = stmt.run(
        studentName,
        studentClass,
        chapterScope,
        score,
        maxScore,
        percentage,
        durationSeconds,
        JSON.stringify(answers)
      );
      return sendJson(res, 201, { id: Number(result.lastInsertRowid), percentage });
    }

    // API: Export CSV
    if (req.method === 'GET' && pathname === '/api/submissions/export.csv') {
      const rows = db.prepare(`
        SELECT id, student_name, student_class, chapter_scope, score, max_score, percentage, duration_seconds, created_at
        FROM submissions ORDER BY id DESC
      `).all();

      const header = 'ID,Nama,Kelas,Bab,Skor,Skor Maks,Persentase (%),Durasi (detik),Waktu';
      const csvRows = rows.map((r) => [
        r.id,
        `"${String(r.student_name).replace(/"/g, '""')}"`,
        `"${String(r.student_class).replace(/"/g, '""')}"`,
        `"${String(r.chapter_scope).replace(/"/g, '""')}"`,
        r.score,
        r.max_score,
        r.percentage,
        r.duration_seconds,
        `"${r.created_at}"`
      ].join(','));

      const csvContent = '\uFEFF' + [header, ...csvRows].join('\r\n');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="rekap-nilai-quiz-hyoki.csv"'
      });
      return res.end(csvContent);
    }

    // API: List submissions
    if (req.method === 'GET' && pathname === '/api/submissions') {
      const chapter = reqUrl.searchParams.get('chapter') || '';
      const search = (reqUrl.searchParams.get('search') || '').trim().toLowerCase();

      let sql = `
        SELECT id, student_name, student_class, chapter_scope, score, max_score, percentage, duration_seconds, created_at
        FROM submissions
      `;
      const conditions = [];
      const params = [];
      if (chapter && chapter !== 'all_filter') {
        conditions.push('chapter_scope = ?');
        params.push(chapter);
      }
      if (search) {
        conditions.push('(LOWER(student_name) LIKE ? OR LOWER(student_class) LIKE ?)');
        params.push(`%${search}%`, `%${search}%`);
      }
      if (conditions.length > 0) {
        sql += ' WHERE ' + conditions.join(' AND ');
      }
      sql += ' ORDER BY id DESC LIMIT 200';

      const rows = db.prepare(sql).all(...params);
      return sendJson(res, 200, { submissions: rows });
    }

    // API: Submission detail
    if (req.method === 'GET' && pathname.startsWith('/api/submissions/')) {
      const id = Number(pathname.slice('/api/submissions/'.length));
      const row = db.prepare('SELECT * FROM submissions WHERE id = ?').get(id);
      if (!row) return sendJson(res, 404, { error: 'Data tidak ditemukan' });
      return sendJson(res, 200, {
        ...row,
        answers: JSON.parse(row.answers_json || '[]')
      });
    }

    // API: Delete submission
    if (req.method === 'DELETE' && pathname.startsWith('/api/submissions/')) {
      const id = Number(pathname.slice('/api/submissions/'.length));
      db.prepare('DELETE FROM submissions WHERE id = ?').run(id);
      return sendJson(res, 200, { ok: true });
    }

    // API: Download standalone offline HTML
    if (req.method === 'GET' && pathname === '/api/download/offline') {
      const offlineHtml = buildOfflineHtml();
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': 'attachment; filename="quiz-hyoki-offline.html"',
        'Content-Length': Buffer.byteLength(offlineHtml)
      });
      return res.end(offlineHtml);
    }

    // API: Download full web package as ZIP
    if (req.method === 'GET' && pathname === '/api/download/zip') {
      const entries = [
        { name: 'quiz-hyoki/package.json', data: fs.readFileSync(path.join(ROOT_DIR, 'package.json')) },
        { name: 'quiz-hyoki/server.js', data: fs.readFileSync(path.join(ROOT_DIR, 'server.js')) },
        { name: 'quiz-hyoki/data/quizzes.json', data: fs.readFileSync(QUIZZES_PATH) },
        { name: 'quiz-hyoki/public/index.html', data: fs.readFileSync(path.join(PUBLIC_DIR, 'index.html')) },
        { name: 'quiz-hyoki/public/styles.css', data: fs.readFileSync(path.join(PUBLIC_DIR, 'styles.css')) },
        { name: 'quiz-hyoki/public/romaji.js', data: fs.readFileSync(path.join(PUBLIC_DIR, 'romaji.js')) },
        { name: 'quiz-hyoki/public/app.js', data: fs.readFileSync(path.join(PUBLIC_DIR, 'app.js')) },
        { name: 'quiz-hyoki/quiz-hyoki-offline.html', data: Buffer.from(buildOfflineHtml(), 'utf8') }
      ];
      const zipBuf = createZipBuffer(entries);
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="quiz-hyoki-web.zip"',
        'Content-Length': zipBuf.length
      });
      return res.end(zipBuf);
    }

    // Static files
    let filePath = pathname === '/' ? '/index.html' : pathname;
    const safePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(PUBLIC_DIR, safePath);
    if (fullPath.startsWith(PUBLIC_DIR) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      const ext = path.extname(fullPath);
      const mime = MIME_TYPES[ext] || 'application/octet-stream';
      const content = fs.readFileSync(fullPath);
      res.writeHead(200, { 'Content-Type': mime });
      return res.end(content);
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
  } catch (err) {
    console.error(err);
    sendJson(res, 500, { error: err.message || 'Internal Server Error' });
  }
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`QUIZ HYOKI server berjalan di http://localhost:${PORT}`);
  });
}

module.exports = { server, buildOfflineHtml, createZipBuffer };

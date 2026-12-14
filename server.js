require('dns').setServers(['8.8.8.8', '8.8.4.4']); // DNS fix from earlier
require('dotenv').config();

const express = require('express');
const cors = require('cors');
const path = require('path');
const { createClient } = require('@libsql/client');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const sharp = require('sharp');
const http = require('http');
const WebSocket = require('ws');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const { z } = require('zod');
const fs = require('fs');

const app = express();

// --- SECURITY & MIDDLEWARE ---
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            imgSrc: ["'self'", "https://via.placeholder.com", "data:"],
            scriptSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'"],
            connectSrc: ["'self'", "wss:"],
        },
    },
    crossOriginResourcePolicy: { policy: "cross-origin" },
}));

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// --- RATE LIMITERS ---
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, message: { error: 'Too many attempts' } });
const globalLimiter = rateLimit({ windowMs: 60 * 1000, max: 120 });
const uploadLimiter = rateLimit({ windowMs: 60 * 1000, max: 10 });

app.use('/api', globalLimiter);
app.use('/api/upload', uploadLimiter);

// --- STATIC & SERVER SETUP ---
app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// --- DATABASE ---
const db = createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
});

// --- FILE UPLOADS (Local Disk) ---
const storage = multer.memoryStorage();
const upload = multer({ storage: storage });

const processImage = (folder) => async (req, res, next) => {
    if (!req.file) return next();
    try {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const filename = `img-${uniqueSuffix}.webp`;
        const outputPath = path.join(__dirname, 'public', folder, filename);

        if (!fs.existsSync(path.join(__dirname, 'public', folder))) {
            fs.mkdirSync(path.join(__dirname, 'public', folder), { recursive: true });
        }

        await sharp(req.file.buffer)
            .resize({ width: 1080, withoutEnlargement: true })
            .webp({ quality: 80 })
            .toFile(outputPath);

        req.processedFilename = filename;
        next();
    } catch (error) {
        console.error('Image processing error:', error);
        res.status(500).json({ error: 'Failed to process image' });
    }
};

// --- DATABASE INIT & MIGRATIONS ---
async function initDB() {
    try {
        await db.execute(`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password TEXT NOT NULL, profile_pic TEXT DEFAULT 'default.png', bio TEXT DEFAULT 'New user!', created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
        await db.execute(`CREATE TABLE IF NOT EXISTS posts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, image_url TEXT NOT NULL, caption TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(user_id) REFERENCES users(id))`);
        await db.execute(`CREATE TABLE IF NOT EXISTS likes (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, post_id INTEGER NOT NULL, UNIQUE(user_id, post_id), FOREIGN KEY(user_id) REFERENCES users(id), FOREIGN KEY(post_id) REFERENCES posts(id) ON DELETE CASCADE)`);
        await db.execute(`CREATE TABLE IF NOT EXISTS comments (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, post_id INTEGER NOT NULL, text TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(user_id) REFERENCES users(id), FOREIGN KEY(post_id) REFERENCES posts(id) ON DELETE CASCADE)`);

        await db.execute(`CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT, 
            sender_id INTEGER NOT NULL, 
            receiver_id INTEGER NOT NULL, 
            text TEXT NOT NULL, 
            reply_to_id INTEGER,
            reply_to_text TEXT,
            is_deleted INTEGER DEFAULT 0,
            reaction TEXT,
            delivered INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
            FOREIGN KEY(sender_id) REFERENCES users(id), 
            FOREIGN KEY(receiver_id) REFERENCES users(id)
        )`);

        const columnMigrations = [
            ['messages', 'reply_to_id', 'INTEGER'],
            ['messages', 'reply_to_text', 'TEXT'],
            ['messages', 'is_deleted', 'INTEGER DEFAULT 0'],
            ['messages', 'reaction', 'TEXT'],
            ['messages', 'delivered', 'INTEGER DEFAULT 0'],
        ];
        for (const [table, column, type] of columnMigrations) {
            try { await db.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`); } catch (e) {}
        }

        console.log('✅ Database connected and tables ready.');
    } catch (error) { console.error('❌ Database error:', error); }
}
initDB();

// --- AUTH MIDDLEWARE ---
const verifyToken = (req, res, next) => {
    let token = req.cookies.token;
    if (!token && req.headers.authorization) token = req.headers.authorization.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    jwt.verify(token, process.env.JWT_SECRET, (err, decoded) => {
        if (err) return res.status(401).json({ error: 'Invalid token' });
        req.user = decoded;
        next();
    });
};

// --- API ROUTES ---
const authRoutes = require('./routes/auth')(db, authLimiter);
app.use('/api/auth', authRoutes);

app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', uptime: process.uptime(), timestamp: new Date().toISOString() });
});

// Profile
app.get('/api/profile', verifyToken, async (req, res) => {
    try {
        const rs = await db.execute({ sql: `SELECT id, username, bio, profile_pic FROM users WHERE id = ?`, args: [req.user.id] });
        if (rs.rows.length === 0) return res.status(404).json({ error: 'User not found' });
        res.json(rs.rows[0]);
    } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

app.put('/api/profile', verifyToken, upload.single('profile_pic'), processImage('uploads'), async (req, res) => {
    try {
        const { bio } = req.body;
        let profile_pic = req.processedFilename || null;
        let sql = `UPDATE users SET bio = ?`;
        let args = [bio];
        if (profile_pic) { sql += `, profile_pic = ?`; args.push(profile_pic); }
        sql += ` WHERE id = ?`; args.push(req.user.id);
        await db.execute({ sql, args });
        res.json({ message: 'Profile updated', profile_pic });
    } catch (err) { res.status(500).json({ error: 'Failed to update profile' }); }
});

// Posts
app.post('/api/posts', verifyToken, upload.single('post_image'), processImage('posts'), async (req, res) => {
    try {
        if (!req.processedFilename) return res.status(400).json({ error: 'Image is required' });
        const parsed = z.object({ caption: z.string().max(2200).optional().default('') }).safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ error: 'Invalid caption' });

        await db.execute({ sql: `INSERT INTO posts (user_id, image_url, caption) VALUES (?, ?, ?)`, args: [req.user.id, req.processedFilename, parsed.data.caption] });
        res.status(201).json({ message: 'Post created' });
    } catch (err) { res.status(500).json({ error: 'Failed to create post' }); }
});

app.get('/api/posts', verifyToken, async (req, res) => {
    try {
        const rs = await db.execute({
            sql: `SELECT posts.*, users.username, users.profile_pic, 
                  (SELECT COUNT(*) FROM likes WHERE post_id = posts.id) as like_count,
                  (SELECT COUNT(*) FROM comments WHERE post_id = posts.id) as comment_count,
                  (SELECT COUNT(*) FROM likes WHERE post_id = posts.id AND user_id = ?) as user_liked
                  FROM posts JOIN users ON posts.user_id = users.id ORDER BY posts.created_at DESC`, args: [req.user.id]
        });
        res.json(rs.rows);
    } catch (err) { res.status(500).json({ error: 'Failed to load feed' }); }
});

app.post('/api/posts/:id/like', verifyToken, async (req, res) => {
    try {
        const check = await db.execute({ sql: `SELECT id FROM likes WHERE user_id = ? AND post_id = ?`, args: [req.user.id, req.params.id] });
        if (check.rows.length > 0) await db.execute({ sql: `DELETE FROM likes WHERE user_id = ? AND post_id = ?`, args: [req.user.id, req.params.id] });
        else await db.execute({ sql: `INSERT INTO likes (user_id, post_id) VALUES (?, ?)`, args: [req.user.id, req.params.id] });
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Failed' }); }
});

app.get('/api/posts/:id/comments', async (req, res) => {
    try {
        const rs = await db.execute({ sql: `SELECT comments.text, users.username FROM comments JOIN users ON comments.user_id = users.id WHERE post_id = ? ORDER BY comments.created_at ASC`, args: [req.params.id] });
        res.json(rs.rows);
    } catch (err) { res.status(500).json({ error: 'Failed' }); }
});

app.post('/api/posts/:id/comment', verifyToken, async (req, res) => {
    try {
        const parsed = z.object({ text: z.string().min(1).max(500) }).safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ error: 'Invalid comment' });
        await db.execute({ sql: `INSERT INTO comments (user_id, post_id, text) VALUES (?, ?, ?)`, args: [req.user.id, req.params.id, parsed.data.text] });
        res.status(201).json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Failed' }); }
});

// Chat
app.get('/api/users', verifyToken, async (req, res) => {
    try {
        const rs = await db.execute({ sql: `SELECT id, username, profile_pic FROM users WHERE id != ?`, args: [req.user.id] });
        res.json(rs.rows);
    } catch (err) { res.status(500).json({ error: 'Failed to load users' }); }
});

app.get('/api/messages/:userId', verifyToken, async (req, res) => {
    try {
        const otherId = req.params.userId;
        const rs = await db.execute({
            sql: `SELECT * FROM messages WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?) ORDER BY created_at ASC`,
            args: [req.user.id, otherId, otherId, req.user.id]
        });
        res.json(rs.rows);
    } catch (err) { res.status(500).json({ error: 'Failed to load messages' }); }
});

// --- WEBSOCKET CHAT ---
const connectedUsers = new Map();

wss.on('connection', async (ws, req) => {
    const cookieHeader = req.headers.cookie;
    if (!cookieHeader) return ws.close();
    const tokenCookie = cookieHeader.split(';').find(c => c.trim().startsWith('token='));
    if (!tokenCookie) return ws.close();
    const token = tokenCookie.split('=')[1];
    let userId;
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        userId = decoded.id;
        connectedUsers.set(userId, ws);
    } catch (err) { return ws.close(); }

    // Flush offline messages
    try {
        const pending = await db.execute({
            sql: `SELECT * FROM messages WHERE receiver_id = ? AND delivered = 0 AND is_deleted = 0 ORDER BY created_at ASC`,
            args: [userId]
        });
        for (const m of pending.rows) {
            if (ws.readyState !== WebSocket.OPEN) break;
            ws.send(JSON.stringify({ type: 'new_message', id: m.id, sender_id: m.sender_id, text: m.text, reply_to_id: m.reply_to_id, reply_to_text: m.reply_to_text, is_deleted: m.is_deleted, reaction: m.reaction }));
            await db.execute({ sql: `UPDATE messages SET delivered = 1 WHERE id = ?`, args: [m.id] });
        }
    } catch (e) { console.error('Pending flush error:', e); }

    ws.on('message', async (message) => {
        try {
            const data = JSON.parse(message);

            if (data.type === 'chat') {
                const parsed = z.object({ receiver_id: z.number().int().positive(), text: z.string().min(1).max(5000), reply_to_id: z.number().int().positive().nullable().optional(), reply_to_text: z.string().max(5000).nullable().optional() }).safeParse(data);
                if (!parsed.success) return;
                
                const { receiver_id, text, reply_to_id, reply_to_text } = parsed.data;
                const result = await db.execute({
                    sql: `INSERT INTO messages (sender_id, receiver_id, text, reply_to_id, reply_to_text, delivered) VALUES (?, ?, ?, ?, ?, 0)`,
                    args: [userId, receiver_id, text, reply_to_id || null, reply_to_text || null]
                });
                const newId = Number(result.lastInsertRowid);
                const msgPayload = { type: 'new_message', id: newId, sender_id: userId, text, reply_to_id: reply_to_id || null, reply_to_text: reply_to_text || null, is_deleted: 0, reaction: null };

                const receiverWs = connectedUsers.get(parseInt(receiver_id));
                let delivered = false;
                if (receiverWs && receiverWs.readyState === WebSocket.OPEN) {
                    receiverWs.send(JSON.stringify(msgPayload));
                    delivered = true;
                    await db.execute({ sql: `UPDATE messages SET delivered = 1 WHERE id = ?`, args: [newId] });
                }

                ws.send(JSON.stringify({ type: 'message_sent', ...msgPayload, receiver_id, delivered }));

            } else if (data.type === 'edit') {
                const parsed = z.object({ message_id: z.number().int(), new_text: z.string().min(1).max(5000) }).safeParse(data);
                if (!parsed.success) return;
                await db.execute({ sql: `UPDATE messages SET text = ? WHERE id = ? AND sender_id = ?`, args: [parsed.data.new_text, parsed.data.message_id, userId] });
                const msgRs = await db.execute({ sql: `SELECT receiver_id FROM messages WHERE id = ?`, args: [parsed.data.message_id] });
                if (msgRs.rows.length > 0) {
                    const receiverWs = connectedUsers.get(Number(msgRs.rows[0].receiver_id));
                    if (receiverWs) receiverWs.send(JSON.stringify({ type: 'message_edited', message_id: parsed.data.message_id, new_text: parsed.data.new_text }));
                }
                ws.send(JSON.stringify({ type: 'message_edited', message_id: parsed.data.message_id, new_text: parsed.data.new_text }));

            } else if (data.type === 'delete') {
                const { message_id } = data;
                await db.execute({ sql: `UPDATE messages SET is_deleted = 1, text = 'This message was deleted' WHERE id = ? AND sender_id = ?`, args: [message_id, userId] });
                const msgRs = await db.execute({ sql: `SELECT receiver_id FROM messages WHERE id = ?`, args: [message_id] });
                if (msgRs.rows.length > 0) {
                    const receiverWs = connectedUsers.get(Number(msgRs.rows[0].receiver_id));
                    if (receiverWs) receiverWs.send(JSON.stringify({ type: 'message_deleted', message_id }));
                }
                ws.send(JSON.stringify({ type: 'message_deleted', message_id }));

            } else if (data.type === 'react') {
                const { message_id, reaction } = data;
                await db.execute({ sql: `UPDATE messages SET reaction = ? WHERE id = ?`, args: [reaction, message_id] });
                const msgRs = await db.execute({ sql: `SELECT sender_id, receiver_id FROM messages WHERE id = ?`, args: [message_id] });
                if (msgRs.rows.length > 0) {
                    const row = msgRs.rows[0];
                    const payload = { type: 'message_reacted', message_id, reaction };
                    const senderWs = connectedUsers.get(Number(row.sender_id));
                    if (senderWs && senderWs.readyState === WebSocket.OPEN) senderWs.send(JSON.stringify(payload));
                    const receiverWs = connectedUsers.get(Number(row.receiver_id));
                    if (receiverWs && receiverWs.readyState === WebSocket.OPEN) receiverWs.send(JSON.stringify(payload));
                }
            } else if (data.type === 'forward') {
                const { message_id, target_user_id } = data;
                const msgRs = await db.execute({ sql: `SELECT text FROM messages WHERE id = ?`, args: [message_id] });
                if (msgRs.rows.length > 0) {
                    const text = msgRs.rows[0].text;
                    const result = await db.execute({ sql: `INSERT INTO messages (sender_id, receiver_id, text, delivered) VALUES (?, ?, ?, 0)`, args: [userId, target_user_id, text] });
                    const newId = Number(result.lastInsertRowid);
                    const targetWs = connectedUsers.get(Number(target_user_id));
                    let delivered = false;
                    if (targetWs && targetWs.readyState === WebSocket.OPEN) {
                        targetWs.send(JSON.stringify({ type: 'new_message', id: newId, sender_id: userId, text, reply_to_id: null, reply_to_text: null, is_deleted: 0, reaction: null }));
                        delivered = true;
                        await db.execute({ sql: `UPDATE messages SET delivered = 1 WHERE id = ?`, args: [newId] });
                    }
                    ws.send(JSON.stringify({ type: 'message_sent', id: newId, sender_id: userId, text, reply_to_id: null, reply_to_text: null, is_deleted: 0, reaction: null, receiver_id: target_user_id, delivered }));
                }
            }
        } catch (err) { console.error(err); }
    });
    ws.on('close', () => { connectedUsers.delete(userId); });
});

// --- ERROR HANDLING & FALLBACKS ---
// FIXED: Express 5 wildcard syntax (named splat)
app.use('/api/*splat', (req, res) => res.status(404).json({ error: 'API route not found' }));

app.use((err, req, res, next) => {
    console.error(err);
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Payload too large' });
    res.status(500).json({ error: 'Internal server error' });
});

app.use((req, res) => { res.sendFile(path.join(__dirname, 'public', 'index.html')); });

// --- GRACEFUL SHUTDOWN ---
function shutdown(signal) {
    console.log(`${signal} received, shutting down...`);
    wss.clients.forEach(ws => ws.close(1001, 'Server restarting'));
    server.close(() => {
        console.log('HTTP server closed');
        process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// --- START SERVER ---
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => { console.log(`🚀 Server running on http://localhost:${PORT}`); });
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
const fs = require('fs');

const app = express();
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(cookieParser());

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: { error: 'Too many login attempts, please try again after 15 minutes.' }
});

app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const db = createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
});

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

async function initDB() {
    try {
        await db.execute(`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password TEXT NOT NULL, profile_pic TEXT DEFAULT 'default.png', bio TEXT DEFAULT 'New user on the platform!', created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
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
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
            FOREIGN KEY(sender_id) REFERENCES users(id), 
            FOREIGN KEY(receiver_id) REFERENCES users(id)
        )`);

        // NEW: Friends Table (tracks pending and accepted requests)
        await db.execute(`CREATE TABLE IF NOT EXISTS friends (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sender_id INTEGER NOT NULL,
            receiver_id INTEGER NOT NULL,
            status TEXT DEFAULT 'pending', 
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(sender_id, receiver_id),
            FOREIGN KEY(sender_id) REFERENCES users(id),
            FOREIGN KEY(receiver_id) REFERENCES users(id)
        )`);
        
        console.log('✅ Database connected and tables ready.');
    } catch (error) { console.error('❌ Database error:', error); }
}
initDB();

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

const authRoutes = require('./routes/auth')(db, authLimiter);
app.use('/api/auth', authRoutes);

// --- PROFILE ROUTES ---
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

// --- POST ROUTES ---
app.post('/api/posts', verifyToken, upload.single('post_image'), processImage('posts'), async (req, res) => {
    try {
        if (!req.processedFilename) return res.status(400).json({ error: 'Image is required' });
        await db.execute({ sql: `INSERT INTO posts (user_id, image_url, caption) VALUES (?, ?, ?)`, args: [req.user.id, req.processedFilename, req.body.caption || ''] });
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
        await db.execute({ sql: `INSERT INTO comments (user_id, post_id, text) VALUES (?, ?, ?)`, args: [req.user.id, req.params.id, req.body.text] });
        res.status(201).json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Failed' }); }
});

// --- FRIEND & USER DISCOVERY ROUTES ---

// Search users by username (or get friends if query is empty)
app.get('/api/users', verifyToken, async (req, res) => {
    const search = req.query.search || '';
    try {
        let rs;
        if (search.trim() === '') {
            // Return only accepted friends
            rs = await db.execute({
                sql: `SELECT u.id, u.username, u.profile_pic 
                      FROM users u
                      JOIN friends f ON (u.id = f.sender_id OR u.id = f.receiver_id)
                      WHERE f.status = 'accepted' AND (f.sender_id = ? OR f.receiver_id = ?) AND u.id != ?`,
                args: [req.user.id, req.user.id, req.user.id]
            });
        } else {
            // Search for users by username
            rs = await db.execute({
                sql: `SELECT id, username, profile_pic FROM users WHERE username LIKE ? AND id != ?`,
                args: [`%${search}%`, req.user.id]
            });
        }
        res.json(rs.rows);
    } catch (err) { res.status(500).json({ error: 'Failed to load users' }); }
});

// Send Friend Request
app.post('/api/friends/request', verifyToken, async (req, res) => {
    const { receiver_id } = req.body;
    try {
        // Check if already friends or request exists
        const existing = await db.execute({
            sql: `SELECT * FROM friends WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)`,
            args: [req.user.id, receiver_id, receiver_id, req.user.id]
        });
        if (existing.rows.length > 0) return res.status(400).json({ error: 'Request already exists or you are already friends' });

        await db.execute({
            sql: `INSERT INTO friends (sender_id, receiver_id, status) VALUES (?, ?, 'pending')`,
            args: [req.user.id, receiver_id]
        });
        res.json({ message: 'Friend request sent!' });
    } catch (err) { res.status(500).json({ error: 'Failed to send request' }); }
});

// Get pending friend requests (incoming)
app.get('/api/friends/requests', verifyToken, async (req, res) => {
    try {
        const rs = await db.execute({
            sql: `SELECT f.id, u.username, u.profile_pic 
                  FROM friends f
                  JOIN users u ON f.sender_id = u.id
                  WHERE f.receiver_id = ? AND f.status = 'pending'`,
            args: [req.user.id]
        });
        res.json(rs.rows);
    } catch (err) { res.status(500).json({ error: 'Failed to load requests' }); }
});

// Accept/Decline Friend Request
app.post('/api/friends/respond', verifyToken, async (req, res) => {
    const { request_id, action } = req.body; // action = 'accept' or 'decline'
    try {
        if (action === 'accept') {
            await db.execute({ sql: `UPDATE friends SET status = 'accepted' WHERE id = ? AND receiver_id = ?`, args: [request_id, req.user.id] });
        } else {
            await db.execute({ sql: `DELETE FROM friends WHERE id = ? AND receiver_id = ?`, args: [request_id, req.user.id] });
        }
        res.json({ message: `Request ${action}ed` });
    } catch (err) { res.status(500).json({ error: 'Failed to respond' }); }
});

// --- CHAT ROUTES ---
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

// --- WEBSOCKET ---
const connectedUsers = new Map();

wss.on('connection', (ws, req) => {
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

    ws.on('message', async (message) => {
        try {
            const data = JSON.parse(message);
            
            if (data.type === 'chat') {
                const { receiver_id, text, reply_to_id, reply_to_text } = data;
                const result = await db.execute({ 
                    sql: `INSERT INTO messages (sender_id, receiver_id, text, reply_to_id, reply_to_text) VALUES (?, ?, ?, ?, ?)`, 
                    args: [userId, receiver_id, text, reply_to_id || null, reply_to_text || null] 
                });
                const newId = Number(result.lastInsertRowid);
                
                const messagePayload = { 
                    type: 'new_message', 
                    id: newId,
                    sender_id: userId, 
                    text, 
                    reply_to_id, 
                    reply_to_text,
                    is_deleted: 0,
                    reaction: null
                };

                const receiverWs = connectedUsers.get(parseInt(receiver_id));
                if (receiverWs && receiverWs.readyState === WebSocket.OPEN) {
                    receiverWs.send(JSON.stringify(messagePayload));
                }
                ws.send(JSON.stringify({ type: 'message_sent', ...messagePayload, receiver_id }));

            } else if (data.type === 'edit') {
                const { message_id, new_text } = data;
                await db.execute({ sql: `UPDATE messages SET text = ? WHERE id = ? AND sender_id = ?`, args: [new_text, message_id, userId] });
                
                const msgRs = await db.execute({ sql: `SELECT receiver_id FROM messages WHERE id = ?`, args: [message_id] });
                if (msgRs.rows.length > 0) {
                    const receiverWs = connectedUsers.get(Number(msgRs.rows[0].receiver_id));
                    if (receiverWs) receiverWs.send(JSON.stringify({ type: 'message_edited', message_id, new_text }));
                }
                ws.send(JSON.stringify({ type: 'message_edited', message_id, new_text }));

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
                    const result = await db.execute({ 
                        sql: `INSERT INTO messages (sender_id, receiver_id, text) VALUES (?, ?, ?)`, 
                        args: [userId, target_user_id, text] 
                    });
                    const newId = Number(result.lastInsertRowid);
                    const targetWs = connectedUsers.get(Number(target_user_id));
                    if (targetWs) {
                        targetWs.send(JSON.stringify({ type: 'new_message', id: newId, sender_id: userId, text, is_deleted: 0, reaction: null }));
                    }
                    ws.send(JSON.stringify({ type: 'message_sent', ...{ id: newId, sender_id: userId, text, is_deleted: 0, reaction: null }, receiver_id: target_user_id }));
                }
            }
        } catch (err) { console.error(err); }
    });
    ws.on('close', () => { connectedUsers.delete(userId); });
});

app.use((req, res) => { res.sendFile(path.join(__dirname, 'public', 'index.html')); });

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => { console.log(`🚀 Server running on http://localhost:${PORT}`); });
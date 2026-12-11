require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { createClient } = require('@libsql/client');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const http = require('http');
const WebSocket = require('ws');

const app = express();
app.use(cors());
app.use(express.json());

// Serve the "public" folder
app.use(express.static(path.join(__dirname, 'public')));

// Create HTTP and WebSocket servers
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// Connect to Database
const db = createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
});

// Setup Multer
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const folder = req.path.includes('profile') ? 'public/uploads/' : 'public/posts/';
        cb(null, folder);
    },
    filename: (req, file, cb) => {
        cb(null, `img-${Date.now()}-${file.originalname}`);
    }
});
const upload = multer({ storage: storage });

// Create Tables
async function initDB() {
    try {
        await db.execute(`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password TEXT NOT NULL, profile_pic TEXT DEFAULT 'default.png', bio TEXT DEFAULT 'New user on the platform!', created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
        await db.execute(`CREATE TABLE IF NOT EXISTS posts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, image_url TEXT NOT NULL, caption TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(user_id) REFERENCES users(id))`);
        await db.execute(`CREATE TABLE IF NOT EXISTS likes (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, post_id INTEGER NOT NULL, UNIQUE(user_id, post_id), FOREIGN KEY(user_id) REFERENCES users(id), FOREIGN KEY(post_id) REFERENCES posts(id) ON DELETE CASCADE)`);
        await db.execute(`CREATE TABLE IF NOT EXISTS comments (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, post_id INTEGER NOT NULL, text TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(user_id) REFERENCES users(id), FOREIGN KEY(post_id) REFERENCES posts(id) ON DELETE CASCADE)`);
        await db.execute(`CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, sender_id INTEGER NOT NULL, receiver_id INTEGER NOT NULL, text TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(sender_id) REFERENCES users(id), FOREIGN KEY(receiver_id) REFERENCES users(id))`);
        
        console.log('✅ Database connected and tables ready.');
    } catch (error) { console.error('❌ Database error:', error); }
}
initDB();

// --- IMPORT ROUTES ---
const authRoutes = require('./routes/auth')(db);
app.use('/api/auth', authRoutes);

// --- PROFILE & POST ROUTES ---
app.get('/api/profile', async (req, res) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const rs = await db.execute({ sql: `SELECT id, username, bio, profile_pic FROM users WHERE id = ?`, args: [decoded.id] });
        if (rs.rows.length === 0) return res.status(404).json({ error: 'User not found' });
        res.json(rs.rows[0]);
    } catch (err) { res.status(401).json({ error: 'Invalid token' }); }
});

app.put('/api/profile', upload.single('profile_pic'), async (req, res) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const { bio } = req.body;
        let profile_pic = req.file ? req.file.filename : null;
        let sql = `UPDATE users SET bio = ?`;
        let args = [bio];
        if (profile_pic) { sql += `, profile_pic = ?`; args.push(profile_pic); }
        sql += ` WHERE id = ?`; args.push(decoded.id);
        await db.execute({ sql, args });
        res.json({ message: 'Profile updated', profile_pic });
    } catch (err) { res.status(500).json({ error: 'Failed to update profile' }); }
});

app.post('/api/posts', upload.single('post_image'), async (req, res) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (!req.file) return res.status(400).json({ error: 'Image is required' });
        await db.execute({ sql: `INSERT INTO posts (user_id, image_url, caption) VALUES (?, ?, ?)`, args: [decoded.id, req.file.filename, req.body.caption || ''] });
        res.status(201).json({ message: 'Post created' });
    } catch (err) { res.status(500).json({ error: 'Failed to create post' }); }
});

app.get('/api/posts', async (req, res) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const rs = await db.execute({
            sql: `SELECT posts.*, users.username, users.profile_pic, 
                  (SELECT COUNT(*) FROM likes WHERE post_id = posts.id) as like_count,
                  (SELECT COUNT(*) FROM comments WHERE post_id = posts.id) as comment_count,
                  (SELECT COUNT(*) FROM likes WHERE post_id = posts.id AND user_id = ?) as user_liked
                  FROM posts JOIN users ON posts.user_id = users.id ORDER BY posts.created_at DESC`, args: [decoded.id]
        });
        res.json(rs.rows);
    } catch (err) { res.status(500).json({ error: 'Failed to load feed' }); }
});

app.post('/api/posts/:id/like', async (req, res) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const check = await db.execute({ sql: `SELECT id FROM likes WHERE user_id = ? AND post_id = ?`, args: [decoded.id, req.params.id] });
        if (check.rows.length > 0) await db.execute({ sql: `DELETE FROM likes WHERE user_id = ? AND post_id = ?`, args: [decoded.id, req.params.id] });
        else await db.execute({ sql: `INSERT INTO likes (user_id, post_id) VALUES (?, ?)`, args: [decoded.id, req.params.id] });
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Failed' }); }
});

app.get('/api/posts/:id/comments', async (req, res) => {
    try {
        const rs = await db.execute({ sql: `SELECT comments.text, users.username FROM comments JOIN users ON comments.user_id = users.id WHERE post_id = ? ORDER BY comments.created_at ASC`, args: [req.params.id] });
        res.json(rs.rows);
    } catch (err) { res.status(500).json({ error: 'Failed' }); }
});

app.post('/api/posts/:id/comment', async (req, res) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        await db.execute({ sql: `INSERT INTO comments (user_id, post_id, text) VALUES (?, ?, ?)`, args: [decoded.id, req.params.id, req.body.text] });
        res.status(201).json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Failed' }); }
});

// --- NEW: CHAT ROUTES ---

// Get all users (for the chat sidebar)
app.get('/api/users', async (req, res) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const rs = await db.execute({ sql: `SELECT id, username, profile_pic FROM users WHERE id != ?`, args: [decoded.id] });
        res.json(rs.rows);
    } catch (err) { 
        console.error(err);
        res.status(500).json({ error: 'Failed to load users' }); 
    }
});

// Get chat history
app.get('/api/messages/:userId', async (req, res) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const otherId = req.params.userId;
        const rs = await db.execute({
            sql: `SELECT * FROM messages WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?) ORDER BY created_at ASC`,
            args: [decoded.id, otherId, otherId, decoded.id]
        });
        res.json(rs.rows);
    } catch (err) { res.status(500).json({ error: 'Failed to load messages' }); }
});

// --- WEBSOCKET LOGIC ---
const connectedUsers = new Map();

wss.on('connection', (ws, req) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const token = url.searchParams.get('token');
    
    if (!token) return ws.close();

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
                const { receiver_id, text } = data;
                
                await db.execute({
                    sql: `INSERT INTO messages (sender_id, receiver_id, text) VALUES (?, ?, ?)`,
                    args: [userId, receiver_id, text]
                });

                const receiverWs = connectedUsers.get(parseInt(receiver_id));
                if (receiverWs && receiverWs.readyState === WebSocket.OPEN) {
                    receiverWs.send(JSON.stringify({ type: 'new_message', sender_id: userId, text }));
                }

                ws.send(JSON.stringify({ type: 'message_sent', receiver_id, text }));
            }
        } catch (err) { console.error(err); }
    });

    ws.on('close', () => {
        connectedUsers.delete(userId);
    });
});

// Fallback
app.use((req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
});
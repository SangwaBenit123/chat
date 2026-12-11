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
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');

const app = express();
app.use(cors({ origin: true, credentials: true })); // Allow cookies
app.use(express.json());
app.use(cookieParser());

// Security: Rate Limiting
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 10, // Limit each IP to 10 login/register requests per windowMs
    message: { error: 'Too many login attempts, please try again after 15 minutes.' }
});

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

// Middleware to check for token in Cookies or Headers
const verifyToken = (req, res, next) => {
    let token = req.cookies.token; // Check cookies first
    if (!token && req.headers.authorization) {
        token = req.headers.authorization.split(' ')[1]; // Fallback to headers
    }
    if (!token) return res.status(401).json({ error: 'Unauthorized' });

    jwt.verify(token, process.env.JWT_SECRET, (err, decoded) => {
        if (err) return res.status(401).json({ error: 'Invalid token' });
        req.user = decoded;
        next();
    });
};

// --- IMPORT ROUTES ---
// We pass the limiter to the auth routes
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

app.put('/api/profile', verifyToken, upload.single('profile_pic'), async (req, res) => {
    try {
        const { bio } = req.body;
        let profile_pic = req.file ? req.file.filename : null;
        let sql = `UPDATE users SET bio = ?`;
        let args = [bio];
        if (profile_pic) { sql += `, profile_pic = ?`; args.push(profile_pic); }
        sql += ` WHERE id = ?`; args.push(req.user.id);
        await db.execute({ sql, args });
        res.json({ message: 'Profile updated', profile_pic });
    } catch (err) { res.status(500).json({ error: 'Failed to update profile' }); }
});

// --- POST ROUTES ---
app.post('/api/posts', verifyToken, upload.single('post_image'), async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: 'Image is required' });
        await db.execute({ sql: `INSERT INTO posts (user_id, image_url, caption) VALUES (?, ?, ?)`, args: [req.user.id, req.file.filename, req.body.caption || ''] });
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

// --- CHAT ROUTES ---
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

// --- WEBSOCKET LOGIC ---
const connectedUsers = new Map();

wss.on('connection', (ws, req) => {
    // Read token from cookies in WebSocket handshake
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

    ws.on('close', () => { connectedUsers.delete(userId); });
});

// Fallback
app.use((req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
});
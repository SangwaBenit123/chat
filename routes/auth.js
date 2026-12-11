const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

module.exports = (db) => {
    const router = express.Router();

    // REGISTER ROUTE
    router.post('/register', async (req, res) => {
        const { username, password } = req.body;
        if (!username || !password) return res.status(400).json({ error: 'Username and password required' });

        try {
            const hashedPassword = await bcrypt.hash(password, 10);
            const result = await db.execute({
                sql: `INSERT INTO users (username, password) VALUES (?, ?)`,
                args: [username, hashedPassword]
            });
            res.status(201).json({ message: 'User registered successfully', userId: Number(result.lastInsertRowid) });
        } catch (err) {
            if (err.message.includes('UNIQUE constraint failed')) {
                return res.status(400).json({ error: 'Username is already taken' });
            }
            res.status(500).json({ error: 'Server error during registration' });
        }
    });

    // LOGIN ROUTE
    router.post('/login', async (req, res) => {
        const { username, password } = req.body;
        try {
            const rs = await db.execute({
                sql: `SELECT * FROM users WHERE username = ?`,
                args: [username]
            });
            const user = rs.rows[0];
            if (!user) return res.status(400).json({ error: 'Invalid username or password' });

            const validPassword = await bcrypt.compare(password, user.password);
            if (!validPassword) return res.status(400).json({ error: 'Invalid username or password' });

            const token = jwt.sign(
                { id: user.id, username: user.username }, 
                process.env.JWT_SECRET, 
                { expiresIn: '7d' }
            );
            
            res.json({ message: 'Login successful', token, username: user.username });
        } catch (err) {
            res.status(500).json({ error: 'Server error during login' });
        }
    });

    return router;
};
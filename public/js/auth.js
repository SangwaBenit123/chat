const API_URL = '/api/auth';
let isLoginMode = true;
let currentPostIdForComments = null;

// Chat variables
let socket;
let currentChatUserId = null;
let currentUserId = null;
let unreadCount = 0;

document.addEventListener('DOMContentLoaded', () => {
    const token = localStorage.getItem('insta_token');
    if (token) showFeed();
});

function toggleAuthMode() {
    isLoginMode = !isLoginMode;
    document.getElementById('login-form').classList.toggle('hidden');
    document.getElementById('register-form').classList.toggle('hidden');
    document.getElementById('switch-text').innerText = isLoginMode ? "Don't have an account?" : "Have an account?";
    document.getElementById('switch-btn').innerText = isLoginMode ? "Sign up" : "Log in";
    hideError();
}

function showError(msg) {
    const err = document.getElementById('auth-error');
    err.innerText = msg;
    err.classList.remove('hidden');
}

function hideError() {
    document.getElementById('auth-error').classList.add('hidden');
}

async function handleLogin(e) {
    e.preventDefault();
    hideError();
    const username = document.getElementById('login-username').value;
    const password = document.getElementById('login-password').value;

    try {
        const res = await fetch(`${API_URL}/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Login failed');

        localStorage.setItem('insta_token', data.token);
        localStorage.setItem('insta_username', data.username);
        
        showFeed();
        switchView('feed');
    } catch (err) { showError(err.message); }
}

async function handleRegister(e) {
    e.preventDefault();
    hideError();
    const username = document.getElementById('reg-username').value;
    const password = document.getElementById('reg-password').value;

    try {
        const res = await fetch(`${API_URL}/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Registration failed');

        alert('Account created successfully! Please log in.');
        toggleAuthMode();
    } catch (err) { showError(err.message); }
}

function showFeed() {
    document.getElementById('auth-screen').classList.add('hidden');
    document.getElementById('feed-screen').classList.remove('hidden');
    document.body.classList.add('dark-mode');
    initWebSocket();
    loadProfile(); 
}

function logout() {
    localStorage.removeItem('insta_token');
    localStorage.removeItem('insta_username');
    if (socket) socket.close();
    document.getElementById('auth-screen').classList.remove('hidden');
    document.getElementById('feed-screen').classList.add('hidden');
    document.body.classList.remove('dark-mode');
}

// --- VIEW LOGIC ---
function switchView(view) {
    document.getElementById('profile-view').classList.add('hidden');
    document.getElementById('feed-view').classList.add('hidden');
    document.getElementById('messages-view').classList.add('hidden');

    if (view === 'feed') {
        document.getElementById('feed-view').classList.remove('hidden');
        loadFeed();
    } else if (view === 'profile') {
        document.getElementById('profile-view').classList.remove('hidden');
        loadProfile();
    } else if (view === 'messages') {
        document.getElementById('messages-view').classList.remove('hidden');
        loadUsers();
        
        // Clear notification badge when going to messages
        unreadCount = 0;
        document.getElementById('notif-badge').classList.add('hidden');
    }
}

// --- PROFILE LOGIC ---
async function loadProfile() {
    const token = localStorage.getItem('insta_token');
    try {
        const res = await fetch('/api/profile', { headers: { 'Authorization': `Bearer ${token}` } });
        const data = await res.json();
        if (res.ok) {
            currentUserId = data.id;
            document.getElementById('profile-username').innerText = `@${data.username}`;
            document.getElementById('profile-bio').innerText = data.bio || 'No bio yet.';
            document.getElementById('edit-bio').value = data.bio || '';
            const imgSrc = data.profile_pic === 'default.png' ? 'https://via.placeholder.com/150' : `/uploads/${data.profile_pic}`;
            document.getElementById('profile-img').src = imgSrc;
        }
    } catch (err) { console.error(err); }
}

async function updateProfile(e) {
    e.preventDefault();
    const token = localStorage.getItem('insta_token');
    const bio = document.getElementById('edit-bio').value;
    const avatarInput = document.getElementById('edit-avatar');

    const formData = new FormData();
    formData.append('bio', bio);
    if (avatarInput.files[0]) formData.append('profile_pic', avatarInput.files[0]);

    try {
        const res = await fetch('/api/profile', {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${token}` },
            body: formData
        });
        if (res.ok) { alert('Profile updated successfully!'); loadProfile(); }
    } catch (err) { alert(err.message); }
}

// --- FEED & POSTS LOGIC ---
async function createPost(e) {
    e.preventDefault();
    const token = localStorage.getItem('insta_token');
    const imageInput = document.getElementById('post-image');
    const caption = document.getElementById('post-caption').value;

    if (!imageInput.files[0]) return alert('Please select an image');

    const formData = new FormData();
    formData.append('post_image', imageInput.files[0]);
    formData.append('caption', caption);

    try {
        const res = await fetch('/api/posts', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}` },
            body: formData
        });
        if (!res.ok) throw new Error('Failed to post');
        imageInput.value = '';
        document.getElementById('post-caption').value = '';
        loadFeed();
    } catch (err) { alert(err.message); }
}

async function loadFeed() {
    const token = localStorage.getItem('insta_token');
    const feedContainer = document.getElementById('feed-posts');
    feedContainer.innerHTML = '<p>Loading feed...</p>';

    try {
        const res = await fetch('/api/posts', { headers: { 'Authorization': `Bearer ${token}` } });
        const posts = await res.json();
        feedContainer.innerHTML = '';
        if (posts.length === 0) {
            feedContainer.innerHTML = '<p>No posts yet. Be the first to post!</p>';
            return;
        }

        posts.forEach(post => {
            const profilePic = post.profile_pic === 'default.png' ? 'https://via.placeholder.com/40' : `/uploads/${post.profile_pic}`;
            const likeClass = post.user_liked > 0 ? 'liked' : '';

            feedContainer.innerHTML += `
                <div class="post-card">
                    <div class="post-header">
                        <img src="${profilePic}" class="avatar" alt="Profile">
                        <div><h4>@${post.username}</h4><span style="font-size: 11px; color: #888;">${new Date(post.created_at).toLocaleString()}</span></div>
                    </div>
                    <img src="/posts/${post.image_url}" class="post-image" alt="Post">
                    <div class="post-actions">
                        <button class="action-btn ${likeClass}" onclick="toggleLike(${post.id})">❤️ ${post.like_count}</button>
                        <button class="action-btn" onclick="openComments(${post.id})">💬 ${post.comment_count}</button>
                    </div>
                    <div class="post-caption"><strong>@${post.username}</strong> ${post.caption || ''}</div>
                </div>
            `;
        });
    } catch (err) { feedContainer.innerHTML = `<p class="error-text">${err.message}</p>`; }
}

async function toggleLike(postId) {
    const token = localStorage.getItem('insta_token');
    await fetch(`/api/posts/${postId}/like`, { method: 'POST', headers: { 'Authorization': `Bearer ${token}` } });
    loadFeed();
}

function openComments(postId) {
    currentPostIdForComments = postId;
    document.getElementById('comments-modal').classList.remove('hidden');
    loadComments(postId);
}

function closeComments() {
    document.getElementById('comments-modal').classList.add('hidden');
    currentPostIdForComments = null;
}

async function loadComments(postId) {
    const list = document.getElementById('comments-list');
    list.innerHTML = '<p>Loading...</p>';
    const res = await fetch(`/api/posts/${postId}/comments`);
    const comments = await res.json();
    list.innerHTML = '';
    if (comments.length === 0) { list.innerHTML = '<p>No comments yet.</p>'; return; }
    comments.forEach(c => { list.innerHTML += `<div class="comment-item"><strong>@${c.username}</strong> ${c.text}</div>`; });
}

async function submitComment(e) {
    e.preventDefault();
    const token = localStorage.getItem('insta_token');
    const text = document.getElementById('comment-text').value;
    await fetch(`/api/posts/${currentPostIdForComments}/comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ text })
    });
    document.getElementById('comment-text').value = '';
    loadComments(currentPostIdForComments);
}

// --- CHAT & WEBSOCKET LOGIC ---

function initWebSocket() {
    const token = localStorage.getItem('insta_token');
    if (!token) return;

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(`${protocol}//${window.location.host}?token=${token}`);

    socket.onopen = () => console.log('WebSocket connected');
    
    socket.onmessage = (event) => {
        const data = JSON.parse(event.data);
        if (data.type === 'new_message') {
            // If we are currently chatting with the person who sent it
            if (currentChatUserId === data.sender_id) {
                appendMessage(data.text, 'received');
            } else {
                // If we are NOT in their chat, show the notification badge
                unreadCount++;
                const badge = document.getElementById('notif-badge');
                badge.innerText = unreadCount;
                badge.classList.remove('hidden');
            }
        }
    };

    socket.onclose = () => console.log('WebSocket disconnected');
}

async function loadUsers() {
    const token = localStorage.getItem('insta_token');
    const list = document.getElementById('user-list');
    list.innerHTML = '<p>Loading contacts...</p>';
    
    try {
        const res = await fetch('/api/users', { headers: { 'Authorization': `Bearer ${token}` } });
        if (!res.ok) throw new Error('Failed to fetch users');
        
        const users = await res.json();
        
        list.innerHTML = '';
        if (users.length === 0) {
            list.innerHTML = '<p style="padding:15px; color:#888;">No other users found.</p>';
            return;
        }
        
        users.forEach(user => {
            const pic = user.profile_pic === 'default.png' ? 'https://via.placeholder.com/40' : `/uploads/${user.profile_pic}`;
            list.innerHTML += `
                <div class="user-item" onclick="openChat(${user.id}, '${user.username}')" id="user-item-${user.id}">
                    <img src="${pic}" class="avatar" alt="Profile">
                    <span>@${user.username}</span>
                </div>
            `;
        });
    } catch (err) {
        list.innerHTML = `<p style="padding:15px; color:red;">${err.message}</p>`;
    }
}

async function openChat(userId, username) {
    currentChatUserId = userId;
    
    document.querySelectorAll('.user-item').forEach(el => el.classList.remove('active'));
    const activeItem = document.getElementById(`user-item-${userId}`);
    if(activeItem) activeItem.classList.add('active');

    document.getElementById('chat-header').innerText = `Chatting with @${username}`;
    document.getElementById('chat-form').classList.remove('hidden');

    // Clear notification badge when opening a chat
    unreadCount = 0;
    document.getElementById('notif-badge').classList.add('hidden');

    const token = localStorage.getItem('insta_token');
    const history = document.getElementById('chat-history');
    history.innerHTML = '<p>Loading...</p>';

    try {
        const res = await fetch(`/api/messages/${userId}`, { headers: { 'Authorization': `Bearer ${token}` } });
        const messages = await res.json();
        
        history.innerHTML = '';
        messages.forEach(msg => {
            const type = msg.sender_id == currentUserId ? 'sent' : 'received';
            appendMessage(msg.text, type);
        });
    } catch (err) {
        history.innerHTML = '<p>Error loading messages.</p>';
    }
}

function appendMessage(text, type) {
    const history = document.getElementById('chat-history');
    history.innerHTML += `<div class="message-bubble ${type}">${text}</div>`;
    history.scrollTop = history.scrollHeight;
}

function sendMessage(e) {
    e.preventDefault();
    const input = document.getElementById('chat-input');
    const text = input.value;
    if (!text || !socket) return;

    socket.send(JSON.stringify({
        type: 'chat',
        receiver_id: currentChatUserId,
        text: text
    }));

    appendMessage(text, 'sent');
    input.value = '';
}
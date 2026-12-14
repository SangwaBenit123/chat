const API_URL = '/api/auth';
let isLoginMode = true;
let currentPostIdForComments = null;

let socket;
let currentChatUserId = null;
let currentUserId = null;
let unreadCount = 0;

let currentReply = null;
let activeMessageId = null;
let activeMessageText = null;
let activeMessageDeleted = false;
let usersList = []; 
const messageCache = new Map();

async function apiFetch(url, options = {}) {
    const defaultHeaders = { 'X-Requested-With': 'XMLHttpRequest' };
    options.headers = { ...defaultHeaders, ...options.headers };
    return fetch(url, options);
}

function escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

// Inline SVG fallback so no external placeholder is needed
function initialsAvatar(text = '?', size = 120) {
    const safe = encodeURIComponent(String(text || '?').trim().slice(0, 2).toUpperCase());
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="100%" height="100%" fill="#2a2a2a"/><text x="50%" y="50%" dy=".35em" text-anchor="middle" fill="#fff" font-family="sans-serif" font-size="${Math.floor(size/2.2)}" font-weight="700">${decodeURIComponent(safe)}</text></svg>`;
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

// global handler for onerror="handleAvatarError(this)"
function handleAvatarError(img) {
    const name = img.alt || '?';
    img.onerror = null;
    img.src = initialsAvatar(name, img.width || 40);
}

document.addEventListener('DOMContentLoaded', async () => {
    document.getElementById('feed-screen').classList.add('hidden');
    document.getElementById('auth-screen').classList.remove('hidden');
    document.body.classList.remove('dark-mode');

    try {
        const res = await apiFetch('/api/profile');
        if (res.ok) {
            const data = await res.json();
            currentUserId = data.id;
            showFeed();
            switchView('feed');
        }
    } catch (err) { console.log("Not logged in"); }
});

function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerText = message;
    container.appendChild(toast);
    setTimeout(() => { toast.remove(); }, 3000);
}

function setLoading(btnId, isLoading, text = 'Loading...') {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    if (isLoading) {
        btn.disabled = true;
        btn.dataset.originalText = btn.innerHTML;
        btn.innerHTML = `<span class="spinner"></span> ${text}`;
    } else {
        btn.disabled = false;
        btn.innerHTML = btn.dataset.originalText;
    }
}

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
    setLoading('login-btn', true, 'Logging in...');
    const username = document.getElementById('login-username').value;
    const password = document.getElementById('login-password').value;

    try {
        const res = await apiFetch(`${API_URL}/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Login failed');

        showToast('Login successful', 'success');
        showFeed();
        switchView('feed');
    } catch (err) {
        showError(err.message);
        setLoading('login-btn', false);
    }
}

async function handleRegister(e) {
    e.preventDefault();
    hideError();
    setLoading('reg-btn', true, 'Creating...');
    const username = document.getElementById('reg-username').value;
    const password = document.getElementById('reg-password').value;

    try {
        const res = await apiFetch(`${API_URL}/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Registration failed');

        showToast('Account created successfully!', 'success');
        toggleAuthMode();
    } catch (err) {
        showError(err.message);
    } finally {
        setLoading('reg-btn', false);
    }
}

async function showFeed() {
    document.getElementById('auth-screen').classList.add('hidden');
    document.getElementById('feed-screen').classList.remove('hidden');
    document.body.classList.add('dark-mode');
    window.scrollTo(0, 0);

    await loadProfile();
    await requestNotificationPermission();
    initWebSocket();
}

async function logout() {
    await apiFetch(`${API_URL}/logout`, { method: 'POST' });
    if (socket) socket.close();
    window.location.reload();
}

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
        unreadCount = 0;
        document.getElementById('notif-badge').classList.add('hidden');
    }
}

async function loadProfile() {
    try {
        const res = await apiFetch('/api/profile');
        const data = await res.json();
        if (res.ok) {
            currentUserId = data.id;
            document.getElementById('profile-username').innerText = `@${data.username}`;
            document.getElementById('profile-bio').innerText = data.bio || 'No bio yet.';
            document.getElementById('edit-bio').value = data.bio || '';
            const img = document.getElementById('profile-img');
            if (data.profile_pic && data.profile_pic !== 'default.png') {
                img.src = `/uploads/${data.profile_pic}`;
            } else {
                img.src = initialsAvatar(data.username, 150);
            }
            img.alt = data.username || 'Profile';
        }
    } catch (err) { console.error(err); }
}

async function updateProfile(e) {
    e.preventDefault();
    setLoading('profile-save-btn', true, 'Saving...');
    const bio = document.getElementById('edit-bio').value;
    const avatarInput = document.getElementById('edit-avatar');

    const formData = new FormData();
    formData.append('bio', bio);
    if (avatarInput.files[0]) formData.append('profile_pic', avatarInput.files[0]);

    try {
        const res = await apiFetch('/api/profile', {
            method: 'PUT',
            body: formData
        });
        if (res.ok) {
            showToast('Profile updated successfully!', 'success');
            loadProfile();
        } else {
            throw new Error('Failed to update profile');
        }
    } catch (err) {
        showToast(err.message, 'error');
    } finally {
        setLoading('profile-save-btn', false);
    }
}

async function createPost(e) {
    e.preventDefault();
    const imageInput = document.getElementById('post-image');
    const caption = document.getElementById('post-caption').value;

    if (!imageInput.files[0]) return showToast('Please select an image', 'error');
    if (caption.length > 2200) return showToast('Caption too long (max 2200 chars)', 'error');

    setLoading('post-btn', true, 'Posting...');
    const formData = new FormData();
    formData.append('post_image', imageInput.files[0]);
    formData.append('caption', caption);

    try {
        const res = await apiFetch('/api/posts', {
            method: 'POST',
            body: formData
        });
        if (!res.ok) {
            const errData = await res.json();
            throw new Error(errData.error || 'Failed to post');
        }

        imageInput.value = '';
        document.getElementById('post-caption').value = '';
        showToast('Post created!', 'success');
        loadFeed();
    } catch (err) {
        showToast(err.message, 'error');
    } finally {
        setLoading('post-btn', false);
    }
}

async function loadFeed() {
    const feedContainer = document.getElementById('feed-posts');
    feedContainer.innerHTML = `<div class="skeleton"></div><div class="skeleton"></div>`;

    try {
        const res = await apiFetch('/api/posts');
        const posts = await res.json();

        if (posts.length === 0) {
            feedContainer.innerHTML = `<div class="empty-state"><h3>No posts yet</h3><p>Create the first post above.</p></div>`;
            return;
        }

        feedContainer.innerHTML = '';
        posts.forEach(post => {
            const avatarSrc = (post.profile_pic && post.profile_pic !== 'default.png')
                ? `/uploads/${post.profile_pic}`
                : initialsAvatar(post.username, 40);
            const likeClass = post.user_liked > 0 ? 'liked' : '';

            feedContainer.innerHTML += `
                <div class="post-card">
                    <div class="post-header">
                        <img src="${avatarSrc}" class="avatar small" alt="${escapeHtml(post.username)}" onerror="handleAvatarError(this)">
                        <div><h4>@${escapeHtml(post.username)}</h4><span style="font-size: 11px; color: #888;">${new Date(post.created_at).toLocaleString()}</span></div>
                    </div>
                    <img src="/posts/${post.image_url}" class="post-image" alt="Post" onerror="this.style.background='#1a1a1a'; this.style.minHeight='200px'; this.alt='Image unavailable';">
                    <div class="post-actions">
                        <button class="action-btn ${likeClass}" onclick="toggleLike(${post.id})">❤️ ${post.like_count}</button>
                        <button class="action-btn" onclick="openComments(${post.id})">💬 ${post.comment_count}</button>
                    </div>
                    <div class="post-caption"><strong>@${escapeHtml(post.username)}</strong> ${escapeHtml(post.caption || '')}</div>
                </div>
            `;
        });
    } catch (err) { feedContainer.innerHTML = `<div class="empty-state"><h3>Connection Error</h3><p>Could not load feed.</p></div>`; }
}

async function toggleLike(postId) {
    await apiFetch(`/api/posts/${postId}/like`, { method: 'POST' });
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
    list.innerHTML = '<p style="color:#888;">Loading...</p>';
    const res = await apiFetch(`/api/posts/${postId}/comments`);
    const comments = await res.json();
    list.innerHTML = '';
    if (comments.length === 0) { list.innerHTML = '<p style="color:#888;">No comments yet.</p>'; return; }
    comments.forEach(c => { list.innerHTML += `<div class="comment-item"><strong>@${escapeHtml(c.username)}</strong> ${escapeHtml(c.text)}</div>`; });
}

async function submitComment(e) {
    e.preventDefault();
    setLoading('comment-btn', true, 'Sending...');
    const text = document.getElementById('comment-text').value;
    if (text.length > 500) {
        showToast('Comment too long (max 500 chars)', 'error');
        return setLoading('comment-btn', false);
    }
    try {
        await apiFetch(`/api/posts/${currentPostIdForComments}/comment`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text })
        });
        document.getElementById('comment-text').value = '';
        loadComments(currentPostIdForComments);
    } finally {
        setLoading('comment-btn', false);
    }
}

async function requestNotificationPermission() {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'default') {
        try { await Notification.requestPermission(); } catch (e) { }
    }
}

function pushNotification(title, body) {
    if (!('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;
    if (document.visibilityState === 'visible') return;
    try { new Notification(title, { body, icon: '/logo.svg' }); } catch (e) { }
}

function initWebSocket() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(`${protocol}//${window.location.host}`);

    socket.onopen = () => console.log('WebSocket connected');

    socket.onmessage = (event) => {
        const data = JSON.parse(event.data);

        if (data.type === 'new_message') {
            if (currentChatUserId === data.sender_id) {
                appendMessage(data.text, 'received', data.reply_to_text, data.id, data.reaction, data.is_deleted);
            } else {
                unreadCount++;
                const badge = document.getElementById('notif-badge');
                badge.innerText = unreadCount;
                badge.classList.remove('hidden');
                showToast('New message received!', 'info');
                pushNotification('New message', data.text);
            }
        } else if (data.type === 'message_sent') {
            if (currentChatUserId === data.receiver_id) {
                appendMessage(data.text, 'sent', data.reply_to_text, data.id, data.reaction, data.is_deleted);
            }
        } else if (data.type === 'message_edited') {
            const bubble = document.getElementById(`text-${data.message_id}`);
            if (bubble) bubble.innerHTML = escapeHtml(data.new_text);
            if (messageCache.has(String(data.message_id))) messageCache.set(String(data.message_id), data.new_text);
        } else if (data.type === 'message_deleted') {
            const bubble = document.getElementById(`bubble-${data.message_id}`);
            if (bubble) { bubble.innerText = 'This message was deleted'; bubble.classList.add('deleted'); }
            if (messageCache.has(String(data.message_id))) messageCache.set(String(data.message_id), 'This message was deleted');
        } else if (data.type === 'message_reacted') {
            const badge = document.getElementById(`reaction-${data.message_id}`);
            if (badge) {
                if (data.reaction) { badge.innerText = data.reaction; badge.classList.remove('hidden'); }
                else { badge.classList.add('hidden'); }
            }
        }
    };
    socket.onclose = () => console.log('WebSocket disconnected');
}

async function loadUsers() {
    const list = document.getElementById('user-list');
    list.innerHTML = '<p>Loading contacts...</p>';

    try {
        const res = await apiFetch('/api/users');
        if (!res.ok) throw new Error('Failed to fetch users');
        usersList = await res.json();

        list.innerHTML = '';
        if (usersList.length === 0) {
            list.innerHTML = `<div class="empty-state" style="padding:20px;"><p>No other users found.</p></div>`;
            return;
        }

        usersList.forEach(user => {
            const src = (user.profile_pic && user.profile_pic !== 'default.png')
                ? `/uploads/${user.profile_pic}`
                : initialsAvatar(user.username, 40);
            list.innerHTML += `
                <div class="user-item" onclick="openChat(${user.id}, '${escapeHtml(user.username)}')" id="user-item-${user.id}">
                    <img src="${src}" class="avatar small" alt="${escapeHtml(user.username)}" onerror="handleAvatarError(this)">
                    <span>@${escapeHtml(user.username)}</span>
                </div>
            `;
        });
    } catch (err) { list.innerHTML = `<p style="padding:15px; color:red;">${escapeHtml(err.message)}</p>`; }
}

async function openChat(userId, username) {
    currentChatUserId = userId;
    document.querySelectorAll('.user-item').forEach(el => el.classList.remove('active'));
    const activeItem = document.getElementById(`user-item-${userId}`);
    if (activeItem) activeItem.classList.add('active');

    document.getElementById('chat-header').innerText = `Chatting with @${username}`;
    document.getElementById('chat-form').classList.remove('hidden');

    cancelReply();
    unreadCount = 0;
    document.getElementById('notif-badge').classList.add('hidden');

    const history = document.getElementById('chat-history');
    history.innerHTML = '<p style="color:#888; text-align:center;">Loading messages...</p>';

    try {
        const res = await apiFetch(`/api/messages/${userId}`);
        const messages = await res.json();
        history.innerHTML = '';
        if (messages.length === 0) {
            history.innerHTML = '<div class="empty-state"><p>No messages yet. Say hi!</p></div>';
        }
        messages.forEach(msg => {
            const type = msg.sender_id == currentUserId ? 'sent' : 'received';
            appendMessage(msg.text, type, msg.reply_to_text, msg.id, msg.reaction, msg.is_deleted);
        });
    } catch (err) { history.innerHTML = '<div class="empty-state"><p style="color:red;">Error loading messages.</p></div>'; }
}

function appendMessage(text, type, replyToText = null, msgId = null, reaction = null, isDeleted = 0) {
    const history = document.getElementById('chat-history');
    if (msgId != null) messageCache.set(String(msgId), isDeleted ? 'This message was deleted' : text);

    let quotedHtml = replyToText ? `<div class="quoted-message">${escapeHtml(replyToText)}</div>` : '';
    const deletedClass = isDeleted ? 'deleted' : '';
    const displayText = isDeleted ? 'This message was deleted' : escapeHtml(text);
    const reactionHtml = reaction
        ? `<div class="reaction-badge" id="reaction-${msgId}">${reaction}</div>`
        : `<div class="reaction-badge hidden" id="reaction-${msgId}"></div>`;

    let messageHTML = type === 'sent' ? `
            <button class="action-dots-btn" data-msg-id="${msgId}" data-deleted="${isDeleted}">⋮</button>
            <div class="message-content">
                <div class="message-bubble ${type} ${deletedClass}" id="bubble-${msgId}">
                    <div id="text-${msgId}">${quotedHtml}${displayText}</div>
                </div>
                ${reactionHtml}
            </div>` : `
            <div class="message-content">
                <div class="message-bubble ${type} ${deletedClass}" id="bubble-${msgId}">
                    <div id="text-${msgId}">${quotedHtml}${displayText}</div>
                </div>
                ${reactionHtml}
            </div>
            <button class="action-dots-btn" data-msg-id="${msgId}" data-deleted="${isDeleted}">⋮</button>`;

    const container = document.createElement('div');
    container.className = `message-container ${type}`;
    container.innerHTML = messageHTML;
    history.appendChild(container);

    const dotsBtn = container.querySelector('.action-dots-btn');
    if (dotsBtn) {
        dotsBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openActionModal(dotsBtn.dataset.msgId, messageCache.get(String(dotsBtn.dataset.msgId)) || '', parseInt(dotsBtn.dataset.deleted));
        });
    }
    history.scrollTop = history.scrollHeight;
}

function sendMessage(e) {
    e.preventDefault();
    const input = document.getElementById('chat-input');
    const text = input.value;
    if (!text || !socket) return;
    if (text.length > 5000) return showToast('Message too long (max 5000)', 'error');

    socket.send(JSON.stringify({ type: 'chat', receiver_id: currentChatUserId, text, reply_to_text: currentReply }));
    input.value = '';
    cancelReply();
}

function openActionModal(msgId, text, isDeleted = 0) {
    if (!msgId) return;
    activeMessageId = msgId; activeMessageText = text; activeMessageDeleted = isDeleted;

    const editBtn = document.getElementById('btn-edit');
    const deleteBtn = document.getElementById('btn-delete');
    if (isDeleted) { editBtn.classList.add('hidden'); deleteBtn.classList.add('hidden'); }
    else { editBtn.classList.remove('hidden'); deleteBtn.classList.remove('hidden'); }
    document.getElementById('action-modal').classList.remove('hidden');
}

function closeActionModal(e) { if (e && e.target.id !== 'action-modal') return; document.getElementById('action-modal').classList.add('hidden'); }

function sendReaction(emoji) {
    if (!activeMessageId || !socket) return;
    socket.send(JSON.stringify({ type: 'react', message_id: activeMessageId, reaction: emoji }));
    closeActionModal();
}

function triggerReply() { closeActionModal(); setupReply(activeMessageText); }

function triggerEdit() {
    closeActionModal();
    const newText = prompt("Edit your message:", activeMessageText);
    if (newText !== null && newText.trim() !== "") {
        if (newText.length > 5000) return showToast('Message too long (max 5000)', 'error');
        socket.send(JSON.stringify({ type: 'edit', message_id: activeMessageId, new_text: newText }));
    }
}

function triggerDelete() {
    closeActionModal();
    if (confirm("Are you sure you want to delete this message?")) socket.send(JSON.stringify({ type: 'delete', message_id: activeMessageId }));
}

function triggerForward() {
    closeActionModal();
    document.getElementById('forward-modal').classList.remove('hidden');
    const list = document.getElementById('forward-user-list');
    list.innerHTML = '';
    usersList.forEach(user => {
        if (user.id === currentChatUserId) return;
        const src = (user.profile_pic && user.profile_pic !== 'default.png')
            ? `/uploads/${user.profile_pic}`
            : initialsAvatar(user.username, 40);
        list.innerHTML += `<div class="user-item" onclick="executeForward(${user.id})"><img src="${src}" class="avatar small" alt="${escapeHtml(user.username)}" onerror="handleAvatarError(this)"><span>@${escapeHtml(user.username)}</span></div>`;
    });
}

function closeForwardModal(e) { if (e && e.target.id !== 'forward-modal') return; document.getElementById('forward-modal').classList.add('hidden'); }

function executeForward(targetUserId) {
    closeForwardModal();
    if (!activeMessageId || !socket) return;
    socket.send(JSON.stringify({ type: 'forward', message_id: activeMessageId, target_user_id: targetUserId }));
    showToast('Message forwarded!', 'success');
}

function setupReply(messageText) {
    currentReply = messageText;
    document.getElementById('reply-text').innerText = messageText;
    document.getElementById('reply-preview').classList.remove('hidden');
    document.getElementById('chat-input').focus();
}

function cancelReply() { currentReply = null; document.getElementById('reply-preview').classList.add('hidden'); }
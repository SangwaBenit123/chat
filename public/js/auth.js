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

document.addEventListener('DOMContentLoaded', async () => {
    document.getElementById('feed-screen').classList.add('hidden');
    document.getElementById('auth-screen').classList.remove('hidden');
    document.body.classList.remove('dark-mode');

    try {
        const res = await fetch('/api/profile', { credentials: 'include' });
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
        const res = await fetch(`${API_URL}/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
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
        const res = await fetch(`${API_URL}/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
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
    initWebSocket();
}

async function logout() {
    await fetch(`${API_URL}/logout`, { method: 'POST', credentials: 'include' });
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
        const res = await fetch('/api/profile', { credentials: 'include' });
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
    setLoading('profile-save-btn', true, 'Saving...');
    const bio = document.getElementById('edit-bio').value;
    const avatarInput = document.getElementById('edit-avatar');

    const formData = new FormData();
    formData.append('bio', bio);
    if (avatarInput.files[0]) formData.append('profile_pic', avatarInput.files[0]);

    try {
        const res = await fetch('/api/profile', {
            method: 'PUT',
            credentials: 'include',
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

    if (!imageInput.files[0]) return showToast('Please select an image or video', 'error');
    
    setLoading('post-btn', true, 'Posting...');
    const formData = new FormData();
    formData.append('post_image', imageInput.files[0]);
    formData.append('caption', caption);

    try {
        const res = await fetch('/api/posts', {
            method: 'POST',
            credentials: 'include',
            body: formData
        });
        if (!res.ok) throw new Error('Failed to post');
        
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
        const res = await fetch('/api/posts', { credentials: 'include' });
        const posts = await res.json();
        
        if (posts.length === 0) {
            feedContainer.innerHTML = `<div class="empty-state"><h3>No posts yet</h3></div>`;
            return;
        }

        feedContainer.innerHTML = '';
        posts.forEach(post => {
            const profilePic = post.profile_pic === 'default.png' ? 'https://via.placeholder.com/40' : `/uploads/${post.profile_pic}`;
            const likeClass = post.user_liked > 0 ? 'liked' : '';

            // CHECK IF MEDIA IS A VIDEO OR IMAGE
            const url = post.image_url || '';
            const isVideo = url.startsWith('vid-') || /\.(mp4|webm|mov|ogg)$/i.test(url);
            
            let mediaHtml = '';
            if (isVideo) {
                mediaHtml = `<video src="/posts/${url}" class="post-video" controls playsinline preload="metadata"></video>`;
            } else {
                mediaHtml = `<img src="/posts/${url}" class="post-image" alt="Post" onerror="this.src='https://via.placeholder.com/400x400?text=Image+Unavailable'">`;
            }

            feedContainer.innerHTML += `
                <div class="post-card">
                    <div class="post-header">
                        <img src="${profilePic}" class="avatar" alt="Profile" onerror="this.src='https://via.placeholder.com/40'">
                        <div><h4>@${post.username}</h4><span style="font-size: 11px; color: #888;">${new Date(post.created_at).toLocaleString()}</span></div>
                    </div>
                    ${mediaHtml}
                    <div class="post-actions">
                        <button class="action-btn ${likeClass}" onclick="toggleLike(${post.id})">❤️ ${post.like_count}</button>
                        <button class="action-btn" onclick="openComments(${post.id})">💬 ${post.comment_count}</button>
                    </div>
                    <div class="post-caption"><strong>@${post.username}</strong> ${post.caption || ''}</div>
                </div>
            `;
        });
    } catch (err) { feedContainer.innerHTML = `<div class="empty-state"><h3>Connection Error</h3></div>`; }
}

async function toggleLike(postId) {
    await fetch(`/api/posts/${postId}/like`, { method: 'POST', credentials: 'include' });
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
    const res = await fetch(`/api/posts/${postId}/comments`);
    const comments = await res.json();
    list.innerHTML = '';
    if (comments.length === 0) { list.innerHTML = '<p style="color:#888;">No comments yet.</p>'; return; }
    comments.forEach(c => { list.innerHTML += `<div class="comment-item"><strong>@${c.username}</strong> ${c.text}</div>`; });
}

async function submitComment(e) {
    e.preventDefault();
    setLoading('comment-btn', true, 'Sending...');
    const text = document.getElementById('comment-text').value;
    try {
        await fetch(`/api/posts/${currentPostIdForComments}/comment`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ text })
        });
        document.getElementById('comment-text').value = '';
        loadComments(currentPostIdForComments);
    } finally {
        setLoading('comment-btn', false);
    }
}

// --- CHAT & WEBSOCKET LOGIC ---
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
            }
        } else if (data.type === 'message_sent') {
            // Handled locally
        } else if (data.type === 'message_edited') {
            const bubble = document.getElementById(`text-${data.message_id}`);
            if (bubble) bubble.innerHTML = data.new_text; 
        } else if (data.type === 'message_deleted') {
            const bubble = document.getElementById(`bubble-${data.message_id}`);
            if (bubble) {
                bubble.innerText = 'This message was deleted';
                bubble.classList.add('deleted');
            }
        } else if (data.type === 'message_reacted') {
            const badge = document.getElementById(`reaction-${data.message_id}`);
            if (badge) {
                if (data.reaction) {
                    badge.innerText = data.reaction;
                    badge.classList.remove('hidden');
                } else {
                    badge.classList.add('hidden');
                }
            }
        }
    };
    socket.onclose = () => console.log('WebSocket disconnected');
}

async function loadUsers() {
    const list = document.getElementById('user-list');
    list.innerHTML = '<p>Loading contacts...</p>';
    
    try {
        const res = await fetch('/api/users', { credentials: 'include' });
        if (!res.ok) throw new Error('Failed to fetch users');
        
        usersList = await res.json(); 
        
        list.innerHTML = '';
        if (usersList.length === 0) {
            list.innerHTML = `<div class="empty-state" style="padding:20px;"><p>No friends yet. Search for users above!</p></div>`;
            return;
        }
        
        usersList.forEach(user => {
            const pic = user.profile_pic === 'default.png' ? 'https://via.placeholder.com/40' : `/uploads/${user.profile_pic}`;
            list.innerHTML += `
                <div class="user-item" onclick="openChat(${user.id}, '${user.username}')" id="user-item-${user.id}">
                    <img src="${pic}" class="avatar" alt="Profile" onerror="this.src='https://via.placeholder.com/40'">
                    <span>@${user.username}</span>
                </div>
            `;
        });
    } catch (err) { list.innerHTML = `<p style="padding:15px; color:red;">${err.message}</p>`; }
}

async function searchUsers() {
    const query = document.getElementById('user-search').value;
    const list = document.getElementById('user-list');
    
    if (query.trim() === '') return loadUsers();

    try {
        const res = await fetch(`/api/users?search=${encodeURIComponent(query)}`, { credentials: 'include' });
        const users = await res.json();
        
        list.innerHTML = '';
        if (users.length === 0) {
            list.innerHTML = `<div class="empty-state" style="padding:20px;"><p>No users found matching "${query}"</p></div>`;
            return;
        }
        
        users.forEach(user => {
            const pic = user.profile_pic === 'default.png' ? 'https://via.placeholder.com/40' : `/uploads/${user.profile_pic}`;
            list.innerHTML += `
                <div class="user-item" style="justify-content: space-between;">
                    <div style="display:flex; align-items:center; gap:10px;">
                        <img src="${pic}" class="avatar" alt="Profile" onerror="this.src='https://via.placeholder.com/40'">
                        <span>@${user.username}</span>
                    </div>
                    <button onclick="sendFriendRequest(${user.id})" style="background:#0095f6; color:white; border:none; padding:5px 10px; border-radius:5px; cursor:pointer; font-size:12px; font-weight:bold;">Add Friend</button>
                </div>
            `;
        });
    } catch (err) { list.innerHTML = `<p style="padding:15px; color:red;">${err.message}</p>`; }
}

async function sendFriendRequest(userId) {
    try {
        const res = await fetch('/api/friends/request', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ receiver_id: userId })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        showToast('Friend request sent!', 'success');
    } catch (err) { showToast(err.message, 'error'); }
}

async function loadRequests() {
    const container = document.getElementById('requests-container');
    container.classList.toggle('hidden');
    if (container.classList.contains('hidden')) return;

    container.innerHTML = '<p style="color:#888;">Loading requests...</p>';
    try {
        const res = await fetch('/api/friends/requests', { credentials: 'include' });
        const requests = await res.json();
        
        container.innerHTML = '<h4 style="color:#0095f6; margin-bottom:10px;">Friend Requests</h4>';
        if (requests.length === 0) {
            container.innerHTML += '<p style="color:#888; font-size:12px;">No pending requests.</p>';
            return;
        }
        requests.forEach(req => {
            container.innerHTML += `
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; background:#1a1a1a; padding:8px; border-radius:5px;">
                    <span style="font-size:13px;">@${req.username}</span>
                    <div>
                        <button onclick="respondRequest(${req.id}, 'accept')" style="background:#10b981; color:white; border:none; padding:4px 8px; border-radius:4px; cursor:pointer; font-size:11px; margin-right:5px;">Accept</button>
                        <button onclick="respondRequest(${req.id}, 'decline')" style="background:#ed4956; color:white; border:none; padding:4px 8px; border-radius:4px; cursor:pointer; font-size:11px;">Decline</button>
                    </div>
                </div>
            `;
        });
    } catch (err) { container.innerHTML = `<p style="color:red;">Failed to load requests</p>`; }
}

async function respondRequest(requestId, action) {
    try {
        await fetch('/api/friends/respond', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ request_id: requestId, action })
        });
        showToast(`Request ${action}ed`, 'success');
        loadRequests();
        loadUsers();
    } catch (err) { showToast('Failed to respond', 'error'); }
}

async function openChat(userId, username) {
    currentChatUserId = userId;
    document.querySelectorAll('.user-item').forEach(el => el.classList.remove('active'));
    const activeItem = document.getElementById(`user-item-${userId}`);
    if(activeItem) activeItem.classList.add('active');

    document.getElementById('chat-header').innerText = `Chatting with @${username}`;
    document.getElementById('chat-form').classList.remove('hidden');
    
    cancelReply();
    unreadCount = 0;
    document.getElementById('notif-badge').classList.add('hidden');

    const history = document.getElementById('chat-history');
    history.innerHTML = '<p style="color:#888; text-align:center;">Loading messages...</p>';

    try {
        const res = await fetch(`/api/messages/${userId}`, { credentials: 'include' });
        const messages = await res.json();
        history.innerHTML = '';
        if (messages.length === 0) {
             history.innerHTML = '<p style="color:#888; text-align:center;">No messages yet. Say hi!</p>';
        }
        messages.forEach(msg => {
            const type = msg.sender_id == currentUserId ? 'sent' : 'received';
            appendMessage(msg.text, type, msg.reply_to_text, msg.id, msg.reaction, msg.is_deleted);
        });
    } catch (err) { history.innerHTML = '<p style="color:red; text-align:center;">Error loading messages.</p>'; }
}

function appendMessage(text, type, replyToText = null, msgId = null, reaction = null, isDeleted = 0) {
    const history = document.getElementById('chat-history');
    
    let quotedHtml = '';
    if (replyToText) {
        quotedHtml = `<div class="quoted-message">${replyToText}</div>`;
    }

    const deletedClass = isDeleted ? 'deleted' : '';
    const displayText = isDeleted ? 'This message was deleted' : text;
    const reactionHtml = reaction ? `<div class="reaction-badge" id="reaction-${msgId}">${reaction}</div>` : `<div class="reaction-badge hidden" id="reaction-${msgId}"></div>`;

    let messageHTML = '';
    if (type === 'sent') {
        messageHTML = `
            <button class="action-dots-btn" onclick="openActionModal(${msgId}, '${text.replace(/'/g, "\\'")}', ${isDeleted})">⋮</button>
            <div class="message-content">
                <div class="message-bubble ${type} ${deletedClass}" id="bubble-${msgId}">
                    <div id="text-${msgId}">${quotedHtml}${displayText}</div>
                </div>
                ${reactionHtml}
            </div>
        `;
    } else {
        messageHTML = `
            <div class="message-content">
                <div class="message-bubble ${type} ${deletedClass}" id="bubble-${msgId}">
                    <div id="text-${msgId}">${quotedHtml}${displayText}</div>
                </div>
                ${reactionHtml}
            </div>
            <button class="action-dots-btn" onclick="openActionModal(${msgId}, '${text.replace(/'/g, "\\'")}', ${isDeleted})">⋮</button>
        `;
    }

    history.innerHTML += `<div class="message-container ${type}">${messageHTML}</div>`;
    history.scrollTop = history.scrollHeight;
}

function sendMessage(e) {
    e.preventDefault();
    const input = document.getElementById('chat-input');
    const text = input.value;
    if (!text || !socket) return;

    const payload = { 
        type: 'chat', 
        receiver_id: currentChatUserId, 
        text: text,
        reply_to_text: currentReply 
    };

    socket.send(JSON.stringify(payload));
    appendMessage(text, 'sent', currentReply, 'temp-' + Date.now());
    
    input.value = '';
    cancelReply();
}

function openActionModal(msgId, text, isDeleted = 0) {
    if (typeof msgId === 'string' && msgId.includes('temp-')) return; 
    activeMessageId = msgId;
    activeMessageText = text;
    activeMessageDeleted = isDeleted;

    const editBtn = document.getElementById('btn-edit');
    const deleteBtn = document.getElementById('btn-delete');
    if (isDeleted) {
        editBtn.classList.add('hidden');
        deleteBtn.classList.add('hidden');
    } else {
        editBtn.classList.remove('hidden');
        deleteBtn.classList.remove('hidden');
    }

    document.getElementById('action-modal').classList.remove('hidden');
}

function closeActionModal(e) {
    if (e && e.target.id !== 'action-modal') return;
    document.getElementById('action-modal').classList.add('hidden');
}

function sendReaction(emoji) {
    if (!activeMessageId || !socket) return;
    socket.send(JSON.stringify({ type: 'react', message_id: activeMessageId, reaction: emoji }));
    closeActionModal();
}

function triggerReply() {
    closeActionModal();
    setupReply(activeMessageText);
}

function triggerEdit() {
    closeActionModal();
    const newText = prompt("Edit your message:", activeMessageText);
    if (newText !== null && newText.trim() !== "") {
        socket.send(JSON.stringify({ type: 'edit', message_id: activeMessageId, new_text: newText }));
    }
}

function triggerDelete() {
    closeActionModal();
    if (confirm("Are you sure you want to delete this message?")) {
        socket.send(JSON.stringify({ type: 'delete', message_id: activeMessageId }));
    }
}

function triggerForward() {
    closeActionModal();
    document.getElementById('forward-modal').classList.remove('hidden');
    const list = document.getElementById('forward-user-list');
    list.innerHTML = '';
    
    usersList.forEach(user => {
        if (user.id === currentChatUserId) return;
        const pic = user.profile_pic === 'default.png' ? 'https://via.placeholder.com/40' : `/uploads/${user.profile_pic}`;
        list.innerHTML += `
            <div class="user-item" onclick="executeForward(${user.id})">
                <img src="${pic}" class="avatar" alt="Profile" onerror="this.src='https://via.placeholder.com/40'">
                <span>@${user.username}</span>
            </div>
        `;
    });
}

function closeForwardModal(e) {
    if (e && e.target.id !== 'forward-modal') return;
    document.getElementById('forward-modal').classList.add('hidden');
}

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

function cancelReply() {
    currentReply = null;
    document.getElementById('reply-preview').classList.add('hidden');
}
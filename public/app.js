const API_URL = '/api';
let currentToken = localStorage.getItem('wizToken');
let currentUser = null;
let currentSessionId = null;
let statusCheckInterval = null;
let countdownInterval = null;
let relinkFormOpen = false;

document.addEventListener('DOMContentLoaded', () => {
    setupThemeToggle();
    setupNavigation();
    setupCommandCategories();
    setupAutoReplyToggle();
    if (currentToken) loadUser();
    else loadCommands();
});

function setupThemeToggle() {
    const savedTheme = document.documentElement.dataset.theme;
    setTheme(savedTheme === 'dark' ? 'dark' : 'light', false);
    document.getElementById('themeToggle')?.addEventListener('click', () => {
        setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    });
}

function setTheme(theme, persist = true) {
    document.documentElement.dataset.theme = theme;
    const isDark = theme === 'dark';
    const toggle = document.getElementById('themeToggle');
    const icon = document.getElementById('themeIcon');
    const label = document.getElementById('themeLabel');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (toggle) {
        toggle.setAttribute('aria-pressed', String(isDark));
        toggle.setAttribute('aria-label', `Switch to ${isDark ? 'light' : 'dark'} mode`);
    }
    if (icon) icon.textContent = isDark ? '☀' : '☾';
    if (label) label.textContent = isDark ? 'Light mode' : 'Dark mode';
    if (metaTheme) metaTheme.content = isDark ? '#111a14' : '#f5f2e9';
    if (persist) localStorage.setItem('wizTheme', theme);
}

async function apiRequest(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (currentToken) headers.Authorization = `Bearer ${currentToken}`;
    const response = await fetch(`${API_URL}${path}`, { ...options, headers });
    let data;
    try {
        data = await response.json();
    } catch (error) {
        throw new Error('The server returned an invalid response.');
    }
    if (response.status === 401 && currentToken) {
        logout();
        throw new Error('Your session expired. Please sign in again.');
    }
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
}

function setupNavigation() {
    document.querySelectorAll('.sidebar-link[data-page]').forEach(link => {
        link.addEventListener('click', event => {
            event.preventDefault();
            showPage(link.dataset.page);
        });
    });
}

function setupCommandCategories() {
    document.querySelectorAll('.cat-btn').forEach(button => {
        button.addEventListener('click', () => {
            document.querySelectorAll('.cat-btn').forEach(item => item.classList.remove('active'));
            button.classList.add('active');
            filterCommands(button.dataset.cat);
        });
    });
}

function setupAutoReplyToggle() {
    const overviewToggle = document.getElementById('overviewAutoReplyToggle');
    const settingsToggle = document.getElementById('settingAutoReply');
    overviewToggle?.addEventListener('change', () => {
        if (settingsToggle) settingsToggle.checked = overviewToggle.checked;
        updateAutoReplyLabel(overviewToggle.checked);
        saveSettings();
    });
    settingsToggle?.addEventListener('change', () => {
        if (overviewToggle) overviewToggle.checked = settingsToggle.checked;
        updateAutoReplyLabel(settingsToggle.checked);
    });
}

function showToast(message, type = '') {
    const region = document.getElementById('toastRegion');
    if (!region) return;
    const toast = document.createElement('div');
    toast.className = `toast${type ? ` ${type}` : ''}`;
    toast.textContent = message;
    region.appendChild(toast);
    window.setTimeout(() => toast.remove(), 4500);
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
}

function showLogin() {
    closeModals();
    document.getElementById('loginModal')?.classList.remove('hidden');
}

function showRegister() {
    closeModals();
    document.getElementById('registerModal')?.classList.remove('hidden');
}

function closeModals() {
    document.querySelectorAll('.modal').forEach(modal => modal.classList.add('hidden'));
}

function setButtonLoading(button, isLoading, loadingText = '') {
    if (!button) return;
    if (isLoading) {
        if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
        button.disabled = true;
        button.classList.add('is-loading');
        button.setAttribute('aria-busy', 'true');
        button.innerHTML = `<span class="button-spinner" aria-hidden="true"></span><span>${loadingText}</span>`;
        return;
    }
    button.disabled = false;
    button.classList.remove('is-loading');
    button.removeAttribute('aria-busy');
    if (button.dataset.originalHtml) {
        button.innerHTML = button.dataset.originalHtml;
        delete button.dataset.originalHtml;
    }
}

async function handleLogin(event) {
    event.preventDefault();
    const username = document.getElementById('loginUsername')?.value.trim();
    const password = document.getElementById('loginPassword')?.value;
    if (!username || !password) return showToast('Enter your username and password.', 'error');

    const submitButton = document.getElementById('loginSubmit');
    setButtonLoading(submitButton, true, 'Signing in…');
    try {
        const data = await apiRequest('/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        setAuthenticatedUser(data.token, data.user);
        closeModals();
        showDashboard();
        await loadWhatsAppStatus();
    } catch (error) {
        showToast(`Login failed: ${error.message}`, 'error');
    } finally {
        setButtonLoading(submitButton, false);
    }
}

async function handleRegister(event) {
    event.preventDefault();
    const username = document.getElementById('regUsername')?.value.trim();
    const email = document.getElementById('regEmail')?.value.trim();
    const password = document.getElementById('regPassword')?.value;
    if (!username || !email || !password) return showToast('Complete all fields to create your account.', 'error');

    const submitButton = document.getElementById('registerSubmit');
    setButtonLoading(submitButton, true, 'Creating account…');
    try {
        const data = await apiRequest('/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, email, password })
        });
        setAuthenticatedUser(data.token, data.user);
        closeModals();
        showDashboard();
        await loadUser();
    } catch (error) {
        showToast(`Registration failed: ${error.message}`, 'error');
    } finally {
        setButtonLoading(submitButton, false);
    }
}

function setAuthenticatedUser(token, user) {
    currentToken = token;
    currentUser = user;
    localStorage.setItem('wizToken', token);
}

async function loadUser() {
    try {
        const data = await apiRequest('/auth/me');
        currentUser = data.user;
        showDashboard();
        await loadWhatsAppStatus();
    } catch (error) {
        if (currentToken) showToast(`Could not load your workspace: ${error.message}`, 'error');
    }
}

function logout() {
    currentToken = null;
    currentUser = null;
    currentSessionId = null;
    localStorage.removeItem('wizToken');
    window.location.reload();
}

function showDashboard() {
    document.getElementById('landing')?.classList.add('hidden');
    document.getElementById('siteFooter')?.classList.add('hidden');
    document.getElementById('dashboard')?.classList.remove('hidden');
    document.getElementById('navActions')?.classList.add('hidden');
    document.getElementById('navLinks')?.classList.add('hidden');
    document.getElementById('navUser')?.classList.remove('hidden');

    const username = currentUser?.username || 'User';
    const initials = username.charAt(0).toUpperCase();
    const userName = document.getElementById('userName');
    const topbarName = document.getElementById('topbarName');
    const topbarAvatar = document.getElementById('topbarAvatar');
    const welcomeName = document.getElementById('welcomeName');
    const profileAvatar = document.getElementById('profileAvatar');
    if (userName) userName.textContent = username;
    if (topbarName) topbarName.textContent = username;
    if (topbarAvatar) topbarAvatar.textContent = initials;
    if (welcomeName) welcomeName.textContent = username;
    if (profileAvatar) profileAvatar.textContent = initials;

    showPage('overview');
    loadProfile();
    loadSavedSettings();
}

function showPage(page) {
    document.querySelectorAll('.page').forEach(section => section.classList.remove('active'));
    document.getElementById(`page-${page}`)?.classList.add('active');
    document.querySelectorAll('.sidebar-link[data-page]').forEach(link => {
        link.classList.toggle('active', link.dataset.page === page);
    });
    const titles = {
        overview: 'Overview', whatsapp: 'WhatsApp', commands: 'Commands',
        settings: 'AI & settings', servers: 'Servers', profile: 'Profile'
    };
    const topbarPage = document.getElementById('topbarPage');
    if (topbarPage) topbarPage.textContent = titles[page] || 'Workspace';

    if (!currentToken) return;
    if (page === 'commands') loadDashboardCommands();
    if (page === 'servers') loadServers();
    if (page === 'settings') loadSavedSettings();
    if (page === 'overview') loadDashboardData();
    if (page === 'whatsapp') loadWhatsAppStatus();
    if (page === 'profile') loadProfile();
}

function loadProfile() {
    const values = {
        profileName: currentUser?.username || 'User',
        profileEmail: currentUser?.email || '',
        profilePlan: currentUser?.subscription?.plan || 'free',
        profileServer: (currentUser?.serverSelection?.serverId || 'server-one').replace('-', ' ').toUpperCase()
    };
    Object.entries(values).forEach(([id, value]) => {
        const element = document.getElementById(id);
        if (element) element.textContent = value;
    });
}

function loadSavedSettings() {
    const settings = currentUser?.botSettings || {};
    const setChecked = (id, value) => {
        const element = document.getElementById(id);
        if (element) element.checked = Boolean(value);
    };
    setChecked('settingAutoReply', settings.autoReply);
    setChecked('overviewAutoReplyToggle', settings.autoReply);
    setChecked('settingWelcome', settings.welcomeMessage);
    setChecked('settingAiMode', settings.aiMode);
    setChecked('settingAutoRead', settings.autoRead);
    setChecked('settingPrivateAutoReply', settings.privateChatAutoReply);
    setChecked('settingGroupAutoReply', settings.groupAutoReply);
    setChecked('settingCommandReactions', settings.commandReactionsEnabled !== false);
    const personality = document.getElementById('settingPersonality');
    if (personality) personality.value = settings.personality || 'friendly';
    const instructions = document.getElementById('settingSystemInstructions');
    if (instructions) instructions.value = settings.systemInstructions || '';
    const allowedChats = document.getElementById('settingAllowedChats');
    if (allowedChats) allowedChats.value = (settings.allowedChats || []).join(', ');
    updateAutoReplyLabel(Boolean(settings.autoReply));
}

async function loadDashboardData() {
    if (!currentToken) return;
    try {
        const data = await apiRequest('/dashboard/stats');
        const stats = data.stats || {};
        const setText = (id, value) => {
            const element = document.getElementById(id);
            if (element) element.textContent = value;
        };
        setText('statMessages', stats.messagesProcessed || 0);
        setText('statCommands', stats.commandsUsed || 0);
        setText('statGroups', stats.groupsManaged || 0);
        setText('statUptime', `${Math.floor((data.uptime || 0) / 3600)}h`);
        const server = (currentUser?.serverSelection?.serverId || 'server-one').replace('-', ' ').toUpperCase();
        setText('overviewServer', server);
    } catch (error) {
        console.error('Failed to load dashboard data:', error);
    }
}

function updatePhoneExample() {
    const country = document.getElementById('countryCode')?.value;
    const examples = {
        '234': 'Enter your number without +234.',
        '1': 'Enter your number without +1.',
        '44': 'Enter your number without +44.',
        '91': 'Enter your number without +91.',
        '27': 'Enter your number without +27.',
        '254': 'Enter your number without +254.',
        '233': 'Enter your number without +233.',
        '255': 'Enter your number without +255.',
        '256': 'Enter your number without +256.',
        '20': 'Enter your number without +20.',
        '212': 'Enter your number without +212.',
        '251': 'Enter your number without +251.',
        other: 'Enter the full number including its country code.'
    };
    const example = document.getElementById('phoneExample');
    if (example) example.textContent = examples[country] || 'Enter your phone number.';
}

function prefillSavedPhone() {
    const phone = String(currentUser?.whatsappSession?.phone || '').replace(/\D/g, '');
    if (!phone) return;
    const countrySelect = document.getElementById('countryCode');
    const phoneInput = document.getElementById('phoneInput');
    if (!countrySelect || !phoneInput) return;

    const matchingCountry = Array.from(countrySelect.options)
        .filter(option => option.value !== 'other')
        .sort((a, b) => b.value.length - a.value.length)
        .find(option => phone.startsWith(option.value));
    if (matchingCountry) {
        countrySelect.value = matchingCountry.value;
        phoneInput.value = phone.slice(matchingCountry.value.length);
    } else {
        countrySelect.value = 'other';
        phoneInput.value = phone;
    }
    updatePhoneExample();
}

function beginRelink() {
    if (!currentUser?.whatsappSession?.sessionId) {
        showToast('There is no saved WhatsApp session to relink.', 'error');
        return;
    }
    if (!window.confirm('Relinking replaces the saved WhatsApp session and starts a new device pairing. Your WIZ AI PRO account stays signed in. Continue?')) {
        return;
    }

    relinkFormOpen = true;
    prefillSavedPhone();
    document.getElementById('pairingFormTitle').textContent = 'Relink your WhatsApp';
    document.getElementById('pairingFormDescription').textContent = 'Enter your number to create a fresh pairing code.';
    document.getElementById('relinkNotice')?.classList.remove('hidden');
    document.getElementById('cancelRelinkButton')?.classList.remove('hidden');
    updateWhatsAppStatus('disconnected', false, true, currentUser.whatsappSession.phone);
}

function cancelRelink() {
    relinkFormOpen = false;
    document.getElementById('pairingFormTitle').textContent = 'Link your WhatsApp';
    document.getElementById('pairingFormDescription').textContent = 'Enter your number to create a secure pairing code.';
    document.getElementById('relinkNotice')?.classList.add('hidden');
    document.getElementById('cancelRelinkButton')?.classList.add('hidden');
    updateWhatsAppStatus('disconnected', false, true, currentUser?.whatsappSession?.phone);
}

async function startPairing() {
    const countryCode = document.getElementById('countryCode')?.value;
    const phoneInput = document.getElementById('phoneInput')?.value || '';
    const digits = phoneInput.replace(/\D/g, '');
    if (digits.length < 7) return showToast('Enter a valid phone number.', 'error');
    const phoneNumber = countryCode === 'other' ? digits : countryCode + digits;
    const button = document.getElementById('startPairingButton');
    setButtonLoading(button, true, 'Starting secure pairing…');

    try {
        const data = await apiRequest('/whatsapp/pair', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber })
        });
        currentSessionId = data.sessionId;
        currentUser.whatsappSession = {
            ...(currentUser.whatsappSession || {}),
            sessionId: data.sessionId,
            phone: phoneNumber,
            connected: false
        };
        relinkFormOpen = false;
        preparePairingResult();
        startCountdown();
        startStatusCheck(data.sessionId);
        updateWhatsAppStatus('connecting', false, true, phoneNumber);
    } catch (error) {
        showToast(`Could not start pairing: ${error.message}`, 'error');
    } finally {
        setButtonLoading(button, false);
    }
}

function preparePairingResult() {
    document.getElementById('connectionForm')?.classList.add('hidden');
    document.getElementById('connectionActions')?.classList.add('hidden');
    document.getElementById('connectionResult')?.classList.remove('hidden');
    const code = document.getElementById('pairingCode');
    const copyButton = document.getElementById('copyPairingCodeButton');
    const qr = document.getElementById('qrImage');
    const qrLoading = document.getElementById('qrLoading');
    const connectionText = document.getElementById('connectionText');
    if (code) code.textContent = '········';
    if (copyButton) copyButton.disabled = true;
    if (qr) {
        qr.src = '';
        qr.classList.add('hidden');
        qr.style.display = 'none';
    }
    if (qrLoading) qrLoading.classList.remove('hidden');
    if (connectionText) connectionText.textContent = 'Waiting for WhatsApp…';
    showResultTab('code');
}

function startCountdown() {
    if (countdownInterval) clearInterval(countdownInterval);
    let seconds = 120;
    const render = () => {
        const element = document.getElementById('countdown');
        if (element) element.textContent = seconds > 0
            ? `Code expires in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
            : 'Code may have expired. Reconnect to request another.';
    };
    render();
    countdownInterval = setInterval(() => {
        seconds -= 1;
        render();
        if (seconds <= 0) clearInterval(countdownInterval);
    }, 1000);
}

function startStatusCheck(sessionId) {
    if (statusCheckInterval) clearInterval(statusCheckInterval);
    let attempts = 0;
    statusCheckInterval = setInterval(async () => {
        attempts += 1;
        if (attempts > 90) {
            clearInterval(statusCheckInterval);
            clearInterval(countdownInterval);
            const text = document.getElementById('connectionText');
            if (text) text.textContent = 'Connection timed out. Reconnect or relink your device to try again.';
            updateWhatsAppStatus('disconnected', false, true, currentUser?.whatsappSession?.phone);
            return;
        }

        try {
            const data = await apiRequest(`/whatsapp/status/${encodeURIComponent(sessionId)}`);
            const code = document.getElementById('pairingCode');
            const qr = document.getElementById('qrImage');
            const qrLoading = document.getElementById('qrLoading');
            const text = document.getElementById('connectionText');
            if (data.pairingCode && code) {
                code.textContent = data.pairingCode;
                const copyButton = document.getElementById('copyPairingCodeButton');
                if (copyButton) copyButton.disabled = false;
                if (text) text.textContent = 'Pairing code ready. Enter it in WhatsApp.';
                showResultTab('code');
            }
            if (data.qrCode && qr) {
                qr.src = data.qrCode;
                qr.classList.remove('hidden');
                qr.style.display = 'block';
                if (qrLoading) qrLoading.classList.add('hidden');
            }
            if (data.status === 'disconnected' && !data.connected) {
                clearInterval(statusCheckInterval);
                clearInterval(countdownInterval);
                updateWhatsAppStatus('disconnected', false, true, data.phone);
                showToast('WhatsApp could not connect. Reconnect or relink your device to try again.', 'error');
            }
            if (data.connected) {
                clearInterval(statusCheckInterval);
                clearInterval(countdownInterval);
                updateWhatsAppStatus('connected', true, true, data.phone);
                showToast('WhatsApp is connected.');
            }
        } catch (error) {
            console.error('WhatsApp status check failed:', error);
        }
    }, 2000);
}

async function loadWhatsAppStatus() {
    const saved = currentUser?.whatsappSession || {};
    currentSessionId = saved.sessionId || null;
    if (!currentSessionId) {
        updateWhatsAppStatus('disconnected', false, false, '');
        return;
    }

    try {
        const data = await apiRequest(`/whatsapp/status/${encodeURIComponent(currentSessionId)}`);
        const hasSession = Boolean(data.hasSession || saved.sessionId);
        updateWhatsAppStatus(data.status || 'disconnected', Boolean(data.connected), hasSession, data.phone || saved.phone);
        if (data.connected) {
            clearInterval(statusCheckInterval);
            clearInterval(countdownInterval);
        } else if (['connecting', 'qr_ready'].includes(data.status)) {
            preparePairingResult();
            startStatusCheck(currentSessionId);
        }
    } catch (error) {
        updateWhatsAppStatus('disconnected', false, Boolean(saved.sessionId), saved.phone);
        showToast(`Could not check WhatsApp status: ${error.message}`, 'error');
    }
}

function updateWhatsAppStatus(status, connected, hasSession, phone) {
    const chip = document.getElementById('connectionStatus');
    const chipLabel = chip?.querySelector('.status-label');
    const title = document.getElementById('connectionTitle');
    const overviewTitle = document.getElementById('overviewConnection');
    const overviewPhone = document.getElementById('overviewPhone');
    const overviewChip = document.getElementById('overviewStatusChip');
    const savedPhone = document.getElementById('connectedPhone');
    const description = document.getElementById('connectionDescription');
    const actions = document.getElementById('connectionActions');
    const form = document.getElementById('connectionForm');
    const result = document.getElementById('connectionResult');
    const reconnectButton = document.getElementById('reconnectButton');
    const relinkButton = document.getElementById('relinkButton');
    const disconnectButton = document.getElementById('disconnectButton');
    const connectedWelcome = document.getElementById('connectedWelcome');

    const isConnecting = status === 'connecting' || status === 'qr_ready';
    const label = connected ? 'Connected' : (isConnecting ? 'Connecting' : (hasSession ? 'Paused' : 'Offline'));
    const safePhone = phone ? `+${String(phone).replace(/\D/g, '')}` : 'No phone linked yet';
    if (chip) {
        chip.classList.remove('status-offline', 'status-disconnected', 'status-connecting');
        if (!connected) chip.classList.add(isConnecting ? 'status-connecting' : 'status-disconnected');
    }
    if (chipLabel) chipLabel.textContent = label;
    if (title) title.textContent = connected ? 'WhatsApp connected' : (isConnecting ? 'Connecting to WhatsApp' : (hasSession ? 'Connection paused' : 'Not connected'));
    if (overviewTitle) overviewTitle.textContent = label;
    if (overviewPhone) overviewPhone.textContent = connected ? safePhone : (hasSession ? `${safePhone} · Saved session` : 'Link a WhatsApp device to get started.');
    if (savedPhone) savedPhone.textContent = phone ? `+${String(phone).replace(/\D/g, '')}` : 'Saved WhatsApp device';
    if (description) description.textContent = connected ? 'Your bot is active on WhatsApp.' : 'Your dashboard login and device credentials are preserved.';
    if (actions) actions.classList.toggle('hidden', !hasSession || isConnecting || relinkFormOpen);
    if (form) form.classList.toggle('hidden', isConnecting || (hasSession && !relinkFormOpen));
    if (result) result.classList.toggle('hidden', !isConnecting);
    if (reconnectButton) reconnectButton.classList.toggle('hidden', connected || isConnecting);
    if (relinkButton) relinkButton.classList.toggle('hidden', connected || isConnecting);
    if (disconnectButton) disconnectButton.classList.toggle('hidden', !connected && !isConnecting);
    if (connectedWelcome) connectedWelcome.classList.toggle('hidden', !connected);
    if (overviewChip) {
        overviewChip.classList.remove('status-offline', 'status-disconnected', 'status-connecting');
        if (!connected) overviewChip.classList.add(isConnecting ? 'status-connecting' : 'status-disconnected');
        const icon = overviewChip.querySelector('i');
        if (icon) icon.textContent = '';
        overviewChip.lastChild.textContent = ` ${label}`;
    }

    if (currentUser) {
        currentUser.whatsappSession = {
            ...(currentUser.whatsappSession || {}),
            sessionId: hasSession ? currentSessionId : null,
            phone: phone || currentUser.whatsappSession?.phone,
            connected
        };
    }
}

async function reconnectWhatsApp() {
    const button = document.getElementById('reconnectButton');
    setButtonLoading(button, true, 'Reconnecting…');
    try {
        const data = await apiRequest('/whatsapp/reconnect', { method: 'POST' });
        currentSessionId = data.sessionId || currentSessionId;
        if (currentUser?.whatsappSession && currentSessionId) currentUser.whatsappSession.sessionId = currentSessionId;
        preparePairingResult();
        startCountdown();
        updateWhatsAppStatus('connecting', false, true, currentUser?.whatsappSession?.phone);
        startStatusCheck(currentSessionId);
        showToast(data.message || 'Reconnecting to your saved WhatsApp session.');
    } catch (error) {
        showToast(`Reconnect failed: ${error.message}`, 'error');
    } finally {
        setButtonLoading(button, false);
    }
}

async function disconnectWhatsApp() {
    const button = document.getElementById('disconnectButton');
    if (button) {
        button.disabled = true;
        button.textContent = 'Disconnecting…';
    }
    try {
        const data = await apiRequest('/whatsapp/disconnect', { method: 'POST' });
        clearInterval(statusCheckInterval);
        clearInterval(countdownInterval);
        updateWhatsAppStatus('disconnected', false, Boolean(data.sessionId || currentSessionId), currentUser?.whatsappSession?.phone);
        document.getElementById('connectionResult')?.classList.add('hidden');
        showToast(data.message || 'WhatsApp paused. Your dashboard remains signed in.');
    } catch (error) {
        showToast(`Could not disconnect WhatsApp: ${error.message}`, 'error');
    } finally {
        if (button) {
            button.disabled = false;
            button.textContent = 'Disconnect';
        }
    }
}

function cancelPairing() {
    disconnectWhatsApp();
}

async function copyPairingCode() {
    const code = document.getElementById('pairingCode')?.textContent.trim();
    if (!code || code.includes('·')) {
        showToast('Your pairing code is not ready yet.', 'error');
        return;
    }

    try {
        if (navigator.clipboard?.writeText && window.isSecureContext) {
            await navigator.clipboard.writeText(code);
        } else {
            const field = document.createElement('textarea');
            field.value = code;
            field.setAttribute('readonly', '');
            field.style.position = 'fixed';
            field.style.opacity = '0';
            document.body.appendChild(field);
            field.select();
            const copied = document.execCommand('copy');
            field.remove();
            if (!copied) throw new Error('Clipboard access is unavailable.');
        }
        showToast('Pairing code copied.');
    } catch (error) {
        showToast('Could not copy the code. Select it and copy it manually.', 'error');
    }
}

function showResultTab(tab) {
    const isCode = tab === 'code';
    document.querySelectorAll('.result-tab').forEach((button, index) => {
        button.classList.toggle('active', isCode ? index === 0 : index === 1);
    });
    document.getElementById('codeTab')?.classList.toggle('hidden', !isCode);
    document.getElementById('qrTab')?.classList.toggle('hidden', isCode);
}

async function loadCommands() {
    try {
        const data = await apiRequest('/commands');
        renderCommands(data.commands || []);
    } catch (error) {
        const grid = document.getElementById('commandsGrid');
        if (grid) grid.innerHTML = '<div class="command-empty">Commands are unavailable right now.</div>';
        console.error('Failed to load commands:', error);
    }
}

function renderCommands(commands) {
    const grid = document.getElementById('commandsGrid');
    if (!grid) return;
    if (!commands.length) {
        grid.innerHTML = '<div class="command-empty">No commands are available.</div>';
        return;
    }
    grid.innerHTML = commands.map(command => `
        <div class="command-item" data-cat="${escapeHtml(command.category)}">
            <span class="cmd-name">.${escapeHtml(command.name)}</span>
            <span class="cmd-desc">${escapeHtml(command.category)}</span>
        </div>
    `).join('');
}

function filterCommands(category) {
    document.querySelectorAll('.commands-grid .command-item').forEach(item => {
        item.style.display = category === 'all' || item.dataset.cat === category ? 'flex' : 'none';
    });
}

async function loadDashboardCommands() {
    const list = document.getElementById('dashboardCommands');
    if (!list) return;
    try {
        const data = await apiRequest('/commands');
        const commands = data.commands || [];
        list.innerHTML = commands.length ? commands.map(command => `
            <div class="command-item">
                <span class="cmd-name">.${escapeHtml(command.name)}</span>
                <span class="cmd-desc">${escapeHtml(command.category)}${command.adminOnly ? ' · Admin' : ''}</span>
            </div>
        `).join('') : '<div class="command-empty">No commands are available.</div>';
    } catch (error) {
        list.innerHTML = `<div class="command-empty">${escapeHtml(error.message)}</div>`;
    }
}

function updateAutoReplyLabel(enabled) {
    const label = document.getElementById('autoReplyLabel');
    if (label) label.textContent = enabled ? 'ON' : 'OFF';
    const overviewToggle = document.getElementById('overviewAutoReplyToggle');
    if (overviewToggle) overviewToggle.checked = enabled;
    const settingsToggle = document.getElementById('settingAutoReply');
    if (settingsToggle) settingsToggle.checked = enabled;
}

async function saveSettings() {
    const overviewToggle = document.getElementById('overviewAutoReplyToggle');
    const settingsToggle = document.getElementById('settingAutoReply');
    const settings = {
        autoReply: Boolean(settingsToggle?.checked ?? overviewToggle?.checked),
        welcomeMessage: Boolean(document.getElementById('settingWelcome')?.checked),
        aiMode: Boolean(document.getElementById('settingAiMode')?.checked),
        autoRead: Boolean(document.getElementById('settingAutoRead')?.checked),
        privateChatAutoReply: Boolean(document.getElementById('settingPrivateAutoReply')?.checked),
        groupAutoReply: Boolean(document.getElementById('settingGroupAutoReply')?.checked),
        personality: document.getElementById('settingPersonality')?.value || 'friendly',
        systemInstructions: document.getElementById('settingSystemInstructions')?.value || '',
        commandReactionsEnabled: Boolean(document.getElementById('settingCommandReactions')?.checked),
        allowedChats: (document.getElementById('settingAllowedChats')?.value || '')
            .split(',').map(value => value.trim()).filter(Boolean)
    };
    try {
        const data = await apiRequest('/whatsapp/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(settings)
        });
        if (currentUser) currentUser.botSettings = data.botSettings;
        loadSavedSettings();
        showToast(data.message || 'Settings saved.');
    } catch (error) {
        showToast(`Could not save settings: ${error.message}`, 'error');
    }
}

async function loadServers() {
    const grid = document.getElementById('serversGrid');
    if (!grid) return;
    grid.innerHTML = '<div class="command-empty">Checking server availability…</div>';
    try {
        const data = await apiRequest('/servers');
        const servers = data.servers || [];
        if (!servers.length) {
            grid.innerHTML = '<div class="command-empty">No servers are configured.</div>';
            return;
        }
        grid.innerHTML = servers.map(server => {
            const enabled = server.status === 'online' && server.endpointConfigured !== false;
            return `<article class="server-card ${server.id === data.current ? 'active' : ''} ${enabled ? '' : 'disabled'}"
                data-server-id="${escapeHtml(server.id)}" ${enabled ? 'role="button" tabindex="0"' : 'aria-disabled="true"'}>
                ${server.id === data.current ? '<span class="server-selected">SELECTED</span>' : ''}
                <span class="server-status ${enabled ? 'online' : 'offline'}"></span>
                <h4>${escapeHtml(server.name)}</h4><p>${escapeHtml(server.location)}</p>
                <span class="ping">${escapeHtml(server.ping || 'unavailable')}</span>
                ${server.activeUsers !== undefined ? `<span class="ping">${escapeHtml(server.activeUsers)} active</span>` : ''}
                ${server.load ? `<span class="ping">${escapeHtml(server.load)}</span>` : ''}
            </article>`;
        }).join('');
        grid.querySelectorAll('.server-card:not(.disabled)').forEach(card => {
            card.addEventListener('click', () => selectServer(card.dataset.serverId));
            card.addEventListener('keydown', event => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    selectServer(card.dataset.serverId);
                }
            });
        });
    } catch (error) {
        grid.innerHTML = `<div class="command-empty">Could not load servers: ${escapeHtml(error.message)}</div>`;
    }
}

async function selectServer(serverId) {
    try {
        const data = await apiRequest('/servers/select', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ serverId })
        });
        if (currentUser) currentUser.serverSelection = { ...(currentUser.serverSelection || {}), serverId };
        loadServers();
        loadProfile();
        loadDashboardData();
        showToast(data.message || 'Server selection saved.');
    } catch (error) {
        showToast(`Could not select server: ${error.message}`, 'error');
    }
}

function scrollToFeatures() {
    document.getElementById('features')?.scrollIntoView({ behavior: 'smooth' });
}

window.addEventListener('click', event => {
    if (event.target.classList?.contains('modal')) closeModals();
});

const {createVideoRouter,isVideoUpdate}=require('./telegram-video-router');
const videoRouter=createVideoRouter();
const {WebhookInbox, registerWebhook} = require('../tools/voice/webhook');
let webhookInbox = null;
const webhookUrl = process.env.TELEGRAM_WEBHOOK_URL || '';
const { TelegramBot } = require('node-telegram-bot-api');
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const db = require('./database');
const {createSupportInbox}=require('./telegram-support-inbox');
const {createSupportDialogs}=require('./telegram-support-dialogs');
const {supportDeliveryStatus}=require('./support-delivery-status');
const {buildAdminMenu}=require('./telegram-admin-menu');
const {paragraph,heading,divider,richPanel}=require('./telegram-rich-ui');
const {createLivePanels}=require('./telegram-live-panels');
const {createServerMetrics}=require('./server-metrics');
const {createCustomerCloseRequests}=require('./customer-close-requests');
const closeRequests=createCustomerCloseRequests(db.db);
const {createTicketClosures,currentClosure}=require('./ticket-closures');
const closureDelivery=createTicketClosures(db.db);
const validClosure=db.db.prepare(`SELECT 1 FROM tickets t WHERE t.id=? AND ${currentClosure}`);
const retireOldClosures=db.db.prepare(`UPDATE ticket_closure_delivery SET state='superseded'
  WHERE state='blocked' AND NOT EXISTS(SELECT 1 FROM tickets t WHERE t.id=ticket_id AND ${currentClosure})`);
const closePromptOperations=new Map();
const SINGLE_DIALOG=process.env.TELEGRAM_OPERATOR_LAYOUT!=='topics';
const { cleanupExpired, permanentDeletionError } = require('./telegram-cleanup');
const push = require('./push');
const { loadSettings, formatTemplate, isWithinWorkHours } = require('./settings');
const { createTelegramPollingLease } = require('./telegram-lease');
const uuidv4 = () => crypto.randomUUID();

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ADMIN_IDS = new Set(
  String(process.env.TELEGRAM_ADMIN_IDS || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
);
const DISPLAY_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp']);
const TICKET_LIST_PAGE_SIZE = 8;
const POLLING_INTERVAL_MS = Math.max(
  100,
  Math.min(2000, Number(process.env.TELEGRAM_POLL_INTERVAL_MS) || 300)
);
const TOPIC_CREATE_ATTEMPTS = Math.max(
  1,
  Math.min(8, Number(process.env.TELEGRAM_TOPIC_CREATE_ATTEMPTS) || 4)
);
const TOPIC_CREATE_RETRY_MS = Math.max(
  100,
  Math.min(10000, Number(process.env.TELEGRAM_TOPIC_CREATE_RETRY_MS) || 1000)
);
const TELEGRAM_API_TIMEOUT_MS = Math.max(
  5000,
  Math.min(60000, Number(process.env.TELEGRAM_API_TIMEOUT_MS) || 15000)
);
const TELEGRAM_LONG_POLL_TIMEOUT_SECONDS = Math.max(
  1,
  Math.min(50, Number(process.env.TELEGRAM_LONG_POLL_TIMEOUT_SECONDS) || 30)
);
// getUpdates deliberately keeps the connection open for the long-poll timeout.
// Its HTTP timeout must always leave Telegram enough time to answer, unlike the
// shorter timeout used for ordinary API calls such as sending a message.
const TELEGRAM_POLL_REQUEST_TIMEOUT_MS = Math.max(
  (TELEGRAM_LONG_POLL_TIMEOUT_SECONDS + 5) * 1000,
  Math.min(120000, Number(process.env.TELEGRAM_POLL_REQUEST_TIMEOUT_MS) || 45000)
);
const TELEGRAM_FILE_API_TIMEOUT_MS = Math.max(
  15000,
  Math.min(120000, Number(process.env.TELEGRAM_FILE_API_TIMEOUT_MS) || 45000)
);
const TELEGRAM_FILE_DOWNLOAD_TIMEOUT_MS = Math.max(
  15000,
  Math.min(120000, Number(process.env.TELEGRAM_FILE_DOWNLOAD_TIMEOUT_MS) || 60000)
);
const TELEGRAM_FILE_DOWNLOAD_ATTEMPTS = Math.max(
  1,
  Math.min(8, Number(process.env.TELEGRAM_FILE_DOWNLOAD_ATTEMPTS) || 5)
);
// Telegram asks bots to avoid sending more than one message per second to one
// chat. Serialising customer replies here prevents 429 retries from turning a
// short operator burst into minutes of delivery delay.
const TELEGRAM_CUSTOMER_SEND_INTERVAL_MS = Math.max(
  250,
  Math.min(3000, Number(process.env.TELEGRAM_CUSTOMER_SEND_INTERVAL_MS) || 1000)
);
const IMAGE_EXTS = new Set([...DISPLAY_IMAGE_EXTS, '.heic', '.heif', '.bmp', '.tif', '.tiff', '.avif']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.avi', '.mkv', '.webm']);
const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.aac', '.ogg', '.wav', '.flac', '.opus']);
const DOCUMENT_EXTS = new Set(['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.zip', '.7z', '.rar', '.txt', '.csv']);
const DOCUMENT_MIMES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip',
  'application/x-zip-compressed',
  'application/x-zip',
  'application/x-7z-compressed',
  'application/x-rar-compressed',
  'application/vnd.rar',
  'text/plain',
  'text/csv',
  'image/heic',
  'image/heif',
  'image/avif',
  'image/tiff',
  'image/bmp'
]);
const MIME_BY_EXTENSION = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.opus': 'audio/opus'
};

const chatCleanup = require('./telegram-chat-cleanup')(db.db, id => isAuthorized(id));
const chatCleanupConfirmations = new Map();
let bot = null;
let io = null;
let lifecycle = {};
let cleanupTimer = null;
let deliveryTimer = null;
let incomingRetryTimer = null;
let reminderTimer = null;
let livePanelsTimer = null;
let livePanelsRefreshing=false;
let deliveryWakeTimer = null;
let deliveryWakeAt = 0;
let deliveryRunning = false;
let incomingRetryRunning = false;
let shuttingDown = false;
let reminderRunning = false;
let connected = false;
let threadedModeEnabled = false;
let richMessagesAvailable = true;
let richBlocksAvailable = true;
let richDraftsAvailable = true;
let botUsername = '';
let pollingLease = null;

const creatingThreads = new Map();
const dashboardUpdates = new Map();
const assigningTickets = new Map();
const forwardingMessages = new Set();
const customerDeliveryMessages = new Set();
const customerDeliveryQueues = new Map();
const customerDeliveryNextAt = new Map();
const customerControlMessages = new Map();
const closingCustomerTickets = new Set();
const incomingMessages = new Set();
const transcriptUpdates = new Map();
const customerMessageRates = new Map();
const incomingMessageQueues = new Map();
const alertTimes = new Map();
const topicStatus = new Map();
const topicStatusUpdates = new Map();
const topicStatusVerificationTimers = new Map();
const focusMarkers = new Map();
let richDraftId = Math.max(1, Math.floor(Math.random() * 0x7fffffff));
const deliveryStats = {
  delivered: 0,
  failed: 0,
  retried: 0,
  incomingDuplicates: 0,
  mediaFailures: 0,
  unassigned: 0,
  customerDelivered: 0,
  customerFailed: 0,
  lastError: null,
  lastSuccessAt: null
};
const pollingStats = {
  conflicts: 0,
  lastConflictAt: null,
  lastConflict: null,
  consecutiveErrors: 0,
  lastError: null
};
const POLLING_ALERT_AFTER_ERRORS = 3;
const INCOMING_MESSAGE_NETWORK_ATTEMPTS = 3;
const REMINDER_ALERT_AFTER_FAILURES = 3;
const reminderStats = {
  sent: 0,
  failed: 0,
  lastSentAt: null,
  lastError: null,
  pausedSince: null
};
const reminderFailureCounts = new Map();
const latencySamples = {
  topicCreateMs: [],
  deliveryMs: [],
  closeMs: []
};

function cfg() {
  return loadSettings();
}

function tgEnabled() {
  return cfg().telegramEnabled && !!bot && !!TOKEN && !!pollingLease?.isOwner();
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function backgroundTimer(timer) {
  timer.unref?.();
  return timer;
}

function observeLatency(metric, startedAt) {
  const samples = latencySamples[metric];
  if (!samples) return;
  samples.push(Math.max(0, Date.now() - startedAt));
  if (samples.length > 100) samples.splice(0, samples.length - 100);
}

function latencySummary() {
  const result = {};
  for (const [metric, samples] of Object.entries(latencySamples)) {
    const sorted = [...samples].sort((a, b) => a - b);
    result[metric] = {
      count: sorted.length,
      last: samples.at(-1) ?? null,
      p50: sorted.length ? sorted[Math.floor((sorted.length - 1) * 0.5)] : null,
      p95: sorted.length ? sorted[Math.floor((sorted.length - 1) * 0.95)] : null
    };
  }
  return result;
}

function scheduleDeliveryQueue(delayMs = 0) {
  if (shuttingDown) return;
  const safeDelay = Math.max(0, Number(delayMs) || 0);
  const runAt = Date.now() + safeDelay;
  if (deliveryWakeTimer && deliveryWakeAt <= runAt) return;
  if (deliveryWakeTimer) clearTimeout(deliveryWakeTimer);
  deliveryWakeAt = runAt;
  deliveryWakeTimer = setTimeout(() => {
    deliveryWakeTimer = null;
    deliveryWakeAt = 0;
    if (deliveryRunning) {
      scheduleDeliveryQueue(250);
      return;
    }
    processDeliveryQueue().catch(() => {});
  }, safeDelay);
}

function deliveryRetryDelaySeconds(attempt) {
  const delays = [1, 2, 5, 10, 20, 45, 90];
  return delays[Math.min(Math.max(0, Number(attempt || 1) - 1), delays.length - 1)];
}

function telegramRetryAfterSeconds(error) {
  const explicit = Number(error?.response?.body?.parameters?.retry_after);
  if (Number.isFinite(explicit) && explicit > 0) return Math.min(900, Math.ceil(explicit));
  const match = tgError(error).match(/retry after\s+(\d+)/i);
  return match ? Math.min(900, Number(match[1])) : 0;
}

function shortId(ticket) {
  return String(ticket?.id || '').slice(0, 8);
}

function tgError(error) {
  return String(error?.response?.body?.description || error?.message || error || 'unknown error');
}

// A transport failure means that Telegram did not return a usable response.
// It is normally short-lived (DNS/socket reset/timeout), unlike a Telegram API
// validation error. Retrying only these cases keeps normal errors visible while
// protecting a received update from being lost because of one failed request.
function isTransientTelegramNetworkError(error) {
  const details = tgError(error).toLowerCase();
  return details.includes('fetch failed') ||
    details.includes('operation was aborted') ||
    details.includes('aborterror') ||
    details.includes('terminated') ||
    /telegram file download failed: (429|5\d\d)/.test(details) ||
    details.includes('http timeout') ||
    details.includes('network error') ||
    details.includes('network timeout') ||
    details.includes('network request failed') ||
    details.includes('socket hang up') ||
    details.includes('econnreset') ||
    details.includes('econnrefused') ||
    details.includes('etimedout') ||
    details.includes('eai_again') ||
    details.includes('enotfound');
}

async function handleIncomingMessageWithRetry(msg) {
  let lastError;
  for (let attempt = 1; attempt <= INCOMING_MESSAGE_NETWORK_ATTEMPTS; attempt++) {
    try {
      return await handleMessage(msg);
    } catch (error) {
      lastError = error;
      if (!isTransientTelegramNetworkError(error) || attempt === INCOMING_MESSAGE_NETWORK_ATTEMPTS) {
        throw error;
      }
      const delayMs = 250 * attempt;
      console.warn(
        `[TG private] transient message handling failure (${attempt}/${INCOMING_MESSAGE_NETWORK_ATTEMPTS}), retrying in ${delayMs}ms:`,
        tgError(error)
      );
      await wait(delayMs);
    }
  }
  throw lastError;
}

function isPollingConflict(error) {
  const status = Number(error?.response?.statusCode || error?.response?.status || 0);
  const message = tgError(error).toLowerCase();
  return status === 409 || (
    message.includes('conflict') &&
    (message.includes('getupdates') || message.includes('get updates'))
  );
}

function reportPollingConflict(error) {
  const details = tgError(error);
  pollingStats.conflicts++;
  pollingStats.lastConflictAt = new Date().toISOString();
  pollingStats.lastConflict = details;
  console.error(
    '[TG private] Another getUpdates consumer is active; polling will retry automatically:',
    details
  );

  const key = 'telegram-polling-conflict';
  const now = Date.now();
  const cooldownMs = Number(cfg().operationalAlertCooldownMinutes || 15) * 60 * 1000;
  if (now - (alertTimes.get(key) || 0) < cooldownMs) return;
  alertTimes.set(key, now);
  io?.to('admin').emit('operational_alert', {
    key,
    message: 'Обнаружен второй экземпляр Telegram-бота',
    details: `${details}. Повторная попытка polling выполняется автоматически без Telegram-уведомления.`,
    createdAt: new Date().toISOString()
  });
}

function recordPollingError(error) {
  pollingStats.consecutiveErrors++;
  pollingStats.lastError = tgError(error);
  return pollingStats.consecutiveErrors >= POLLING_ALERT_AFTER_ERRORS;
}

function resetPollingErrors() {
  pollingStats.consecutiveErrors = 0;
}

function normalizeIncomingDocument(fileName, declaredMime) {
  const extension = path.extname(fileName || '').toLowerCase();
  const mime = !declaredMime || declaredMime === 'application/octet-stream'
    ? MIME_BY_EXTENSION[extension] || declaredMime || 'application/octet-stream'
    : String(declaredMime).toLowerCase();
  const allowed =
    (mime.startsWith('image/') && IMAGE_EXTS.has(extension)) ||
    (mime.startsWith('video/') && VIDEO_EXTS.has(extension)) ||
    (mime.startsWith('audio/') && AUDIO_EXTS.has(extension)) ||
    (DOCUMENT_MIMES.has(mime) && DOCUMENT_EXTS.has(extension));
  if (!allowed) throw new Error(`Unsupported Telegram file type: ${extension || 'no extension'} (${mime})`);
  const type = mime.startsWith('image/') && DISPLAY_IMAGE_EXTS.has(extension)
    ? 'image'
    : mime.startsWith('video/')
      ? 'video'
      : mime.startsWith('audio/')
        ? 'audio'
        : 'file';
  return { mime, type };
}

function isThreadNotFound(error) {
  const message = tgError(error).toLowerCase();
  return message.includes('thread not found') ||
    message.includes('topic_id_invalid') ||
    message.includes('message_thread_id_invalid') ||
    message.includes('topic_deleted') ||
    message.includes('topic_closed');
}

function markdownEscape(value) {
  return String(value ?? '').replace(/([\\`*_[\]{}()#+\-.!>|])/g, '\\$1');
}

function htmlEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  })[character]);
}

function topicKey(chatId, threadId) {
  return `${chatId}:${threadId}`;
}

function operatorName(from) {
  const fullName = [from?.first_name, from?.last_name].filter(Boolean).join(' ').trim();
  return fullName || from?.username || `Оператор ${from?.id || ''}`.trim();
}

function customerName(from) {
  const fullName = [from?.first_name, from?.last_name].filter(Boolean).join(' ').trim();
  return fullName || from?.username || `Telegram ${from?.id || ''}`.trim();
}

function customerProfile(ticket) {
  const telegramId = String(ticket?.telegram_customer_id || '');
  const username = String(ticket?.telegram_customer_username || '').replace(/^@/, '');
  return {
    telegramId,
    username,
    profileUrl: username && /^[a-zA-Z0-9_]{5,32}$/.test(username)
      ? `https://t.me/${username}`
      : telegramId
        ? `tg://user?id=${encodeURIComponent(telegramId)}`
        : ''
  };
}

function isAuthorized(userId) {
  const id = String(userId || '');
  if (ADMIN_IDS.has(id)) return true;
  return !!db.getTelegramOperator.get(id)?.active;
}

function adminWebAppUrl(ticketId = '') {
  const explicit = process.env.TELEGRAM_WEBAPP_URL || process.env.ADMIN_WEBAPP_URL;
  const base = explicit || (() => {
    const publicUrl = process.env.PUBLIC_URL || process.env.APP_URL || process.env.BASE_URL;
    return publicUrl ? `${String(publicUrl).replace(/\/+$/, '')}/miniapp` : '';
  })();
  if (!base) return '';
  try {
    const url = new URL(base);
    url.searchParams.set('v', Date.now().toString(36));
    if (ticketId) url.searchParams.set('ticket', ticketId);
    return url.toString();
  } catch {
    return '';
  }
}

function tgButton(text, callbackData, style, customEmojiId) {
  const button = { text, callback_data: callbackData };
  if (style) button.style = style;
  if (customEmojiId) button.icon_custom_emoji_id = customEmojiId;
  return button;
}

function ticketKeyboard(ticket, state = 'open', { menu = false } = {}) {
  const settings = cfg();
  const rows = [];
  if(SINGLE_DIALOG&&!menu) {
    if(state==='closed')return {inline_keyboard:[]};
    rows.push([tgButton('Ответить / отправить файл',`replyticket:${ticket.id}`,'primary')]);
    const files=db.getMessages.all(ticket.id).filter(m=>m.file_url);
    if(files.length)rows.push([tgButton(`Вложения · ${files.length}`,`dialogfiles:${ticket.id}`)]);
    if(state==='unassigned'&&!sharedTickets())rows.push([tgButton('Взять обращение',`take:${ticket.id}`,'primary')]);
    rows.push([tgButton(closeRequests.pending(ticket.id)?'⏳ Ожидаем завершения клиентом':settings.telegramCloseButtonText,`close:${ticket.id}`,settings.telegramCloseButtonStyle)]);
    const url=adminWebAppUrl(ticket.id);
    if(url)rows.push([{text:'Вся история',web_app:{url}}]);
    return {inline_keyboard:rows};
  }
  if (state === 'unassigned') {
    rows.push([tgButton('🙋 Взять тикет', `take:${ticket.id}`, 'primary')]);
  }
  if(state!=='closed'&&db.getLatestUserMessageForTicket.get(ticket.id)) {
    rows.push([tgButton('Ответить',`replyticket:${ticket.id}`,'primary')]);
  }
  const webAppUrl = adminWebAppUrl(ticket.id);
  if (!menu) {
    const quickActions = [];
    if (webAppUrl) quickActions.push({ text: '💬 Открыть чат', web_app: { url: webAppUrl } });
    if (state !== 'unassigned' && state !== 'closed') {
      quickActions.push(tgButton('☰ Меню', `ticketmenu:${ticket.id}`, 'primary'));
    }
    if (quickActions.length) rows.push(quickActions);
    return { inline_keyboard: rows };
  }

  if (webAppUrl) {
    rows.push([{ text: '💬 Открыть чат', web_app: { url: webAppUrl } }]);
  }
  if (state !== 'closed') {
    rows.push([tgButton(
      settings.telegramCloseButtonText,
      `close:${ticket.id}`,
      settings.telegramCloseButtonStyle,
      settings.telegramCloseButtonEmojiId
    )]);
  }
  const customer = customerProfile(ticket);
  if (ticket.source === 'telegram' && customer.telegramId) {
    const profileButtons = [];
    if (customer.profileUrl) {
      profileButtons.push({ text: '👤 Профиль клиента', url: customer.profileUrl });
    }
    profileButtons.push({
      text: '📋 Копировать ID',
      copy_text: { text: customer.telegramId }
    });
    rows.push(profileButtons);
  }
  if (state === 'open') {
    rows.push([{
      text: settings.telegramCustomerSendCloseButtonText,
      callback_data: `customercontrol:${ticket.id}`
    }]);
  }
  rows.push([tgButton('⬅️ Назад', `ticketmain:${ticket.id}`)]);
  return { inline_keyboard: rows };
}

function sharedTickets(){return cfg().telegramSharedTickets;}
function ticketAccessible(ticket,operatorId){
  return sharedTickets()||!ticket.assigned_operator_id||String(ticket.assigned_operator_id)===String(operatorId);
}

function operatorCanControlTicket(ticket, operatorId, query) {
  if(sharedTickets()&&isAuthorized(operatorId))return true;
  if (String(ticket.assigned_operator_id || '') === String(operatorId)) return true;

  if(ticket.assigned_operator_id)return false;
  const chatId = String(query?.message?.chat?.id || '');
  const threadId = Number(query?.message?.message_thread_id || 0);
  if (!chatId || !threadId) return false;

  const thread = db.getTelegramThreadByDestination.get(chatId, threadId);
  return Boolean(
    thread
    && thread.ticket_id === ticket.id
    && String(thread.operator_id || '') === String(operatorId)
  );
}


function unansweredTickets(operator,{page=0,countOnly=false}={}) {
  const where=`t.status='open' AND (?=1 OR t.assigned_operator_id=?) AND
    (SELECT CASE WHEN m.message_type='close_prompt' THEN 'support' ELSE m.sender END
     FROM messages m WHERE m.ticket_id=t.id AND (m.sender!='system' OR m.message_type='close_prompt') AND COALESCE(m.is_auto,0)=0
     ORDER BY m.created_at DESC,m.rowid DESC LIMIT 1)='user'`;
  if(countOnly)return db.db.prepare('SELECT COUNT(*) n FROM tickets t WHERE '+where).get(sharedTickets()?1:0,operator.telegram_user_id).n;
  return db.db.prepare(`SELECT t.*,
    (SELECT content FROM messages WHERE ticket_id=t.id ORDER BY created_at DESC,rowid DESC LIMIT 1) last_msg,
    (SELECT message_type FROM messages WHERE ticket_id=t.id ORDER BY created_at DESC,rowid DESC LIMIT 1) last_msg_type,
    (SELECT file_name FROM messages WHERE ticket_id=t.id ORDER BY created_at DESC,rowid DESC LIMIT 1) last_file_name,
    (SELECT created_at FROM messages WHERE ticket_id=t.id ORDER BY created_at DESC,rowid DESC LIMIT 1) last_activity
    FROM tickets t WHERE ${where} ORDER BY last_activity ASC,t.id LIMIT ? OFFSET ?`)
    .all(sharedTickets()?1:0,operator.telegram_user_id,TICKET_LIST_PAGE_SIZE,Math.max(0,page)*TICKET_LIST_PAGE_SIZE);
}

function dashboardCounts(operator) {
  const counts=db.db.prepare(`
    SELECT
      SUM(CASE WHEN status = 'open' AND assigned_operator_id IS NULL THEN 1 ELSE 0 END) AS waiting,
      SUM(CASE WHEN status = 'open' AND assigned_operator_id = ? THEN 1 ELSE 0 END) AS mine,
      SUM(CASE WHEN status = 'closed' AND assigned_operator_id = ? THEN 1 ELSE 0 END) AS closed
    FROM tickets
  `).get(operator.telegram_user_id, operator.telegram_user_id);
  if(sharedTickets()){counts.mine=db.db.prepare("SELECT COUNT(*) n FROM tickets WHERE status='open'").get().n;counts.closed=db.db.prepare("SELECT COUNT(*) n FROM tickets WHERE status='closed'").get().n;}
  return {...counts,unanswered:unansweredTickets(operator,{countOnly:true})};
}

function dashboardModel(operator) {
  const metrics=serverMetrics.sample();
  const cpu=metrics.cpuPercent===null?'…':metrics.cpuPercent.toFixed(1)+'%';
  const memory=metrics.totalMemory?Math.round(metrics.usedMemory/metrics.totalMemory*100)+'%':'—';
  const disk=metrics.disk?compactBytes(metrics.disk.available):'—';
  return buildAdminMenu({shared:sharedTickets(),name:operator.display_name,counts:dashboardCounts(operator),webAppUrl:adminWebAppUrl(),serverSummary:`Сервер · CPU ${cpu} · RAM ${memory} · свободно ${disk}`});
}

function compactDuration(seconds) {
  const numeric = Number(seconds);
  if (!Number.isFinite(numeric)) return '—';
  const value = Math.max(0, numeric);
  if (value < 60) return `${Math.round(value)} сек`;
  if (value < 3600) return `${Math.round(value / 60)} мин`;
  if (value < 86400) return `${Math.round(value / 3600)} ч`;
  return `${Math.round(value / 86400)} д`;
}

function compactBytes(bytes) {
  const value = Math.max(0, Number(bytes || 0));
  if (value < 1024) return `${Math.round(value)} Б`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} КБ`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} МБ`;
  return `${(value / 1024 ** 3).toFixed(1)} ГБ`;
}

function controlCenterModel() {
  let snapshot = {};
  try {
    snapshot = lifecycle.getControlCenterStatus?.() || {};
  } catch (error) {
    console.warn('[TG private] control center status:', tgError(error));
  }
  const health = snapshot.health || {};
  const maintenance = snapshot.maintenance || {};
  const telegram = health.telegram || status();
  const delivery = telegram.delivery || {};
  const reminders = telegram.reminders || {};
  const realtime = health.realtime || {};
  const transports = realtime.transports || {};
  const queue = Number(delivery.pendingIncomingMessages || 0) +
    Number(delivery.pendingMessages || 0) + Number(delivery.pendingCustomerReplies || 0);
  const botOk = !!(telegram.configured && telegram.enabled && telegram.connected &&
    (telegram.mode !== 'private' || telegram.polling?.owner));
  const reminderLabel = !reminders.enabled
    ? 'выключены'
    : reminders.pausedOutsideWorkHours
      ? 'пауза вне графика'
      : 'активны';
  const backupLabel = !maintenance.config?.backupEnabled
    ? 'выключен'
    : maintenance.lastBackupError
      ? 'ошибка'
      : maintenance.lastBackupAt
        ? `готов · ${compactDuration((Date.now() - new Date(maintenance.lastBackupAt).getTime()) / 1000)} назад`
        : 'ожидается';
  const rows=[[{text:'✅ Архив обращений',callback_data:'list:closed:0'}],[{text:'Главное меню',callback_data:'dashboard:show'}]];
  rows.push([{text:'🧹 Очистить чат',callback_data:'dashboard:clear',style:'danger'}]);
  const webAppUrl = adminWebAppUrl();
  if (webAppUrl) rows.push([{ text: '🖥 Центр управления', web_app: { url: webAppUrl } }]);
  const metrics=serverMetrics.sample();
  const memoryPercent=metrics.totalMemory?Math.round(metrics.usedMemory/metrics.totalMemory*100):0;
  const liveDisk=metrics.disk;
  const blocks=[
    heading('Сервер и обслуживание'),
    paragraph(`${botOk?'🟢':'🔴'} Telegram · ${botOk?'на связи':'требует внимания'}`),
    heading('Сервер',4),
    paragraph(`CPU · ${metrics.cpuPercent===null?'сбор данных':metrics.cpuPercent.toFixed(1)+'%'}`),paragraph(`Память · ${compactBytes(metrics.usedMemory)} / ${compactBytes(metrics.totalMemory)} (${memoryPercent}%)`),
    paragraph(liveDisk?`Диск · свободно ${compactBytes(liveDisk.available)} из ${compactBytes(liveDisk.total)}`:'Диск · данные недоступны'),
    paragraph(`Без перезагрузки · ${compactDuration(metrics.uptime)}`),paragraph(`Версия · ${health.version||process.env.APP_VERSION||'unknown'}`),
    divider(),heading('Доставка и сохранность',4),
    paragraph(`Очередь · ${queue}`),paragraph(`Входящие · ${Number(delivery.pendingIncomingMessages||0)} · оператору · ${Number(delivery.pendingMessages||0)} · клиенту · ${Number(delivery.pendingCustomerReplies||0)}`),
    paragraph(`Backup · ${backupLabel}`),paragraph(`Напоминания · ${reminderLabel}`),
    paragraph(`Realtime · ${Number(realtime.connectedClients||0)} подключено · WS ${Number(transports.websocket||0)} / polling ${Number(transports.polling||0)}`),
    {type:'footer',text:`Обновлено ${transcriptClock(new Date(metrics.at).toISOString())} · автоматически каждые 15 секунд`}
  ];
  const fallback=blocks.filter(block=>typeof block.text==='string').map(block=>block.text).join('\n\n');
  return richPanel({view:'system',blocks,rows,markdown:fallback,fallback});
}

function ticketListQuery(operator, view, page) {
  const offset = Math.max(0, page) * TICKET_LIST_PAGE_SIZE;
  if(view==='unanswered')return {total:unansweredTickets(operator,{countOnly:true}),tickets:unansweredTickets(operator,{page})};
  if(sharedTickets()){
    const status=view==='closed'?'closed':'open';
    return {total:db.db.prepare('SELECT COUNT(*) n FROM tickets WHERE status=?').get(status).n,
      tickets:db.db.prepare(`SELECT t.*,
       (SELECT content FROM messages WHERE ticket_id=t.id ORDER BY created_at DESC,rowid DESC LIMIT 1) last_msg,
       (SELECT message_type FROM messages WHERE ticket_id=t.id ORDER BY created_at DESC,rowid DESC LIMIT 1) last_msg_type,
       (SELECT file_name FROM messages WHERE ticket_id=t.id ORDER BY created_at DESC,rowid DESC LIMIT 1) last_file_name,
       (SELECT created_at FROM messages WHERE ticket_id=t.id ORDER BY created_at DESC,rowid DESC LIMIT 1) last_activity
       FROM tickets t WHERE status=? ORDER BY t.updated_at DESC,t.id LIMIT ? OFFSET ?`).all(status,TICKET_LIST_PAGE_SIZE,offset)};
  }
  if (view === 'waiting') {
    return {
      total: Number(db.countOpenUnassignedTickets.get()?.count || 0),
      tickets: db.getOpenUnassignedTicketsPage.all(TICKET_LIST_PAGE_SIZE, offset)
    };
  }
  if (view === 'closed') {
    return {
      total: Number(db.countClosedTicketsForOperator.get(operator.telegram_user_id)?.count || 0),
      tickets: db.getClosedTicketsForOperator.all(
        operator.telegram_user_id,
        TICKET_LIST_PAGE_SIZE,
        offset
      )
    };
  }
  return {
    total: Number(db.countOpenTicketsForOperator.get(operator.telegram_user_id)?.count || 0),
    tickets: db.getOpenTicketsForOperator.all(
      operator.telegram_user_id,
      TICKET_LIST_PAGE_SIZE,
      offset
    )
  };
}

function listTitle(view) {
  if(view==='unanswered')return sharedTickets()?'⏳ Ждут ответа команды':'⏳ Ждут вашего ответа';
  if(sharedTickets()&&view!=='closed')return '💬 Общие обращения';
  if (view === 'waiting') return '🔔 Новые тикеты';
  if (view === 'closed') return '✅ Закрытые тикеты';
  return '🔵 Мои открытые';
}

function listPreview(ticket) {
  const text = String(ticket.last_msg || '').replace(/\s+/g, ' ').trim();
  if (text) return text.slice(0, 110);
  if (ticket.last_msg_type === 'image') return '🖼 Изображение';
  if (ticket.last_msg_type === 'video') return '🎬 Видео';
  if (ticket.last_msg_type === 'audio') return '🎤 Аудио';
  if (ticket.last_file_name) return `📎 ${ticket.last_file_name}`;
  return 'Сообщений пока нет';
}

function listTicketButton(ticket, view, page) {
  const name = String(ticket.user_name || 'Клиент').replace(/\s+/g, ' ').slice(0, 34);
  if (view === 'waiting'&&!sharedTickets()) {
    return tgButton(`🙋 Взять · ${name}`, `claim:${ticket.id}:${page}`, 'primary');
  }
  if (view === 'closed') return null;
  return tgButton(`${SINGLE_DIALOG?'💬 Открыть диалог':'↗️ Поднять тему'} · ${name}`, `focus:${ticket.id}:${page}`, 'primary');
}

function ticketListKeyboard(tickets, view, page, total) {
  const rows = tickets
    .map(ticket => listTicketButton(ticket, view, page))
    .filter(Boolean)
    .map(button => [button]);
  const nav = [];
  if (page > 0) nav.push({ text: '← Назад', callback_data: `list:${view}:${page - 1}` });
  if ((page + 1) * TICKET_LIST_PAGE_SIZE < total) {
    nav.push({ text: 'Дальше →', callback_data: `list:${view}:${page + 1}` });
  }
  if (nav.length) rows.push(nav);
  rows.push([{ text: '↩️ Панель оператора', callback_data: 'dashboard:show' }]);
  const webAppUrl = adminWebAppUrl();
  if (webAppUrl) rows.push([{ text: '🖥 Открыть админку', web_app: { url: webAppUrl } }]);
  return { inline_keyboard: rows };
}

function ticketListModel(operator, view, requestedPage = 0) {
  let page = Math.max(0, Number(requestedPage) || 0);
  let result = ticketListQuery(operator, view, page);
  const maxPage = Math.max(0, Math.ceil(result.total / TICKET_LIST_PAGE_SIZE) - 1);
  if (page > maxPage) {
    page = maxPage;
    result = ticketListQuery(operator, view, page);
  }
  const pageLabel = result.total > TICKET_LIST_PAGE_SIZE
    ? ` · страница ${page + 1}/${maxPage + 1}`
    : '';
  const lines = [`## ${listTitle(view)}`, `Всего: **${result.total}**${pageLabel}`, ''];
  const fallback = [listTitle(view), `Всего: ${result.total}${pageLabel}`, ''];
  if (!result.tickets.length) {
    lines.push('_Здесь пока пусто._');
    fallback.push('Здесь пока пусто.');
  } else {
    result.tickets.forEach((ticket, index) => {
      const number = page * TICKET_LIST_PAGE_SIZE + index + 1;
      const activity = ticket.last_activity
        ? new Date(ticket.last_activity).toLocaleString('ru-RU')
        : '';
      lines.push(
        `**${number}. ${markdownEscape(ticket.user_name || 'Клиент')}** · \`${markdownEscape(shortId(ticket))}\``,
        `> ${markdownEscape(listPreview(ticket))}`,
        activity ? `_${markdownEscape(activity)}_` : '',
        ''
      );
      fallback.push(
        `${number}. ${ticket.user_name || 'Клиент'} · ${shortId(ticket)}`,
        listPreview(ticket),
        activity,
        ''
      );
    });
    if (view === 'mine'&&!SINGLE_DIALOG) {
      lines.push('_Кнопка «Поднять тему» переместит её наверх списка тем Telegram._');
      fallback.push('Кнопка «Поднять тему» переместит её наверх списка тем Telegram.');
    }
  }
  const model={
    markdown: lines.filter((line, index, source) =>
      line !== '' || source[index - 1] !== ''
    ).join('\n'),
    fallback: fallback.join('\n').trim(),
    replyMarkup: ticketListKeyboard(result.tickets, view, page, result.total),
    page
  };
  const blocks=[heading(listTitle(view)),paragraph(`Всего: ${result.total}${pageLabel}`)],actionRows=[];
  if(!result.tickets.length)blocks.push(paragraph('Здесь пока нет обращений'));
  for(const ticket of result.tickets){
    blocks.push(heading(ticket.user_name||'Клиент',4),paragraph(listPreview(ticket)));
    const button=listTicketButton(ticket,view,page);
    const url=adminWebAppUrl(ticket.id);
    const actions=button?[button]:url?[{text:'Открыть историю',web_app:{url}}]:[];
    if(actions.length){blocks.push({type:'buttons',buttons:actions});actionRows.push(actions);}
  }
  const navigation=ticketListKeyboard([],view,page,result.total).inline_keyboard;
  const resultModel=richPanel({view:'list:'+view,page,blocks,rows:navigation,markdown:model.markdown,fallback:model.fallback});
  resultModel.replyMarkup={inline_keyboard:[...actionRows,...navigation]};return resultModel;
}

async function editPanel(message, model) {
  const operator=db.getTelegramOperator.get(String(message.chat.id));
  if(operator&&model.view)return updateOperatorDashboard(operator,model);
  return editRichOrDisable(String(message.chat.id),message.message_id,model.rich||model.markdown,model.replyMarkup,model.fallback);
}

async function editTicketActionKeyboard(message,ticket,state,menu) {
  if(SINGLE_DIALOG){supportDialogs.setView(ticket.id,String(message.chat.id),'dialog');return supportDialogs.sync(ticket,String(message.chat.id));}
  return bot.editMessageReplyMarkup(ticketKeyboard(ticket,state,{menu}),{chat_id:String(message.chat.id),message_id:message.message_id});
}

async function updateOperatorDashboard(operator,model,options={}) {
  const key=String(operator.telegram_user_id);
  const previous=dashboardUpdates.get(key)||Promise.resolve();
  const task=previous.catch(()=>{}).then(()=>applyOperatorDashboard(operator,model,options));
  dashboardUpdates.set(key,task);
  try{return await task;}finally{if(dashboardUpdates.get(key)===task)dashboardUpdates.delete(key);}
}

async function applyOperatorDashboard(operator, model, {forceNew=false,background=false,expectedView=null,expectedPage=0}={}) {
  const operatorId = String(operator.telegram_user_id);
  const current=livePanels.get(operatorId);
  if(background&&(current?.view!==expectedView||(current?.page||0)!==expectedPage))return null;
  if(!background)livePanels.select(operatorId,model);
  const dashboard = db.getTelegramOperatorDashboard.get(operatorId);
  if(background&&!forceNew&&dashboard?.dashboard_message_id&&livePanels.unchanged(operatorId,model,dashboard.dashboard_message_id)){livePanels.rendered(operatorId,model,dashboard.dashboard_message_id);return dashboard.dashboard_message_id;}
  if(forceNew&&dashboard?.dashboard_chat_id&&dashboard.dashboard_message_id){
    // A message deleted only in the user's client may still be editable by the
    // bot. An explicit /start must therefore issue a fresh visible panel.
    await deleteTelegramMessage(dashboard.dashboard_chat_id,dashboard.dashboard_message_id);
    db.clearTelegramOperatorDashboard.run(operatorId);
  }
  if (!forceNew&&dashboard?.dashboard_chat_id && dashboard.dashboard_message_id) {
    const updated = await editRichOrDisable(
      dashboard.dashboard_chat_id,
      dashboard.dashboard_message_id,
      model.rich||model.markdown,
      model.replyMarkup,
      model.fallback
    );
    if(updated){livePanels.rendered(operatorId,model,dashboard.dashboard_message_id);return dashboard.dashboard_message_id;}

    // Telegram can reject edits for a message deleted by the operator. Remove
    // the stale reference before creating the single replacement panel.
    const removed = await deleteTelegramMessage(
      dashboard.dashboard_chat_id,
      dashboard.dashboard_message_id
    );
    if (!removed) return null;
    db.clearTelegramOperatorDashboard.run(operatorId);
  }

  const sent = await sendRichOrText(
    operatorId,
    model.rich||model.markdown,
    { reply_markup: model.replyMarkup,disable_notification:true },
    model.fallback
  );
  if (sent?.message_id) {
    db.saveTelegramOperatorDashboard.run(
      operatorId,
      Number(sent.message_id),
      operatorId
    );
    livePanels.rendered(operatorId,model,sent.message_id);
  }
  return sent?.message_id || null;
}

function ticketRichMarkdown(ticket, state = 'unassigned', extra = {}) {
  const current = db.getTicketById.get(ticket.id) || ticket;
  const stateLabel = state === 'closed'
    ? '✅ Закрыт'
    : state === 'assigned'
      ? `🔵 В работе${extra.operatorName ? ` · ${markdownEscape(extra.operatorName)}` : ''}`
      : '🔔 Ждёт оператора';
  const created = current.created_at
    ? new Date(current.created_at).toLocaleString('ru-RU')
    : new Date().toLocaleString('ru-RU');
  const sourceLines = current.source === 'telegram'
    ? [
        `- Канал: Telegram`,
        `- Telegram ID: \`${markdownEscape(current.telegram_customer_id || '—')}\``,
        `- Username: ${current.telegram_customer_username ? `@${markdownEscape(current.telegram_customer_username)}` : '_не указан_'}`,
        `- Язык: ${markdownEscape(current.telegram_customer_language_code || '—')}`
      ]
    : ['- Канал: сайт'];

  return [
    `## ${stateLabel}`,
    `**${markdownEscape(current.user_name || 'Клиент')}** · \`${markdownEscape(shortId(current))}\``,
    state === 'assigned' && extra.operatorName
      ? `👤 Оператор: **${markdownEscape(extra.operatorName)}**`
      : '👤 Оператор: _не назначен_',
    `🕒 Создан: ${markdownEscape(created)}`,
    '',
    `<details><summary>Детали тикета</summary>`,
    '',
    `- Статус: ${markdownEscape(current.status || 'open')}`,
    `- ID: \`${markdownEscape(current.id)}\``,
    ...sourceLines,
    '',
    `</details>`
  ].join('\n');
}

function ticketFallbackText(ticket, state = 'unassigned', extra = {}) {
  const current = db.getTicketById.get(ticket.id) || ticket;
  const status = state === 'closed'
    ? '✅ Закрыт'
    : state === 'assigned'
      ? `🔵 В работе${extra.operatorName ? ` · ${extra.operatorName}` : ''}`
      : '🔔 Ждёт оператора';
  const source = current.source === 'telegram'
    ? `Telegram · ID ${current.telegram_customer_id || '—'}${current.telegram_customer_username ? ` · @${current.telegram_customer_username}` : ''}`
    : 'Сайт';
  return [
    status,
    `${current.user_name || 'Клиент'} · ${shortId(current)}`,
    state === 'assigned' && extra.operatorName
      ? `Оператор: ${extra.operatorName}`
      : 'Оператор: не назначен',
    `Создан: ${current.created_at || '—'}`,
    `Канал: ${source}`,
    `ID: ${current.id}`
  ].join('\n');
}

function transcriptClock(value) {
  const date = parseDatabaseTime(value);
  if (Number.isNaN(date.getTime())) return '—';
  return formatTranscriptDate(date, { hour: '2-digit', minute: '2-digit' });
}

function transcriptDateTime(value) {
  const date = parseDatabaseTime(value);
  if (Number.isNaN(date.getTime())) return '—';
  return formatTranscriptDate(date, {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
  });
}

function formatTranscriptDate(date, options) {
  const timeZone = String(cfg().timezone || 'Europe/Moscow');
  try {
    return new Intl.DateTimeFormat('ru-RU', { ...options, timeZone }).format(date);
  } catch {
    return new Intl.DateTimeFormat('ru-RU', { ...options, timeZone: 'Europe/Moscow' }).format(date);
  }
}

function richMarkdownStyle(text, style) {
  if (!text) return '';
  if (style === 'bold') return `**${text}**`;
  if (style === 'italic' || style === 'muted') return `_${text}_`;
  if (style === 'code') return `\`${text}\``;
  return text;
}

function richTextStyle(text,style){
  const type={bold:'bold',italic:'italic',muted:'italic',code:'code'}[style];
  return type?{type,text}:text;
}
function nativeHeading(text,size,style){
  const styled=richTextStyle(text,style),level={large:1,medium:2,small:3}[size];
  return level?heading(styled,level):paragraph(styled);
}

function richHeading(text, size, style) {
  const styled = richMarkdownStyle(text, style);
  const prefix = size === 'large' ? '# ' : size === 'medium' ? '## ' : size === 'small' ? '### ' : '';
  return `${prefix}${styled}`;
}

function quoteMarkdown(text) {
  return text.split('\n').map(line => `> ${line}`).join('\n');
}

function transcriptAttachmentLabel(message) {
  if (message.message_type === 'image') return '🖼 Изображение';
  if (message.message_type === 'video') return '🎬 Видео';
  if (message.message_type === 'audio') return '🎤 Аудио';
  return `📎 ${message.file_name || 'Файл'}`;
}

function transcriptMessageTime(value) {
  const date = parseDatabaseTime(value);
  return Number.isNaN(date.getTime()) ? NaN : date.getTime();
}

function transcriptEntriesMarkdown(entries, separator, groupSeparator, field) {
  return entries.reduce((result, entry, index) => {
    if (!index) return entry[field];
    return `${result}${entry.grouped ? groupSeparator : separator}${entry[field]}`;
  }, '');
}

function ticketTranscriptModel(ticket) {
  const settings = cfg();
  const sourceMessages = db.getMessagesRecent.all(ticket.id, 30)
    .filter(message => message.sender !== 'system' && !Number(message.is_auto));
  let visibleMessages = sourceMessages.slice(-settings.telegramRichTranscriptMaxMessages);
  if (settings.telegramRichTranscriptOrder === 'newest_first') visibleMessages = [...visibleMessages].reverse();
  const groupWindowMs = settings.telegramRichTranscriptGroupWindowMinutes * 60 * 1000;
  const entries = visibleMessages.map((message, index) => {
    const previous = visibleMessages[index - 1];
    const grouped = settings.telegramRichTranscriptAuthorMode === 'grouped' &&
      !!previous &&
      previous.sender === message.sender &&
      String(previous.sender_name || '') === String(message.sender_name || '') &&
      Math.abs(transcriptMessageTime(message.created_at) - transcriptMessageTime(previous.created_at)) <= groupWindowMs;
    const senderName = message.sender === 'user'
      ? ticket.user_name || 'Клиент'
      : message.sender_name || settings.supportName;
    const sender = formatTemplate(
      message.sender === 'user'
        ? settings.telegramRichTranscriptUserLabel
        : settings.telegramRichTranscriptOperatorLabel,
      { name: senderName, role: message.sender === 'user' ? 'Клиент' : 'Оператор' }
    );
    const content = String(message.content || '').trim();
    const body = [
      content ? content.slice(0, settings.telegramRichTranscriptMessageMaxChars) : '',
      message.file_url && settings.telegramRichTranscriptShowMediaLabel
        ? transcriptAttachmentLabel(message)
        : ''
    ].filter(Boolean).join('\n');
    const timestamp = settings.telegramRichTranscriptTimestampFormat === 'date_time'
      ? transcriptDateTime(message.created_at)
      : transcriptClock(message.created_at);
    const bodyMarkdown = markdownEscape(body || 'Сообщение');
    const authorAllowed = settings.telegramRichTranscriptShowAuthor &&
      settings.telegramRichTranscriptAuthorMode !== 'hidden';
    const timeAllowed = settings.telegramRichTranscriptShowTime;
    const buildEntry = (showAuthor, showTime) => {
      const markdownHeader = [
        showAuthor
          ? richMarkdownStyle(markdownEscape(sender), settings.telegramRichTranscriptMessageHeaderStyle)
          : '',
        showTime ? `_${timestamp}_` : ''
      ].filter(Boolean).join(' · ');
      const fallbackHeader = [
        showAuthor ? sender : '',
        showTime ? timestamp : ''
      ].filter(Boolean).join(' · ');
      const normalMarkdown = [markdownHeader, bodyMarkdown].filter(Boolean).join('\n');
      const normalFallback = [fallbackHeader, body || 'Сообщение'].filter(Boolean).join('\n');
      const compactMarkdown = [markdownHeader, bodyMarkdown].filter(Boolean).join(markdownHeader ? ' — ' : '');
      const compactFallback = [fallbackHeader, body || 'Сообщение'].filter(Boolean).join(fallbackHeader ? ' — ' : '');
      const sizedMarkdown = settings.telegramRichTranscriptMessageSize === 'large'
        ? [markdownHeader, richHeading(bodyMarkdown, 'small', 'plain')].filter(Boolean).join('\n')
        : normalMarkdown;
      const header=[...(showAuthor?[richTextStyle(sender,settings.telegramRichTranscriptMessageHeaderStyle)]:[]),...(showTime?[...(showAuthor?[' · ']:[]),{type:'italic',text:timestamp}]:[])];
      const nativeBody=settings.telegramRichTranscriptMessageSize==='large'?heading(body||'Сообщение',3):paragraph(body||'Сообщение');
      let blocks=[...(header.length?[paragraph(header)]:[]),nativeBody];
      if(settings.telegramRichTranscriptMessageLayout==='compact')blocks=[paragraph([...header,...(header.length?[' — ']:[]),body||'Сообщение'])];
      if(settings.telegramRichTranscriptMessageLayout==='quote')blocks=[{type:'blockquote',blocks}];
      return {
        blocks,
        markdown: settings.telegramRichTranscriptMessageLayout === 'compact'
          ? compactMarkdown
          : settings.telegramRichTranscriptMessageLayout === 'quote'
            ? quoteMarkdown(sizedMarkdown)
            : sizedMarkdown,
        fallback: settings.telegramRichTranscriptMessageLayout === 'compact'
          ? compactFallback
          : normalFallback
      };
    };
    const entry = buildEntry(
      authorAllowed && !grouped,
      timeAllowed && (!grouped || settings.telegramRichTranscriptGroupContinuation === 'time')
    );
    const standalone = buildEntry(authorAllowed, timeAllowed);
    return {
      grouped,
      markdown: entry.markdown,
      fallback: entry.fallback,
      standaloneMarkdown: standalone.markdown,
      standaloneFallback: standalone.fallback,
      blocks:entry.blocks,standaloneBlocks:standalone.blocks
    };
  });
  const selectedSeparator = settings.telegramRichTranscriptSeparator === 'dots'
    ? '\n\n· · ·\n\n'
    : settings.telegramRichTranscriptSeparator === 'line'
      ? '\n\n───\n\n'
      : '\n\n';
  const separator = settings.telegramRichTranscriptDensity === 'compact'
    ? '\n'
    : settings.telegramRichTranscriptDensity === 'airy'
      ? `${selectedSeparator}\n`
      : selectedSeparator;
  const groupSeparator = settings.telegramRichTranscriptGroupSpacing === 'inherit'
    ? separator
    : '\n';
  const maxLength = 3400;
  while (entries.length > 1 && transcriptEntriesMarkdown(entries, separator, groupSeparator, 'markdown').length > maxLength) {
    entries.shift();
    if (entries[0]?.grouped) {
      entries[0].grouped = false;
      entries[0].markdown = entries[0].standaloneMarkdown;
      entries[0].fallback = entries[0].standaloneFallback;
      entries[0].blocks = entries[0].standaloneBlocks;
    }
  }
  const omitted = sourceMessages.length - entries.length;
  const state = ticket.status === 'closed' ? '✅ закрыт' : '🔵 открыт';
  const templateValues = {
    name: ticket.user_name || 'Клиент',
    shortId: shortId(ticket),
    status: state,
    total: sourceMessages.length,
    shown: entries.length,
    hidden: omitted
  };
  const title = formatTemplate(settings.telegramRichTranscriptTitle, templateValues);
  const subtitle = formatTemplate(settings.telegramRichTranscriptSubtitle, templateValues);
  const footer = formatTemplate(settings.telegramRichTranscriptFooter, templateValues);
  const markdown = [
    settings.telegramRichTranscriptShowHeader
      ? richHeading(markdownEscape(title), settings.telegramRichTranscriptTitleSize, settings.telegramRichTranscriptTitleStyle)
      : '',
    settings.telegramRichTranscriptShowSubtitle && subtitle
      ? richMarkdownStyle(markdownEscape(subtitle), settings.telegramRichTranscriptSubtitleStyle)
      : '',
    settings.telegramRichTranscriptShowOmittedNotice && omitted > 0 ? `_Показаны последние ${entries.length} сообщений._` : '',
    entries.length ? transcriptEntriesMarkdown(entries, separator, groupSeparator, 'markdown') : `_${markdownEscape(settings.telegramRichTranscriptEmptyText)}_`,
    footer ? richMarkdownStyle(markdownEscape(footer), 'muted') : ''
  ].filter(Boolean).join('\n\n');
  const fallback = [
    settings.telegramRichTranscriptShowHeader ? title : '',
    settings.telegramRichTranscriptShowSubtitle ? subtitle : '',
    settings.telegramRichTranscriptShowOmittedNotice && omitted > 0 ? `Показаны последние ${entries.length} сообщений.` : '',
    entries.length ? transcriptEntriesMarkdown(entries, separator, groupSeparator, 'fallback') : settings.telegramRichTranscriptEmptyText,
    footer
  ].filter(Boolean).join('\n\n');
  const blocks=[
    ...(settings.telegramRichTranscriptShowHeader?[nativeHeading(title,settings.telegramRichTranscriptTitleSize,settings.telegramRichTranscriptTitleStyle)]:[]),
    ...(settings.telegramRichTranscriptShowSubtitle&&subtitle?[paragraph(richTextStyle(subtitle,settings.telegramRichTranscriptSubtitleStyle))]:[]),
    ...(omitted>0&&settings.telegramRichTranscriptShowOmittedNotice?[paragraph(`Показаны последние ${entries.length} сообщений`)]:[]),
    ...(entries.length?entries.flatMap((e,index)=>[...(index&&!e.grouped&&settings.telegramRichTranscriptSeparator==='line'?[divider()]:index&&!e.grouped&&settings.telegramRichTranscriptSeparator==='dots'?[paragraph('· · ·')]:[]),...e.blocks]):[paragraph(settings.telegramRichTranscriptEmptyText)]),
    ...(footer?[{type:'footer',text:footer}]:[])
  ];
  return {markdown,fallback,rich:{blocks}};
}

async function publishTicketTranscript(ticket, thread) {
  if(SINGLE_DIALOG)return supportDialogs.sync(ticket,thread.operator_id);
  const key = `${ticket.id}:${thread.operator_id}`;
  const queued = transcriptUpdates.get(key);
  if (queued) {
    queued.ticket = ticket;
    queued.thread = thread;
    queued.dirty = true;
    return queued.promise;
  }

  const state = { ticket, thread, dirty: false, promise: null };
  state.promise = (async () => {
    let result = null;
    do {
      state.dirty = false;
      const fresh = db.getTicketById.get(state.ticket.id) || state.ticket;
      const activeThread = db.getTelegramThreadForTicketOperator.get(
        fresh.id,
        state.thread.operator_id
      ) || state.thread;
      const model = ticketTranscriptModel(fresh);
      const rootMessageId = Number(activeThread.root_message_id || 0);
      if (rootMessageId) {
        const updated = await editRichOrDisable(
          activeThread.chat_id,
          rootMessageId,
          model.markdown,
          ticketKeyboard(fresh, fresh.status === 'closed' ? 'closed' : 'open'),
          model.fallback
        );
        if (updated) {
          result = { message_id: rootMessageId };
          continue;
        }
        const removed = await deleteTelegramMessage(activeThread.chat_id, rootMessageId);
        if (!removed) throw new Error('Unable to update ticket transcript');
      }
      await showRichTranscriptEntryEffect(activeThread, model);
      const sent = await sendRichOrText(
        activeThread.chat_id,
        model.markdown,
        {
          message_thread_id: activeThread.thread_id,
          reply_markup: ticketKeyboard(fresh, fresh.status === 'closed' ? 'closed' : 'open')
        },
        model.fallback
      );
      if (!sent?.message_id) throw new Error('Telegram did not confirm transcript delivery');
      db.setTelegramThreadRoot.run(sent.message_id, fresh.id, activeThread.operator_id);
      activeThread.root_message_id = sent.message_id;
      result = sent;
    } while (state.dirty);
    return result;
  })();
  transcriptUpdates.set(key, state);
  try {
    return await state.promise;
  } finally {
    if (transcriptUpdates.get(key) === state) transcriptUpdates.delete(key);
  }
}

function nextRichDraftId() {
  richDraftId = richDraftId >= 0x7ffffffe ? 1 : richDraftId + 1;
  return richDraftId;
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function showRichTranscriptEntryEffect(thread, model) {
  const settings = cfg();
  if (
    settings.telegramRichTranscriptEntryEffect !== 'draft' ||
    !richMessagesAvailable ||
    !richDraftsAvailable ||
    typeof bot?.sendRichMessageDraft !== 'function'
  ) return;
  const options = thread.thread_id ? { message_thread_id: thread.thread_id } : {};
  const draftId = nextRichDraftId();
  try {
    await bot.sendRichMessageDraft(
      thread.chat_id,
      draftId,
      { markdown: `<tg-thinking>${settings.telegramRichTranscriptEntryEffectText}</tg-thinking>` },
      options
    );
    if (settings.telegramRichTranscriptEntryEffectDelayMs) {
      await wait(settings.telegramRichTranscriptEntryEffectDelayMs);
    }
    await bot.sendRichMessageDraft(thread.chat_id, draftId, { markdown: model.markdown }, options);
  } catch (error) {
    // Drafts are available only in Telegram clients/chats that support Rich
    // streaming. A final Rich message is still sent immediately below.
    richDraftsAvailable = false;
    console.warn('[TG private] Rich draft effect unavailable:', tgError(error));
  }
}

async function refreshOpenTicketTranscripts(limit = 30) {
  if (!tgEnabled() || !bot) return 0;
  if(SINGLE_DIALOG&&sharedTickets())return reconcileOperatorAccess();
  const tickets = db.getAllOpenTickets.all().slice(0, Math.max(1, Math.min(100, Number(limit) || 30)));
  let refreshed = 0;
  for (const ticket of tickets) {
    if (!ticket.assigned_operator_id) continue;
    const thread = SINGLE_DIALOG?{operator_id:ticket.assigned_operator_id}:db.getTelegramThreadForTicketOperator.get(ticket.id, ticket.assigned_operator_id);
    if (!thread) continue;
    try {
      await publishTicketTranscript(ticket, thread);
      refreshed++;
    } catch (error) {
      // A normal message delivery will retry the transcript update. Do not let one
      // unavailable operator chat stop the rest of the settings refresh.
      console.warn('[TG private] transcript settings refresh:', tgError(error));
    }
  }
  return refreshed;
}

async function moveTicketTranscriptBelowMedia(ticket, thread) {
  if(SINGLE_DIALOG)return false;
  const rootMessageId = Number(thread.root_message_id || 0);
  if (!rootMessageId) return false;
  const removed = await deleteTelegramMessage(thread.chat_id, rootMessageId);
  if (!removed) return false;
  db.setTelegramThreadRoot.run(null, ticket.id, thread.operator_id);
  thread.root_message_id = null;
  return true;
}

function rejectedRichBlocks(error) {
  return Number(error?.response?.body?.error_code)===400&&/rich|block|button|parse|unsupported/i.test(tgError(error));
}

async function sendRichOrText(chatId, markdown, options, fallbackText) {
  if (!tgEnabled()) return null;
  const native=typeof markdown==='object'&&!!markdown?.blocks;
  if (richMessagesAvailable && (!native||richBlocksAvailable) && typeof bot.sendRichMessage === 'function') {
    try {
      return await bot.sendRichMessage(chatId,native?markdown:{markdown},native?{...options,reply_markup:{inline_keyboard:[]}}:options);
    } catch (error) {
      const description = tgError(error).toLowerCase();
      if(native&&rejectedRichBlocks(error)){richBlocksAvailable=false;return bot.sendMessage(chatId,fallbackText,options);}
      if(native&&(!error?.response?.body||isTransientTelegramNetworkError(error)))throw error;
      if (description.includes('method not found') || description.includes('rich')) {
        richMessagesAvailable = false;
        console.warn('[TG private] Rich message unavailable, using text fallback:', tgError(error));
      } else {
        // A transport failure is not evidence that Rich messages are unsupported.
        // Let the caller's durable retry path retry the same message instead of
        // immediately sending a different fallback message.
        throw error;
      }
    }
  }
  return bot.sendMessage(chatId, fallbackText, options);
}

async function editRichOrDisable(chatId, messageId, markdown, replyMarkup, fallbackText) {
  const native=typeof markdown==='object'&&!!markdown?.blocks;
  try {
    if (richMessagesAvailable&&(!native||richBlocksAvailable)) {
      return await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        rich_message:native?markdown:{markdown},
        reply_markup:native?{inline_keyboard:[]}:replyMarkup
      });
    }
    return await bot.editMessageText(fallbackText, {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: replyMarkup
    });
  } catch (error) {
    if (tgError(error).toLowerCase().includes('message is not modified')) return true;
    if(/message to edit not found|message_id_invalid|message identifier is not specified|message (?:can't|cannot) be edited/i.test(tgError(error)))return null;
    if(native&&rejectedRichBlocks(error)){
      richBlocksAvailable=false;
      return bot.editMessageText(fallbackText,{chat_id:chatId,message_id:messageId,reply_markup:replyMarkup});
    }
    if(native&&(!error?.response?.body||isTransientTelegramNetworkError(error)))throw error;
    try {
      await bot.editMessageReplyMarkup(replyMarkup, { chat_id: chatId, message_id: messageId });
    } catch {}
    console.warn('[TG private] Notification edit:', tgError(error));
    return null;
  }
}

async function operationalAlert(key, text, details = '') {
  const settings = loadSettings();
  if (!settings.operationalAlertsEnabled) return;
  const now = Date.now();
  const cooldownMs = Number(settings.operationalAlertCooldownMinutes || 15) * 60 * 1000;
  if (now - (alertTimes.get(key) || 0) < cooldownMs) return;
  alertTimes.set(key, now);
  console.error(`[Monitor] ${text}`, details);
  io?.to('admin').emit('operational_alert', {
    key,
    message: text,
    details,
    createdAt: new Date().toISOString()
  });
  if (!bot) return;
  const operators = db.getActiveTelegramOperators.all()
    .filter(operator => isAuthorized(operator.telegram_user_id));
  await Promise.allSettled(operators.map(operator => bot.sendMessage(
    operator.telegram_user_id,
    `🚨 <b>Контроль доставки чата</b>\n${htmlEscape(text)}${details ? `\n<code>${htmlEscape(details).slice(0, 1500)}</code>` : ''}`,
    { parse_mode: 'HTML' }
  )));
}

function init(socketIo, hooks = {}) {
  shuttingDown = false;
  io = socketIo;
  lifecycle = hooks || {};
  if (!TOKEN) {
    console.warn('[TG private] TELEGRAM_BOT_TOKEN not set — disabled');
    return null;
  }
  if (!ADMIN_IDS.size) {
    console.warn('[TG private] TELEGRAM_ADMIN_IDS not set — customer channel only');
  }
  pollingLease = createTelegramPollingLease({
    database: db,
    logPrefix: '[TG private]',
    onAcquired: startBot,
    onLost: stopBot
  });
  pollingLease.start();
  deliveryTimer = backgroundTimer(setInterval(processDeliveryQueue, 15 * 1000));
  livePanelsTimer=backgroundTimer(setInterval(refreshOperatorPanels,15000));
  incomingRetryTimer = backgroundTimer(setInterval(processIncomingRetryQueue, 15 * 1000));
  scheduleDeliveryQueue(1000);
  backgroundTimer(setTimeout(processIncomingRetryQueue, 1000));
  backgroundTimer(setInterval(reconcileUnassignedTickets, 60 * 1000));
  backgroundTimer(setTimeout(reconcileUnassignedTickets, 10000));
  reminderTimer = backgroundTimer(setInterval(processUnansweredReminders, 30 * 1000));
  backgroundTimer(setTimeout(processUnansweredReminders, 20000));
  backgroundTimer(setInterval(cleanupOldTopics, 60 * 60 * 1000));
  backgroundTimer(setTimeout(cleanupOldTopics, 15000));
  return bot;
}

function configureLongPollRequestTimeout(instance) {
  if (typeof instance._request !== 'function') return;
  const request = instance._request.bind(instance);
  instance._request = (method, options = {}) => request(
    method,
    method === 'getUpdates'
      ? { ...options, timeoutMs: TELEGRAM_POLL_REQUEST_TIMEOUT_MS }
      : method === 'getFile'
        ? { ...options, timeoutMs: TELEGRAM_FILE_API_TIMEOUT_MS }
      : options
  );
}

async function startBot() {
  if (bot) return bot;
  console.log('[TG private] Starting...');
  let instance = null;
  try {
    instance = new TelegramBot(TOKEN, {
      request: {
        // Native HTTP timeout aborts the request itself. The failed item is then
        // persisted back into the delivery queue, instead of holding it forever.
        timeoutMs: TELEGRAM_API_TIMEOUT_MS
      },
      polling: {
        interval: POLLING_INTERVAL_MS,
        autoStart: false,
        params: {
          timeout: TELEGRAM_LONG_POLL_TIMEOUT_SECONDS,
          allowed_updates: ['message', 'guest_message', 'callback_query', 'message_reaction', 'message_reaction_count']
        }
      }
    });
    configureLongPollRequestTimeout(instance);
    chatCleanup.attach(instance);
    bot = instance;
    instance.on('polling_error', error => {
      if (instance !== bot) return;
      connected = false;
      if (isPollingConflict(error)) {
        reportPollingConflict(error);
        return;
      }
      const notify = recordPollingError(error);
      console.error(
        `[TG private] Polling (${pollingStats.consecutiveErrors}/${POLLING_ALERT_AFTER_ERRORS}):`,
        tgError(error)
      );
      if (notify) {
        operationalAlert('telegram-polling', 'Потеряно соединение с Telegram', tgError(error)).catch(() => {});
      }
    });
    instance.on('error', error => {
      if (instance !== bot) return;
      console.error('[TG private] Error:', tgError(error));
    });
    instance.on('guest_message', msg => { try { videoRouter.route({guest_message:msg},botUsername); } catch(error) { console.error('[TG private] video inbox unavailable'); } });
    instance.on('message', msg => {
      try { if(!supportReplyTarget(msg)&&videoRouter.route({message:msg},botUsername))return; } catch(error) { console.error('[TG private] video inbox unavailable'); return; }
      if(msg.chat?.type==='private') chatCleanup.track(msg.chat.id,msg);
      return queueIncomingMessage(msg).catch(error => {
        console.error('[TG private] message handling:', tgError(error));
        operationalAlert(
          'telegram-message-handling',
          'Не удалось обработать сообщение Telegram',
          tgError(error)
        ).catch(() => {});
      });
    });
    instance.on('callback_query', query => { resetPollingErrors(); return handleCallbackQuery(query); });
    instance.on('message_reaction', update => { resetPollingErrors(); return handleMessageReaction(update); });
    instance.on('message_reaction_count', update => { resetPollingErrors(); return handleMessageReactionCount(update); });
    if (webhookUrl) {
      if (!webhookInbox) webhookInbox = new WebhookInbox({
        dir: require('path').join(require('path').dirname(process.env.DB_PATH || require('path').join(__dirname,'../data/support.db')), 'telegram-inbox', require('crypto').createHash('sha256').update(TOKEN).digest('hex').slice(0,16)),
        secret: process.env.TELEGRAM_WEBHOOK_SECRET,
        ready: () => !!bot && !!pollingLease?.isOwner(),
        partition: update => (isVideoUpdate(update,botUsername)?'video:':'support:')+String((update.guest_message||update.message||update.callback_query?.message)?.chat?.id||'other'),
        handle: async update => {
          if(!(update.message&&supportReplyTarget(update.message))&&videoRouter.route(update,botUsername))return;
          if(!tgEnabled())throw Error('Support processing disabled');
          if (update.message) {
            if(update.message.chat?.type==='private')chatCleanup.track(update.message.chat.id,update.message);
            queueIncomingMessage(update.message).catch(()=>{}); // SQLite queue owns retries after synchronous persistence.
          }
          else if (update.callback_query) await handleCallbackQuery(update.callback_query);
          else if (update.message_reaction) await handleMessageReaction(update.message_reaction);
          else if (update.message_reaction_count) await handleMessageReactionCount(update.message_reaction_count);
        }
      });
      await registerWebhook((method, body) => method === 'setWebhook' ? instance.setWebhook(body.url, body) : instance.getWebhookInfo(), webhookUrl, process.env.TELEGRAM_WEBHOOK_SECRET,
        ['message','guest_message','callback_query','message_reaction','message_reaction_count']);
    } else {
      const hook = await instance.getWebhookInfo();
      if (hook.url) throw Error('Webhook is active; explicitly remove it before enabling polling');
      await instance.startPolling();
    }
    await configureBot(instance);
    return instance;
  } catch (error) {
    if (bot === instance) bot = null;
    await instance?.stopPolling?.({ cancel: true, reason: 'Polling startup failed' }).catch(() => {});
    console.error('[TG private] Failed to start:', tgError(error));
    throw error;
  }
}

async function stopBot(reason = 'lease-lost') {
  const previous = bot;
  bot = null;
  connected = false;
  if (previous) {
    await previous.stopPolling({ cancel: true, reason }).catch(() => {});
  }
}

async function configureBot(instance = bot) {
  if (!instance) return;
  const me = await instance.getMe();
  if (instance !== bot) return;
  connected = true;
  resetPollingErrors();
  botUsername = me.username || '';
  threadedModeEnabled = !!me.has_topics_enabled;
  const customerCommands = [
    { command: 'start', description: 'Создать тикет' },
    { command: 'new', description: 'Создать новый тикет' },
    { command: 'status', description: 'Статус тикета' },
    { command: 'close', description: 'Закрыть тикет' }
  ];
  const operatorCommands = [
    { command: 'start', description: 'Открыть операторскую консоль' },
    { command: 'queue', description: 'Открыть панель оператора' },
    { command: 'waiting', description: 'Новые тикеты' },
    { command: 'open', description: 'Мои открытые тикеты' },
    { command: 'closed', description: 'Мои закрытые тикеты' },
    { command: 'system', description: 'Система и настройки' },
    { command: 'admin', description: 'Открыть админку' },
    { command: 'close', description: 'Закрыть текущий тикет' }
  ];
  await instance.setMyCommands(customerCommands).catch(() => {});
  for (const operatorId of ADMIN_IDS) {
    await instance.setMyCommands(operatorCommands, {
      scope: { type: 'chat', chat_id: operatorId }
    }).catch(() => {});
  }
  const webAppUrl = adminWebAppUrl();
  await instance.setChatMenuButton({
    menu_button: { type: 'commands' }
  }).catch(() => {});
  if (webAppUrl) {
    for (const operatorId of ADMIN_IDS) {
      await instance.setChatMenuButton({
        chat_id: operatorId,
        menu_button: { type: 'web_app', text: 'Админка', web_app: { url: webAppUrl } }
      }).catch(() => {});
    }
  }
  console.log(`[TG private] Connected as @${botUsername || 'bot'}; threaded=${threadedModeEnabled}`);
  for(const operator of db.getActiveTelegramOperators.all()) {
    if(!isAuthorized(operator.telegram_user_id))continue;
    const panel=db.getTelegramOperatorDashboard.get(operator.telegram_user_id);
    if(panel?.dashboard_message_id){const selected=livePanels.get(operator.telegram_user_id);if(!selected||selected.pause_until<=Date.now())await updateOperatorDashboard(operator,panelModelFor(operator,selected?.view,selected?.page)).catch(()=>{});}
  }
  if(sharedTickets())await reconcileOperatorAccess();
}

function registerOperator(from) {
  if (!isAuthorized(from?.id)) return null;
  db.upsertTelegramOperator.run(
    String(from.id),
    operatorName(from),
    from.username || null
  );
  return db.getTelegramOperator.get(String(from.id));
}

async function sendDashboard(operator,options={}) {
  return updateOperatorDashboard(operator, dashboardModel(operator),options);
}

async function sendTicketList(operator, view, page = 0) {
  return updateOperatorDashboard(operator, ticketListModel(operator, view, page));
}

async function handleStart(msg) {
  if (!isAuthorized(msg.from?.id)) {
    await bot.sendMessage(msg.chat.id, '⛔ У вас нет доступа к операторской консоли.').catch(() => {});
    return;
  }
  const operator = registerOperator(msg.from);
  await sendDashboard(operator,{forceNew:true});
  await deleteTelegramMessage(msg.chat.id, msg.message_id);
  await reconcileOperator(operator);
}

function customerKeyboard(ticket) {
  const settings = cfg();
  const rows = [];
  if (ticket?.status === 'open') {
    rows.push([{
      text: settings.telegramCustomerCloseButtonText,
      callback_data: 'customer:close:'+ticket.id
    }]);
  } else {
    rows.push([{
      text: settings.telegramCustomerNewButtonText,
      callback_data: 'customer:new'
    }]);
  }
  return { inline_keyboard: rows };
}

function customerControlModel(ticket, reason = '', { showClosePrompt = false } = {}) {
  const settings = cfg();
  const values = {
    name: ticket.user_name || 'Клиент',
    shortId: shortId(ticket),
    id: ticket.id,
    reason
  };
  if (ticket.status === 'closed') {
    const body = formatTemplate(settings.telegramCustomerClosedText, values);
    const reasonLine = reason && !settings.telegramCustomerClosedText.includes('{reason}')
      ? `\n\n**Причина:** ${reason}`
      : '';
    const fallbackReason = reason && !settings.telegramCustomerClosedText.includes('{reason}')
      ? `\n\nПричина: ${reason}`
      : '';
    return {
      markdown: [
        `## ✅ Тикет #${markdownEscape(shortId(ticket))} закрыт`,
        '',
        `${body}${reasonLine}`
      ].join('\n'),
      fallback: [`✅ Тикет #${shortId(ticket)} закрыт`, '', `${body}${fallbackReason}`].join('\n')
    };
  }
  if (showClosePrompt) {
    const prompt = customerClosePromptText(ticket, reason);
    return richPanel({blocks:[heading('Всё решено?',3),...prompt.split('\n\n').map(paragraph)],rows:[[
      {text:settings.telegramCustomerCloseButtonText,callback_data:'customer:close:'+ticket.id},
      {text:'Продолжить',callback_data:'customer:continue:'+ticket.id}
    ]],markdown:prompt,fallback:prompt});
  }
  const body = formatTemplate(settings.telegramCustomerNewTicketText, values);
  return {
    markdown: [
      `## 🎫 Тикет #${markdownEscape(shortId(ticket))} создан`,
      '',
      body,
      '',
      `**Статус:** открыт`
    ].join('\n'),
    fallback: [
      `🎫 Тикет #${shortId(ticket)} создан`,
      '',
      body,
      '',
      'Статус: открыт'
    ].join('\n')
  };
}

function customerClosePromptText(ticket, reason = '') {
  const settings = cfg();
  const values = {
    name: ticket.user_name || 'Клиент',
    shortId: shortId(ticket),
    id: ticket.id,
    reason
  };
  const configured = formatTemplate(settings.telegramCustomerClosePromptText, values);
  const body=/спасибо/i.test(configured)?configured:`Спасибо за обращение!\n\n${configured}`;
  const pending=closeRequests.pending(ticket.id);
  const minutes=pending?Math.max(0,Math.ceil((pending.deadline-Date.now())/60000)):5;
  const delay=minutes?`через ${minutes} мин.`:'в ближайшее время';
  const continuation=ticket.source==='telegram'?'нажмите «Продолжить» или отправьте сообщение':'отправьте сообщение в чат';
  const help=/продолж|помощ|напиш/i.test(body)?'':`\n\nЕсли нужна помощь, ${continuation}.`;
  return body+help+`\n\nЕсли вы больше ничего не напишете, обращение автоматически закроется ${pending?delay:'через 5 минут'}.`;
}

async function pinCustomerControl(chatId, messageId, { repin = false } = {}) {
  if (repin && typeof bot.unpinChatMessage === 'function') {
    await bot.unpinChatMessage(chatId, { message_id: messageId }).catch(() => {});
  }
  await bot.pinChatMessage(chatId, messageId, {
    disable_notification: !repin
  }).catch(error => {
    console.warn('[TG private] customer control pin:', tgError(error));
  });
}

async function deleteTelegramMessage(chatId, messageId, onPermanent = () => {}) {
  if (!messageId || typeof bot.deleteMessage !== 'function') return false;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await bot.deleteMessage(chatId, Number(messageId));
      return true;
    } catch (error) {
      const message = tgError(error).toLowerCase();
      if (message.includes('message to delete not found') ||
          message.includes('message_id_invalid')) {
        return true;
      }
      if (permanentDeletionError(message)) {
        onPermanent(tgError(error));
        return false;
      }
      if (attempt < 3) {
        await wait(150 * attempt);
        continue;
      }
      console.warn('[TG private] message cleanup:', tgError(error));
    }
  }
  return false;
}

async function clearTicketReminders(ticketId) {
  const reminders = db.getTelegramRemindersForTicket.all(ticketId);
  await Promise.allSettled(reminders.map(async reminder => {
    const removed = await deleteTelegramMessage(reminder.chat_id, reminder.message_id);
    if (removed) db.deleteTelegramReminder.run(ticketId, reminder.operator_id);
    return removed;
  }));
}

async function replaceTicketReminder(ticket, operator, text, replyMarkup) {
  const operatorId = String(operator.telegram_user_id);
  const previous = db.getTelegramReminder.get(ticket.id, operatorId);
  if (previous) {
    const removed = await deleteTelegramMessage(previous.chat_id, previous.message_id);
    if (removed) {
      db.deleteTelegramReminder.run(ticket.id, operatorId);
    } else {
      // If Telegram has temporarily refused deletion, update the existing
      // notice rather than creating another audible reminder.
      try {
        await bot.editMessageText(text, {
          chat_id: previous.chat_id,
          message_id: previous.message_id,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
          reply_markup: replyMarkup
        });
        return previous.message_id;
      } catch (error) {
        console.warn('[TG private] reminder replacement:', tgError(error));
        return null;
      }
    }
  }
  const sent = await bot.sendMessage(operatorId, text, {
    parse_mode: 'HTML',
    disable_notification: false,
    reply_markup: replyMarkup
  });
  if (!sent?.message_id) return null;
  db.saveTelegramReminder.run(ticket.id, operatorId, operatorId, Number(sent.message_id));
  return sent.message_id;
}

function isDisposableTelegramServiceMessage(msg) {
  return !!(
    msg?.pinned_message ||
    msg?.forum_topic_edited ||
    msg?.forum_topic_closed ||
    msg?.forum_topic_reopened ||
    msg?.general_forum_topic_hidden ||
    msg?.general_forum_topic_unhidden ||
    msg?.message_auto_delete_timer_changed
  );
}

async function handleTelegramServiceMessage(msg) {
  if (!isDisposableTelegramServiceMessage(msg)) return false;
  if (cfg().telegramDeleteRenameNotices) {
    await deleteTelegramMessage(msg.chat.id, msg.message_id);
  }
  return true;
}

function trackCustomerChatMessage(ticket, message) {
  if (!ticket?.id || !ticket.telegram_customer_chat_id || !message?.message_id) return;
  db.trackTelegramCustomerChatMessage.run(
    ticket.id,
    String(ticket.telegram_customer_chat_id),
    Number(message.message_id)
  );
}

async function sendCustomerRichNotice(ticket, markdown, fallback, options = {}) {
  const sent = await sendRichOrText(
    String(ticket.telegram_customer_chat_id),
    markdown,
    options,
    fallback
  );
  trackCustomerChatMessage(ticket, sent);
  return sent;
}

async function removeCustomerControl(ticket) {
  const fresh = db.getTicketById.get(ticket?.id) || ticket;
  const chatId = String(fresh?.telegram_customer_chat_id || '');
  const messageId = Number(fresh?.telegram_customer_control_message_id || 0);
  if (!chatId || !messageId) return;
  if (typeof bot.unpinChatMessage === 'function') {
    await bot.unpinChatMessage(chatId, { message_id: messageId }).catch(() => {});
  }
  await deleteTelegramMessage(chatId, messageId);
  db.clearTelegramCustomerControlMessage.run(fresh.id, messageId);
}

async function ensureCustomerControlMessage(ticket, {
  repin = false,
  forceNew = false,
  preserveExisting = false,
  reason = '',
  showClosePrompt = false,continued=false
} = {}) {
  const fresh = db.getTicketById.get(ticket?.id);
  if (!tgEnabled() || fresh?.source !== 'telegram' || !fresh.telegram_customer_chat_id) {
    return null;
  }
  if (customerControlMessages.has(fresh.id)) {
    return customerControlMessages.get(fresh.id);
  }
  const task = (async () => {
    const chatId = String(fresh.telegram_customer_chat_id);
    showClosePrompt=showClosePrompt||!!closeRequests.pending(fresh.id);
    const model = continued?richPanel({blocks:[heading('Продолжаем обращение'),paragraph(reason)],rows:customerKeyboard(fresh).inline_keyboard,fallback:reason}):customerControlModel(fresh, reason, { showClosePrompt });
    const replyMarkup = model.replyMarkup||customerKeyboard(fresh);
    let controlMessageId = Number(fresh.telegram_customer_control_message_id || 0) || null;
    if (preserveExisting && controlMessageId) {
      await pinCustomerControl(chatId, controlMessageId, { repin });
      return controlMessageId;
    }
    if (forceNew && controlMessageId) {
      await removeCustomerControl(fresh);
      controlMessageId = null;
    }
    if (controlMessageId) {
      const edited = await editRichOrDisable(
        chatId,
        controlMessageId,
        model.rich||model.markdown,
        replyMarkup,
        model.fallback
      );
      if (!edited) {
        db.clearTelegramCustomerControlMessage.run(fresh.id, controlMessageId);
        controlMessageId = null;
      }
    }
    if (!controlMessageId) {
      const sent = await sendRichOrText(
        chatId,
        model.rich||model.markdown,
        { reply_markup: replyMarkup, disable_notification: false },
        model.fallback
      );
      if (!sent?.message_id) throw new Error('Telegram did not confirm ticket control message');
      controlMessageId = sent.message_id;
      db.setTelegramCustomerControlMessage.run(controlMessageId, fresh.id);
    }
    await pinCustomerControl(chatId, controlMessageId, { repin });
    return controlMessageId;
  })().finally(() => customerControlMessages.delete(fresh.id));
  customerControlMessages.set(fresh.id, task);
  return task;
}

async function clearCustomerTicketChat(ticket, { extraMessageIds = [] } = {}) {
  const fresh = db.getTicketById.get(ticket?.id) || ticket;
  if (fresh?.source !== 'telegram' || !fresh.telegram_customer_chat_id) return;
  const chatId = String(fresh.telegram_customer_chat_id);
  const ids = new Set(extraMessageIds.map(Number).filter(Boolean));
  const controlMessageId = Number(fresh.telegram_customer_control_message_id || 0);
  if (controlMessageId) ids.add(controlMessageId);
  for (const message of db.getMessages.all(fresh.id)) {
    if (message.telegram_source_message_id) ids.add(Number(message.telegram_source_message_id));
    if (message.telegram_customer_message_id) ids.add(Number(message.telegram_customer_message_id));
  }
  for (const message of db.getTelegramCustomerChatMessages.all(fresh.id)) {
    if (message.message_id) ids.add(Number(message.message_id));
  }
  if (controlMessageId && typeof bot.unpinChatMessage === 'function') {
    await bot.unpinChatMessage(chatId, { message_id: controlMessageId }).catch(() => {});
  }
  const orderedIds = [...ids].sort((a, b) => b - a);
  const failed = [];
  for (let index = 0; index < orderedIds.length; index += 10) {
    const batch = orderedIds.slice(index, index + 10);
    const results = await Promise.all(batch.map(messageId =>
      deleteTelegramMessage(chatId, messageId)
    ));
    results.forEach((ok, resultIndex) => {
      if (!ok) failed.push(batch[resultIndex]);
    });
  }
  if (controlMessageId) {
    db.clearTelegramCustomerControlMessage.run(fresh.id, controlMessageId);
  }
  db.clearTelegramCustomerChatMessages.run(fresh.id);
  if (failed.length) {
    const details = `Не удалены сообщения: ${failed.join(', ')}`;
    for (const messageId of failed) {
      db.enqueueTelegramCustomerCleanup.run(
        chatId,
        messageId,
        fresh.id,
        details.slice(0, 1000)
      );
    }
    scheduleDeliveryQueue(5 * 1000);
    deliveryStats.lastError = `Очистка чата ${shortId(fresh)}: ${details}`;
    console.warn(`[TG private] Не удалось полностью очистить чат тикета ${shortId(fresh)}. ${details}`);
    io?.to('admin').emit('operational_alert', {
      key: `tg-customer-cleanup-${fresh.id}`,
      message: `Не удалось полностью очистить чат тикета ${shortId(fresh)}`,
      details,
      createdAt: new Date().toISOString()
    });
  }
}

async function showClosedCustomerLauncher(ticket, reason, options = {}) {
  const fresh = db.getTicketById.get(ticket?.id) || ticket;
  if (fresh?.source !== 'telegram' || !fresh.telegram_customer_chat_id) return null;
  closingCustomerTickets.add(fresh.id);
  try {
    await customerControlMessages.get(fresh.id)?.catch(() => {});
    if(!validClosure.get(fresh.id))return 'superseded';
    await clearCustomerTicketChat(fresh, options);
    if(!validClosure.get(fresh.id))return 'superseded';
    const sent=await ensureCustomerControlMessage(fresh, {
      forceNew: true,
      repin: true,
      reason
    });
    if(!validClosure.get(fresh.id)){
      if(sent){
        await deleteTelegramMessage(fresh.telegram_customer_chat_id,sent);
        db.clearTelegramCustomerControlMessage.run(fresh.id,sent);
      }
      return 'superseded';
    }
    return sent;
  } finally {
    closingCustomerTickets.delete(fresh.id);
  }
}

async function sendCustomerControl(ticket, options = {}) {
  return ensureCustomerControlMessage(ticket, {
    ...options,
    forceNew: true,
    repin: true,
    showClosePrompt: true
  });
}

async function recordCustomerClosePrompt(ticket, content) {
  const id = uuidv4();
  const createdAt = new Date().toISOString();
  db.saveMessage.run(
    id,
    ticket.id,
    'system',
    cfg().supportName,
    content,
    'close_prompt',
    null,
    null,
    null,
    null,
    null
  );
  db.markSupportRead.run(ticket.id);
  reminderFailureCounts.delete(ticket.id);
  lifecycle.cancelOperatorWait?.(ticket.id);
  await clearTicketReminders(ticket.id).catch(error => {
    console.warn('[TG private] clear close-prompt reminders:', tgError(error));
  });
  const message = {
    id,
    ticket_id: ticket.id,
    sender: 'system',
    sender_name: cfg().supportName,
    content,
    message_type: 'close_prompt',
    file_url: null,
    file_name: null,
    file_mime: null,
    created_at: createdAt
  };
  io?.to(`ticket:${ticket.id}`).emit('message', message);
  io?.to('admin').emit('admin_new_message', { ticketId: ticket.id, message });
  io?.to('admin').emit('admin_tickets', db.getTicketsForAdmin.all());
  return message;
}

async function sendCustomerClosePrompt(ticket, options = {}) {
  if(closePromptOperations.has(ticket?.id))return closePromptOperations.get(ticket.id);
  const operation=(async()=>{
    const fresh=db.getTicketById.get(ticket?.id);
    if(!fresh||fresh.status!=='open')throw new Error('Ticket is closed');
    const existing=closeRequests.pending(fresh.id);
    if(existing)return {messageId:existing.prompt_id,pending:true};
    const baseline=closeRequests.sequence(fresh.id),content=customerClosePromptText(fresh);
    let telegramId=null;
    if(fresh.source==='telegram'){
      telegramId=await sendCustomerControl(fresh,options);
      if(!telegramId)throw new Error('Telegram did not confirm close proposal delivery');
    }
    const message=await recordCustomerClosePrompt(fresh,content);
    closeRequests.arm(fresh.id,message.id,baseline);
    await refreshTicketDialog(fresh.id);
    return {messageId:telegramId||message.id,telegram:!!telegramId,web:!telegramId};
  })();
  closePromptOperations.set(ticket?.id,operation);
  try{return await operation;}finally{closePromptOperations.delete(ticket?.id);}
}

async function processCustomerCloseRequests(){
  return closeRequests.process(async ticket=>{
    lifecycle.cancelOperatorWait?.(ticket.id);
    const content='Обращение автоматически закрыто: после предложения завершить диалог в течение 5 минут не поступило новых сообщений.';
    const id='closure:'+closeRequests.get(ticket.id).prompt_id;
    if(!db.getMessageById.get(id))db.saveMessage.run(id,ticket.id,'system',cfg().supportName,content,'text',null,null,null,null,null);
    io?.to(`ticket:${ticket.id}`).emit('message',db.getMessageById.get(id));
    io?.to(`ticket:${ticket.id}`).emit('ticket_closed',{by:'inactivity'});
    io?.to('admin').emit('admin_ticket_status',{ticketId:ticket.id,status:'closed'});
    io?.to('admin').emit('admin_tickets',db.getTicketsForAdmin.all());
    await notifyTicketClosed(ticket,{customerReason:content});
  });
}

async function continueCustomerCloseRequest(query){
  const ticket=db.getTicketById.get(String(query.data).slice('customer:continue:'.length));
  if(!ticket||ticket.status!=='open'||String(ticket.telegram_customer_id)!==String(query.from.id)||
    Number(ticket.telegram_customer_control_message_id)!==Number(query.message.message_id)||!closeRequests.pending(ticket.id))return;
  const id=uuidv4();db.saveMessage.run(id,ticket.id,'user',ticket.user_name,'Клиент выбрал «Продолжить»: вопрос ещё не решён.','text',null,null,null,null,null);
  const message=db.getMessageById.get(id);
  io?.to(`ticket:${ticket.id}`).emit('message',message);
  io?.to('admin').emit('admin_new_message',{ticketId:ticket.id,message});
  io?.to('admin').emit('admin_tickets',db.getTicketsForAdmin.all());
  await ensureCustomerControlMessage(ticket,{reason:'Автоматическое закрытие отменено. Напишите, какая помощь ещё нужна.',continued:true});
  lifecycle.scheduleOperatorWaitMessage?.(ticket.id,id);
  await forwardMessage(ticket,message);
}

async function removePreviousCustomerLauncher(customerId) {
  const latest = db.getLatestTicketByTelegramCustomer.get(String(customerId));
  if (latest?.status === 'closed') {
    await clearCustomerTicketChat(latest);
  }
}

async function startCustomerTicketExperience(ticket, {
  replaceMessageId = null,
  createOperatorTopic = true
} = {}) {
  if (replaceMessageId) {
    await deleteTelegramMessage(String(ticket.telegram_customer_chat_id), replaceMessageId);
  }
  await ensureCustomerControlMessage(ticket, { forceNew: true });
  lifecycle.scheduleWelcomeMessages?.(ticket.id);
  if (createOperatorTopic) {
    createTopic(ticket.id).catch(error => {
      console.error('[TG private] customer topic:', tgError(error));
    });
  }
}

function updateCustomerProfile(from, chatId) {
  const telegramId = String(from?.id || '');
  if (!telegramId) return;
  db.updateTelegramCustomerProfile.run(
    customerName(from),
    String(chatId || telegramId),
    from?.username || null,
    from?.first_name || null,
    from?.last_name || null,
    from?.language_code || null,
    telegramId
  );
}

function createCustomerTicket(from, chatId) {
  const ticketId = uuidv4();
  db.createTelegramTicket.run(
    ticketId,
    customerName(from),
    uuidv4(),
    String(from.id),
    String(chatId || from.id),
    from.username || null,
    from.first_name || null,
    from.last_name || null,
    from.language_code || null
  );
  const ticket = db.getTicketById.get(ticketId);
  io?.to('admin').emit('admin_new_ticket', ticket);
  io?.to('admin').emit('admin_tickets', db.getTicketsForAdmin.all());
  return ticket;
}

async function ensureCustomerTicket(msg, { forceNew = false } = {}) {
  const customerId = String(msg.from.id);
  let ticket = db.getOpenTicketByTelegramCustomer.get(customerId);
  if (ticket && !forceNew) {
    updateCustomerProfile(msg.from, msg.chat.id);
    return { ticket: db.getTicketById.get(ticket.id), created: false };
  }
  if (ticket && forceNew) {
    return { ticket: db.getTicketById.get(ticket.id), created: false };
  }

  await removePreviousCustomerLauncher(customerId);
  ticket = createCustomerTicket(msg.from, msg.chat.id);
  return { ticket, created: true };
}

function customerRateLimited(customerId) {
  const now = Date.now();
  const limit = Number(cfg().messageRateLimitPerMinute || 20);
  let rate = customerMessageRates.get(customerId);
  if (!rate || now >= rate.resetAt) {
    rate = { count: 0, resetAt: now + 60 * 1000 };
    customerMessageRates.set(customerId, rate);
  }
  rate.count++;
  return rate.count > limit;
}

async function closeCustomerTicket(msg) {
  const ticket = db.getOpenTicketByTelegramCustomer.get(String(msg.from.id));
  if(msg.controlCallback&&(!ticket||msg.expectedTicketId&&msg.expectedTicketId!==ticket.id||Number(ticket.telegram_customer_control_message_id)!==Number(msg.message_id)))return;
  if (!ticket) {
    await deleteTelegramMessage(msg.chat.id, msg.message_id);
    const latest = db.getLatestTicketByTelegramCustomer.get(String(msg.from.id));
    if (latest) {
      await ensureCustomerControlMessage(latest, {
        preserveExisting: true,
        repin: true
      }).catch(() => {});
    }
    return;
  }
  db.closeTicket.run(ticket.id);
  lifecycle.cancelOperatorWait?.(ticket.id);
  await notifyTicketClosed(ticket, {
    customerReason: cfg().telegramCustomerClosedByUserText,
    extraMessageIds: [msg.message_id]
  });
  io?.to(`ticket:${ticket.id}`).emit('ticket_closed', { by: 'user' });
  io?.to('admin').emit('admin_ticket_status', { ticketId: ticket.id, status: 'closed' });
  io?.to('admin').emit('admin_tickets', db.getTicketsForAdmin.all());
}

async function handleCustomerStart(msg) {
  if (!cfg().telegramCustomerEnabled) {
    await sendRichOrText(
      msg.chat.id,
      '## ⏸ Поддержка временно недоступна\n\nСоздание тикетов через Telegram сейчас отключено.',
      {},
      'Поддержка временно недоступна. Создание тикетов через Telegram сейчас отключено.'
    ).catch(() => {});
    return;
  }
  let ticket = db.getOpenTicketByTelegramCustomer.get(String(msg.from.id));
  if (ticket) {
    updateCustomerProfile(msg.from, msg.chat.id);
    await deleteTelegramMessage(msg.chat.id, msg.message_id);
    await ensureCustomerControlMessage(ticket, { forceNew: true, repin: true }).catch(() => {});
    return;
  }
  const result = await ensureCustomerTicket(msg, { forceNew: true });
  ticket = result.ticket;
  await startCustomerTicketExperience(ticket, { replaceMessageId: msg.message_id });
}

async function handleCustomerMessage(msg) {
  const settings = cfg();
  if (!settings.telegramCustomerEnabled) {
    await sendRichOrText(
      msg.chat.id,
      '## ⏸ Поддержка временно недоступна\n\nСоздание тикетов через Telegram сейчас отключено.',
      {},
      'Поддержка временно недоступна. Создание тикетов через Telegram сейчас отключено.'
    ).catch(() => {});
    return;
  }
  const command = parseCommand(msg.text || msg.caption);
  if (command === '/start') return handleCustomerStart(msg);
  if (command === '/status') {
    const ticket = db.getOpenTicketByTelegramCustomer.get(String(msg.from.id));
    await deleteTelegramMessage(msg.chat.id, msg.message_id);
    if (ticket) return ensureCustomerControlMessage(ticket, { forceNew: true, repin: true });
    const latest = db.getLatestTicketByTelegramCustomer.get(String(msg.from.id));
    if (latest) {
      return ensureCustomerControlMessage(latest, {
        preserveExisting: true,
        repin: true
      });
    }
    return handleCustomerStart(msg);
  }
  if (command === '/close') return closeCustomerTicket(msg);
  if (command === '/new') {
    const existing = db.getOpenTicketByTelegramCustomer.get(String(msg.from.id));
    if (existing) {
      await deleteTelegramMessage(msg.chat.id, msg.message_id);
      return ensureCustomerControlMessage(existing, { forceNew: true, repin: true });
    }
    const result = await ensureCustomerTicket(msg, { forceNew: true });
    await startCustomerTicketExperience(result.ticket, { replaceMessageId: msg.message_id });
    return;
  }
  if (command) {
    await deleteTelegramMessage(msg.chat.id, msg.message_id);
    const ticket = db.getOpenTicketByTelegramCustomer.get(String(msg.from.id));
    if (ticket) return ensureCustomerControlMessage(ticket, { forceNew: true, repin: true });
    return handleCustomerStart(msg);
  }
  const currentTicket = db.getOpenTicketByTelegramCustomer.get(String(msg.from.id));
  const hadCloseRequest=currentTicket&&!!closeRequests.pending(currentTicket.id);
  if (customerRateLimited(String(msg.from.id))) {
    const markdown = '## ⏳ Слишком много сообщений\n\nПодождите минуту и попробуйте снова.';
    const fallback = 'Слишком много сообщений. Подождите минуту и попробуйте снова.';
    return currentTicket
      ? sendCustomerRichNotice(currentTicket, markdown, fallback)
      : sendRichOrText(msg.chat.id, markdown, {}, fallback);
  }

  const hasFile = !!(msg.photo || msg.video || msg.document || msg.voice || msg.audio || msg.animation || msg.video_note);
  if (hasFile && !settings.telegramCustomerFilesEnabled) {
    const markdown = '## 📎 Файлы временно отключены\n\nОтправьте вопрос текстом.';
    const fallback = 'Отправка файлов через Telegram сейчас отключена. Отправьте вопрос текстом.';
    return currentTicket
      ? sendCustomerRichNotice(currentTicket, markdown, fallback)
      : sendRichOrText(msg.chat.id, markdown, {}, fallback);
  }
  const rawText = String(msg.text || msg.caption || '').trim() || null;
  let type = 'text';
  let fileUrl = null;
  let fileName = null;
  let fileMime = null;
  if (hasFile) {
    const file = await downloadFile(msg);
    if (!file) {
      deliveryStats.mediaFailures++;
      await operationalAlert(
        `tg-customer-media-${msg.from.id}`,
        'Не удалось получить файл клиента из Telegram',
        `Telegram user_id=${msg.from.id}; message_id=${msg.message_id}`
      );
      const markdown = '## ⚠️ Файл не загрузился\n\nПопробуйте ещё раз или отправьте его как документ.';
      const fallback = 'Не удалось загрузить файл. Попробуйте ещё раз или отправьте его как документ.';
      return currentTicket
        ? sendCustomerRichNotice(currentTicket, markdown, fallback)
        : sendRichOrText(msg.chat.id, markdown, {}, fallback);
    }
    fileUrl = file.url;
    fileName = file.name;
    fileMime = file.mime;
    type = file.type;
  }
  if (!rawText && !fileUrl) return;

  if (db.getMessageByTelegramSource.get(String(msg.chat.id), msg.message_id)) {
    deliveryStats.incomingDuplicates++;
    return;
  }
  const result = await ensureCustomerTicket(msg);
  const ticket = result.ticket;
  if (result.created) {
    lifecycle.scheduleWelcomeMessages?.(ticket.id);
    startCustomerTicketExperience(ticket, { createOperatorTopic: false }).catch(error => {
      console.error('[TG private] customer ticket launcher:', tgError(error));
    });
  }
  let replyToId = null;
  if (msg.reply_to_message?.message_id) {
    const reply = db.getMessageByTelegramCustomerDelivery.get(
      ticket.id,
      msg.reply_to_message.message_id
    );
    if (reply) replyToId = reply.id;
  }
  const id = uuidv4();
  db.saveMessage.run(
    id,
    ticket.id,
    'user',
    ticket.user_name,
    rawText,
    type,
    fileUrl,
    fileName,
    fileMime,
    null,
    replyToId
  );
  db.setTelegramMessageSource.run(String(msg.chat.id), msg.message_id, id);
  if(hadCloseRequest&&closeRequests.get(ticket.id)?.state==='cancelled')await ensureCustomerControlMessage(ticket,{continued:true,reason:'Автоматическое закрытие отменено. Продолжаем обращение.'}).catch(()=>{});
  const message = {
    id,
    ticket_id: ticket.id,
    sender: 'user',
    sender_name: ticket.user_name,
    content: rawText,
    message_type: type,
    file_url: fileUrl,
    file_name: fileName,
    file_mime: fileMime,
    created_at: new Date().toISOString(),
    reply_to_id: replyToId
  };
  io?.to(`ticket:${ticket.id}`).emit('message', message);
  io?.to('admin').emit('admin_new_message', { ticketId: ticket.id, message });
  io?.to('admin').emit('admin_tickets', db.getTicketsForAdmin.all());
  lifecycle.scheduleOperatorWaitMessage?.(ticket.id, id);
  forwardMessage(ticket, message).catch(error => {
    console.error('[TG private] customer forwarding:', tgError(error));
  });
}

async function registeredAuthorizedOperators({ discover = false } = {}) {
  let operators = db.getActiveTelegramOperators.all()
    .filter(operator => isAuthorized(operator.telegram_user_id));
  if (!discover || operators.length || !bot) return operators;

  for (const telegramUserId of ADMIN_IDS) {
    try {
      const chat = await bot.getChat(telegramUserId);
      if (chat?.type !== 'private') continue;
      db.upsertTelegramOperator.run(
        String(telegramUserId),
        operatorName(chat),
        chat.username || null
      );
    } catch (error) {
      console.warn(`[TG private] operator discovery ${telegramUserId}:`, tgError(error));
    }
  }
  operators = db.getActiveTelegramOperators.all()
    .filter(operator => isAuthorized(operator.telegram_user_id));
  return operators;
}

function parseDatabaseTime(value) {
  const raw = String(value || '');
  if (!raw) return new Date(NaN);
  return new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
    ? `${raw.replace(' ', 'T')}Z`
    : raw);
}

async function processUnansweredReminders(now = new Date()) {
  const settings = cfg();
  if (!tgEnabled() || !settings.telegramUnansweredReminderEnabled) return 0;
  if (!isWithinWorkHours(settings, now)) {
    reminderStats.pausedSince ||= new Date(now).toISOString();
    return 0;
  }
  reminderStats.pausedSince = null;
  if (reminderRunning) return 0;
  reminderRunning = true;
  try {
    const tickets = db.getTicketsAwaitingTelegramReminder.all(
      `-${settings.telegramUnansweredReminderMinutes} minutes`,
      `-${settings.telegramUnansweredRepeatMinutes} minutes`,
      50
    );
    if (!tickets.length) return 0;

    const operators = await registeredAuthorizedOperators({ discover: true });
    let sentCount = 0;
    for (const ticket of tickets) {
      if(SINGLE_DIALOG&&!db.getLatestUserMessageForTicket.get(ticket.id))continue;
      const assigned = operators.find(operator =>
        String(operator.telegram_user_id) === String(ticket.assigned_operator_id || '')
      );
      const targets = !sharedTickets()&&assigned ? [assigned] : operators;
      if (!targets.length) {
        reminderStats.failed++;
        reminderStats.lastError = `No registered operator for ${shortId(ticket)}`;
        continue;
      }

      const waitingSince = parseDatabaseTime(ticket.waiting_since);
      const waitingMinutes = Math.max(
        1,
        Math.floor((new Date(now).getTime() - waitingSince.getTime()) / 60000)
      );
      const assignment = assigned
        ? `Назначен: ${assigned.display_name}`
        : ticket.assigned_operator_id
          ? 'Назначенный оператор недоступен — требуется вмешательство'
          : 'Никто не взял тикет';
      if(SINGLE_DIALOG){
        const results=await Promise.allSettled(targets.map(op=>supportDialogs.sync(ticket,op.telegram_user_id,{reminder:true})));
        if(results.some(r=>r.status==='fulfilled'&&r.value)){db.markTelegramTicketReminded.run(ticket.id);sentCount++;reminderStats.sent++;reminderStats.lastSentAt=new Date().toISOString();}
        continue;
      }
      const text = [
        `⏰ <b>Тикет ждёт ответа ${waitingMinutes} мин</b>`,
        `👤 ${htmlEscape(ticket.user_name || 'Клиент')} · <code>${htmlEscape(shortId(ticket))}</code>`,
        htmlEscape(assignment),
        '',
        'Откройте тикет и ответьте клиенту.'
      ].join('\n');
      const keyboard = ticketKeyboard(ticket, ticket.assigned_operator_id ? 'open' : 'unassigned');
      const results = await Promise.allSettled(targets.map(operator =>
        replaceTicketReminder(ticket, operator, text, keyboard)
      ));
      const delivered = results.some(result => result.status === 'fulfilled' && result.value);
      if (!delivered) {
        reminderStats.failed++;
        reminderStats.lastError = results
          .filter(result => result.status === 'rejected')
          .map(result => tgError(result.reason))
          .join('; ') || `Reminder failed for ${shortId(ticket)}`;
        const failures = (reminderFailureCounts.get(ticket.id) || 0) + 1;
        reminderFailureCounts.set(ticket.id, failures);
        // A reminder is retried by this durable scheduler every 30 seconds.
        // Do not page operators for one temporary Telegram transport failure;
        // report only a sustained delivery problem.
        if (failures >= REMINDER_ALERT_AFTER_FAILURES) {
          await operationalAlert(
            `telegram-reminder-${ticket.id}`,
            `Не доставлено напоминание по тикету ${shortId(ticket)} после ${failures} попыток`,
            reminderStats.lastError
          );
        } else {
          console.warn(
            `[TG private] reminder delivery (${failures}/${REMINDER_ALERT_AFTER_FAILURES}) for ${shortId(ticket)}:`,
            reminderStats.lastError
          );
        }
        continue;
      }
      reminderFailureCounts.delete(ticket.id);
      db.markTelegramTicketReminded.run(ticket.id);
      reminderStats.sent++;
      reminderStats.lastSentAt = new Date().toISOString();
      sentCount++;
      io?.to('admin').emit('ticket_reminder', {
        ticketId: ticket.id,
        waitingMinutes,
        assigned: !!assigned
      });
    }
    return sentCount;
  } catch (error) {
    reminderStats.failed++;
    reminderStats.lastError = tgError(error);
    console.error('[TG private] unanswered reminder:', reminderStats.lastError);
    return 0;
  } finally {
    reminderRunning = false;
  }
}

async function reportAssignmentFailure(ticket, operator, error) {
  const details = `Тикет ${shortId(ticket)}, оператор ${operator?.display_name || operator?.telegram_user_id || 'неизвестен'}: ${tgError(error)}`;
  await operationalAlert(
    `telegram-autoassign-${ticket.id}`,
    'Не удалось автоматически назначить новый тикет',
    details
  );
  if (operator?.telegram_user_id) {
    await bot.sendMessage(
      operator.telegram_user_id,
      `⚠️ Новый тикет ${shortId(ticket)} не назначился автоматически.\nОткройте /queue и возьмите его вручную.`,
      { disable_notification: false }
    ).catch(() => {});
  }
}

async function autoAssignTicket(ticket, operator, options = {}) {
  if (assigningTickets.has(ticket.id)) return assigningTickets.get(ticket.id);
  const assignment = (async () => {
    if (!options.message) {
      await sendAssignmentNotification(ticket, operator, {
        forceNew: false
      }).catch(error => {
        console.warn('[TG private] new ticket notification:', tgError(error));
      });
    }
    try {
      return await claimAndOpenTicket(ticket.id, operator.telegram_user_id, {
        replay: options.replay
      });
    } catch (error) {
      if (!options.suppressFailureReport) {
        await reportAssignmentFailure(ticket, operator, error);
      }
      throw error;
    }
  })().finally(() => assigningTickets.delete(ticket.id));
  assigningTickets.set(ticket.id, assignment);
  return assignment;
}

async function reconcileOperatorAccess(){
  if(!tgEnabled())return 0;
  const operators=await registeredAuthorizedOperators({discover:true});
  const tickets=db.getAllOpenTickets.all();
  if(SINGLE_DIALOG){
    for(const ticket of tickets){
      const existing=db.db.prepare('SELECT operator_id FROM telegram_operator_dialogs WHERE ticket_id=?').all(ticket.id);
      const targets=new Set(existing.map(row=>row.operator_id));
      for(const op of operators)if(ticketAccessible(ticket,op.telegram_user_id))targets.add(String(op.telegram_user_id));
      for(const op of targets)supportDialogs.queue(ticket,op);
    }
    await supportDialogs.retry();
  }else if(sharedTickets()){
    for(const ticket of tickets)for(const op of operators)await ensurePrivateThread(ticket,op).catch(()=>{});
  }
  db.db.prepare('UPDATE telegram_operator_panel_views SET next_refresh=0').run();
  await refreshOperatorPanels();return tickets.length;
}

async function reconcileOperator(operator) {
  if(sharedTickets())return reconcileOperatorAccess();
  const tickets = db.getOpenUnassignedTickets.all(50);
  const operators = await registeredAuthorizedOperators();
  if (!cfg().telegramAutoAssignSingleOperator ||
      operators.length !== 1 ||
      String(operators[0].telegram_user_id) !== String(operator.telegram_user_id)) return;
  for (const ticket of tickets) {
    await autoAssignTicket(ticket, operator).catch(() => {});
    await wait(150);
  }
}

async function reconcileUnassignedTickets() {
  if (!tgEnabled()) return;
  if(sharedTickets())return reconcileOperatorAccess();
  const operators = await registeredAuthorizedOperators({ discover: true });
  if (!operators.length) {
    const waiting = db.getOpenUnassignedTickets.all(1);
    if (waiting.length) {
      await operationalAlert(
        'telegram-no-operators',
        'Есть тикеты, но ни один Telegram-оператор не зарегистрирован',
        'Каждый оператор из TELEGRAM_ADMIN_IDS должен открыть личный чат с ботом и выполнить /start.'
      );
    }
    return;
  }
  const stranded = SINGLE_DIALOG?db.getAllOpenTickets.all().filter(t=>t.assigned_operator_id):db.getOpenAssignedTicketsWithoutPrivateThread.all(50);
  for (const ticket of stranded) {
    const operator = operators.find(item =>
      String(item.telegram_user_id) === String(ticket.assigned_operator_id)
    );
    if (!operator) {
      db.unassignTicket.run(ticket.id);
      continue;
    }
    await claimAndOpenTicket(ticket.id, operator.telegram_user_id).catch(error => {
      console.warn(`[TG private] recover thread ${shortId(ticket)}:`, tgError(error));
    });
    await wait(150);
  }
  const tickets = db.getOpenUnassignedTickets.all(50);
  for (const ticket of tickets) {
    if (operators.length === 1 && cfg().telegramAutoAssignSingleOperator) {
      await autoAssignTicket(ticket, operators[0]).catch(() => {});
    } else {
      for (const operator of operators) {
        await sendAssignmentNotification(ticket, operator, { forceNew: false });
      }
    }
    await wait(200);
  }
}

async function sendAssignmentNotification(ticket, operator, options = {}) {
  if(SINGLE_DIALOG)return (await supportDialogs.sync(ticket,operator.telegram_user_id))?.message_id||null;
  if (!operator || !isAuthorized(operator.telegram_user_id)) return null;
  const fresh = db.getTicketById.get(ticket.id);
  if (!fresh || fresh.status !== 'open' || fresh.assigned_operator_id) return null;
  const existing = db.getTelegramNotification.get(ticket.id, operator.telegram_user_id);
  const markdown = ticketRichMarkdown(fresh, 'unassigned', { message: options.message });
  const fallback = ticketFallbackText(fresh, 'unassigned', { message: options.message });
  if (existing && !options.forceNew) {
    await editRichOrDisable(
      existing.chat_id,
      existing.message_id,
      markdown,
      ticketKeyboard(fresh, 'unassigned'),
      fallback
    );
    return existing.message_id;
  }
  if (existing) {
    await editRichOrDisable(
      existing.chat_id,
      existing.message_id,
      ticketRichMarkdown(fresh, 'assigned', { operatorName: 'обновлено' }),
      { inline_keyboard: [] },
      `${fallback}\n\nКарточка обновлена ниже.`
    );
  }
  const sent = await sendRichOrText(
    operator.telegram_user_id,
    markdown,
    {
      reply_markup: ticketKeyboard(fresh, 'unassigned'),
      disable_notification: false
    },
    fallback
  );
  if (sent) {
    db.saveTelegramNotification.run(
      fresh.id,
      operator.telegram_user_id,
      String(operator.telegram_user_id),
      sent.message_id,
      'open'
    );
  }
  return sent?.message_id || null;
}

async function updateAssignmentNotifications(ticket, assignedOperator) {
  if(SINGLE_DIALOG){
    if(ticket.status==='closed')return supportDialogs.close(ticket);
    const rows=db.db.prepare('SELECT operator_id FROM telegram_operator_dialogs WHERE ticket_id=?').all(ticket.id);
    for(const row of rows)await supportDialogs.sync(ticket,row.operator_id);
    return;
  }
  const notifications = db.getTelegramNotificationsForTicket.all(ticket.id);
  const state = ticket.status === 'closed' ? 'closed' : 'assigned';
  const operatorLabel = assignedOperator?.display_name || 'оператор';
  await Promise.allSettled(notifications.map(notification => {
    const belongsToAssignee =
      notification.operator_id === String(assignedOperator?.telegram_user_id || '');
    const keyboard = belongsToAssignee
      ? ticketKeyboard(ticket, state === 'closed' ? 'closed' : 'open')
      : { inline_keyboard: [] };
    return editRichOrDisable(
      notification.chat_id,
      notification.message_id,
      ticketRichMarkdown(ticket, state, { operatorName: operatorLabel }),
      keyboard,
      ticketFallbackText(ticket, state, { operatorName: operatorLabel })
    );
  }));
  db.updateTelegramNotificationState.run(state, ticket.id);
}

async function claimAndOpenTicket(ticketId, operatorId, options = {}) {
  const operator = db.getTelegramOperator.get(String(operatorId));
  if (!operator || !operator.active || !isAuthorized(operator.telegram_user_id)) {
    throw new Error('Operator is not registered');
  }
  const before = db.getTicketById.get(ticketId);
  if (!before || before.status !== 'open') throw new Error('Ticket is not open');
  if(sharedTickets()){const thread=await ensurePrivateThread(before,operator);return thread;}
  const assignedHere = !before.assigned_operator_id;
  if (assignedHere) {
    db.assignTicketIfUnassigned.run(operator.telegram_user_id, ticketId);
  }
  const ticket = db.getTicketById.get(ticketId);
  if (!ticketAccessible(ticket,operator.telegram_user_id)) {
    const owner = db.getTelegramOperator.get(String(ticket.assigned_operator_id || ''));
    const error = new Error(`Тикет уже взял ${owner?.display_name || 'другой оператор'}`);
    error.alreadyAssigned = true;
    throw error;
  }
  if (assignedHere) {
    clearTicketReminders(ticket.id).catch(error => {
      console.warn('[TG private] clear assigned reminders:', tgError(error));
    });
  }
  let thread;
  try {
    thread = await ensurePrivateThread(ticket, operator);
  } catch (error) {
    if (assignedHere) {
      db.unassignTicket.run(ticket.id);
      io?.to('admin').emit('admin_ticket_updated', db.getTicketById.get(ticket.id));
      io?.to('admin').emit('admin_tickets', db.getTicketsForAdmin.all());
    }
    throw error;
  }
  updateAssignmentNotifications(ticket, operator).catch(error => {
    console.warn('[TG private] assignment notification update:', tgError(error));
  });
  if (thread && options.replay !== false) {
    replayUnsentMessages(ticket, 10).catch(error => {
      console.warn('[TG private] history replay:', tgError(error));
    });
  } else if (thread) {
    scheduleDeliveryQueue(1000);
  }
  io?.to('admin').emit('admin_ticket_updated', db.getTicketById.get(ticket.id));
  io?.to('admin').emit('admin_tickets', db.getTicketsForAdmin.all());
  return thread;
}

async function ensurePrivateThread(ticket, operator) {
  if(SINGLE_DIALOG){
    const card=await supportDialogs.sync(ticket,operator.telegram_user_id);
    return {ticket_id:ticket.id,operator_id:String(operator.telegram_user_id),chat_id:String(operator.telegram_user_id),thread_id:0,root_message_id:card?.message_id,dialog:true};
  }
  const existing = db.getTelegramThreadForTicketOperator.get(ticket.id, operator.telegram_user_id);
  if (existing) return existing;
  const key = `${ticket.id}:${operator.telegram_user_id}`;
  if (creatingThreads.has(key)) return creatingThreads.get(key);
  const startedAt = Date.now();
  const promise = (async () => {
    if (!threadedModeEnabled) {
      await bot.sendMessage(
        operator.telegram_user_id,
        `⚠️ Не могу создать тему тикета ${shortId(ticket)}. Включите Threaded Mode у бота через @BotFather.`
      ).catch(() => {});
      await operationalAlert(
        'telegram-threaded-mode-disabled',
        'У Telegram-бота выключен Threaded Mode',
        'Включите Threaded Mode в настройках бота у @BotFather.'
      );
      throw new Error('Telegram private Threaded Mode is disabled');
    }
    const settings = cfg();
    const topic = await bot.createForumTopic(
      operator.telegram_user_id,
      topicName(ticket, settings.telegramWaitEmoji)
    );
    db.saveTelegramThread.run(
      ticket.id,
      operator.telegram_user_id,
      String(operator.telegram_user_id),
      topic.message_thread_id,
      null
    );
    const thread = db.getTelegramThreadForTicketOperator.get(ticket.id, operator.telegram_user_id);
    const intro = await publishTicketTranscript(ticket, thread);
    if (intro?.message_id) {
      if (settings.telegramPinNewTicketMessage) {
        bot.pinChatMessage(operator.telegram_user_id, intro.message_id, {
          message_thread_id: topic.message_thread_id
        }).catch(() => {});
      }
    }
    const activeThread = db.getTelegramThreadForTicketOperator.get(ticket.id, operator.telegram_user_id);
    console.log(`[TG private] Created ${operator.telegram_user_id}:${topic.message_thread_id} for ${shortId(ticket)}`);
    return activeThread;
  })().finally(() => {
    observeLatency('topicCreateMs', startedAt);
    creatingThreads.delete(key);
  });
  creatingThreads.set(key, promise);
  return promise;
}

function topicName(ticket, emoji) {
  return formatTemplate(cfg().telegramTopicNameTemplate, {
    emoji,
    name: ticket.user_name || 'Клиент',
    shortId: shortId(ticket),
    date: new Date().toLocaleDateString('ru-RU')
  }).slice(0, 128);
}

async function setTopicStatus(thread, ticket, emoji, { verify = true } = {}) {
  if(SINGLE_DIALOG)return true;
  if (!thread || !bot) return;
  const key = topicKey(thread.chat_id, thread.thread_id);
  const desired = { thread, ticketId: ticket.id, emoji, name: topicName(ticket, emoji), verify };
  const running = topicStatusUpdates.get(key);
  if (running) {
    running.desired = desired;
    running.dirty = true;
    return running.promise;
  }
  if (topicStatus.get(key) === desired.name) return true;

  const state = { desired, dirty: false, promise: null };
  state.promise = (async () => {
    do {
      state.dirty = false;
      const current = state.desired;
      let lastError = null;
      let updated = false;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          await bot.editForumTopic(current.thread.chat_id, current.thread.thread_id, { name: current.name });
          topicStatus.set(key, current.name);
          updated = true;
          break;
        } catch (error) {
          lastError = error;
          if (attempt < 3) await wait(250 * attempt);
        }
      }
      if (!updated) {
        topicStatus.delete(key);
        await operationalAlert(
          `telegram-topic-status-${current.ticketId}`,
          `Не удалось обновить статус темы тикета ${shortId({ id: current.ticketId })}`,
          tgError(lastError)
        );
        throw lastError || new Error('Telegram did not confirm topic status update');
      }
      if (current.verify) scheduleTopicStatusVerification(key, current);
    } while (state.dirty);
    return true;
  })();
  topicStatusUpdates.set(key, state);
  try {
    return await state.promise;
  } finally {
    if (topicStatusUpdates.get(key) === state) topicStatusUpdates.delete(key);
  }
}

function scheduleTopicStatusVerification(key, desired) {
  clearTimeout(topicStatusVerificationTimers.get(key));
  const timer = setTimeout(async () => {
    topicStatusVerificationTimers.delete(key);
    if (topicStatus.get(key) !== desired.name) return;
    const fresh = db.getTicketById.get(desired.ticketId);
    const activeThread = fresh && db.getTelegramThreadForTicketOperator.get(
      fresh.id,
      desired.thread.operator_id
    );
    if (!fresh || !activeThread || String(activeThread.thread_id) !== String(desired.thread.thread_id)) return;
    // The Bot API has no endpoint to read an individual topic's title. A delayed
    // idempotent reapply is the verification pass and repairs eventual updates.
    topicStatus.delete(key);
    await setTopicStatus(activeThread, fresh, desired.emoji, { verify: false }).catch(error => {
      console.warn('[TG private] topic status verification:', tgError(error));
    });
  }, 1800);
  topicStatusVerificationTimers.set(key, timer);
}

async function focusTicketTopic(ticket, operator) {
  if(SINGLE_DIALOG)return supportDialogs.sync(ticket,operator.telegram_user_id,{notify:true,reminder:true});
  if (!ticket || ticket.status !== 'open') throw new Error('Ticket is not open');
  if (!ticketAccessible(ticket,operator.telegram_user_id)) {
    const error = new Error('Тикет назначен другому оператору');
    error.alreadyAssigned = true;
    throw error;
  }
  const thread = db.getTelegramThreadForTicketOperator.get(
    ticket.id,
    operator.telegram_user_id
  );
  if (!thread) throw new Error('Private topic is unavailable');
  const key = topicKey(thread.chat_id, thread.thread_id);
  const previousMessageId = focusMarkers.get(key);
  if (previousMessageId) {
    await bot.deleteMessage(thread.chat_id, previousMessageId).catch(() => {});
  }
  const sent = await bot.sendMessage(
    thread.chat_id,
    '🔎 Тема поднята из панели оператора',
    {
      message_thread_id: thread.thread_id,
      disable_notification: true
    }
  );
  focusMarkers.set(key, sent.message_id);
  return thread;
}

async function handleCallbackQuery(query) {
  resetPollingErrors();
  if (!tgEnabled()) return;
  const userId = String(query.from?.id || '');
  if (query.message?.chat?.type !== 'private') {
    await bot.answerCallbackQuery(query.id, { text: 'Нет доступа', show_alert: true }).catch(() => {});
    return;
  }
  if (!isAuthorized(userId)) {
    const action = String(query.data || '');
    await bot.answerCallbackQuery(query.id).catch(() => {});
    if (!cfg().telegramCustomerEnabled) return;
    try {
      if(action.startsWith('customer:continue:'))return continueCustomerCloseRequest(query);
      if (action === 'customer:close'||action.startsWith('customer:close:')) return closeCustomerTicket({
        expectedTicketId:action.startsWith('customer:close:')?action.slice('customer:close:'.length):null,controlCallback:true,
        from: query.from,
        chat: query.message.chat,
        message_id: query.message.message_id
      });
      if (action === 'customer:new') {
        const existing = db.getOpenTicketByTelegramCustomer.get(userId);
        if (existing) {
          return ensureCustomerControlMessage(existing, { forceNew: true, repin: true });
        }
        const result = await ensureCustomerTicket({
          from: query.from,
          chat: query.message.chat
        }, { forceNew: true });
        return startCustomerTicketExperience(result.ticket, {
          replaceMessageId: query.message.message_id
        });
      }
    } catch (error) {
      console.error('[TG private] customer callback:', tgError(error));
      await bot.sendMessage(
        query.message.chat.id,
        '⚠️ Не удалось создать тикет. Попробуйте нажать кнопку ещё раз.'
      ).catch(() => {});
    }
    return;
  }
  const operator = registerOperator(query.from);
  const data = String(query.data || '');
  let callbackAnswered = false;
  const answer = async options => {
    if (callbackAnswered) return;
    callbackAnswered = true;
    await bot.answerCallbackQuery(query.id, options).catch(() => {});
  };
  try {
    if(data.startsWith('reply:'))return await beginSupportInboxReply(query,operator,answer);
    if(SINGLE_DIALOG&&data.startsWith('dialogreply:')){
      const source=db.getMessageById.get(data.slice('dialogreply:'.length));
      return await sendSupportReplyPrompt(query,operator,answer,source&&db.getTicketById.get(source.ticket_id),source);
    }
    if(SINGLE_DIALOG&&(data.startsWith('dialogfiles:')||data.startsWith('dialogfile:')))return await dialogAttachmentAction(query,operator,answer);
    if (data === 'dashboard:clear' || data === 'dashboard:clear-confirm') {
      const chatId=String(query.message.chat.id);
      const dashboard=db.getTelegramOperatorDashboard.get(userId);
      if(chatId!==userId || String(dashboard?.dashboard_chat_id)!==chatId || dashboard?.dashboard_message_id!==query.message.message_id) {
        await answer({text:'Откройте актуальное главное меню командой /admin.',show_alert:true});return;
      }
      if(data==='dashboard:clear') {
        chatCleanupConfirmations.set(chatId,{id:query.message.message_id,expires:Date.now()+60000});
        await answer();
        const text='Очистить этот чат? Главное меню останется. Удалятся известные боту сообщения за последние 48 часов, включая сообщения в темах. Telegram не позволяет боту удалить более старые сообщения или получить всю историю. История обращений в Workspace сохранится.';
        await editPanel(query.message,richPanel({view:'confirm-clear',pauseUntil:Date.now()+60000,blocks:[heading('Очистить чат?'),paragraph(text)],rows:[[{text:'Удалить сообщения',callback_data:'dashboard:clear-confirm',style:'danger'}],[{text:'Отмена',callback_data:'system:show'}]],markdown:text,fallback:text}));return;
      }
      const confirmation=chatCleanupConfirmations.get(chatId);chatCleanupConfirmations.delete(chatId);
      if(!confirmation || confirmation.id!==query.message.message_id || confirmation.expires<Date.now()) {await answer({text:'Подтверждение истекло. Нажмите «Очистить чат» ещё раз.',show_alert:true});return;}
      await answer({text:'Очищаю чат…'});
      const result=await chatCleanup.clear(bot,chatId,query.message.message_id);
      const model=controlCenterModel();
      const report=`Удалено сообщений: ${result.removed}. Не удалось удалить: ${result.failed}. Старые и неизвестные боту сообщения могли остаться.`;
      model.markdown+='\n\n'+report;model.fallback+='\n\n'+report;
      if(model.rich)model.rich.blocks.push({type:'paragraph',text:report});
      await editPanel(query.message,model);return;
    }
    if (data === 'dashboard:refresh' || data === 'dashboard:show' || data === 'queue:refresh') {
      chatCleanupConfirmations.delete(userId);
      await answer();
      await editPanel(query.message, dashboardModel(operator));
      return;
    }
    if (data === 'system:show' || data === 'system:refresh') {
      chatCleanupConfirmations.delete(userId);
      await answer();
      await editPanel(query.message, controlCenterModel());
      return;
    }
    if (data === 'queue:list') {
      await answer();
      await editPanel(query.message, ticketListModel(operator, 'waiting', 0));
      return;
    }
    const listMatch = data.match(/^list:(waiting|mine|unanswered|closed):(\d+)$/);
    if (listMatch) {
      await answer();
      await editPanel(
        query.message,
        ticketListModel(operator, listMatch[1], Number(listMatch[2]))
      );
      return;
    }
    const parts = data.split(':');
    const action = parts[0] || '';
    const ticketId = parts[1] || '';
    const sourcePage = Math.max(0, Number(parts[2]) || 0);
    const ticket = db.getTicketById.get(ticketId);
    if (!ticket) {
      await bot.answerCallbackQuery(query.id, { text: 'Тикет не найден', show_alert: true });
      return;
    }
    if (action === 'claim') {
      await answer({ text:SINGLE_DIALOG?'Открываю обращение…':'Создаю тему…' });
      const thread = await claimAndOpenTicket(ticket.id, userId);
      await editPanel(query.message, ticketListModel(operator, 'waiting', sourcePage));
      if (!thread) {
        await bot.sendMessage(query.message.chat.id, '⚠️ Не удалось создать тему тикета.');
      }
      return;
    }
    if (action === 'focus') {
      await answer();
      await focusTicketTopic(ticket, operator);
      return;
    }
    if (action === 'take') {
      await answer({ text:SINGLE_DIALOG?'Открываю обращение…':'Создаю тему…' });
      const thread = await claimAndOpenTicket(ticket.id, userId);
      if (!thread) {
        await bot.sendMessage(query.message.chat.id, '⚠️ Не удалось создать тему тикета.');
      }
      return;
    }
    if(SINGLE_DIALOG&&action==='dialoghide') {
      if(ticket.assigned_operator_id&&!operatorCanControlTicket(ticket,userId,query)){await answer({text:'Нет доступа',show_alert:true});return;}
      await answer();supportDialogs.retire(ticket.id,userId,'preview');await supportDialogs.cleanup();return;
    }
    if(action==='replyticket') {
      const source=db.getLatestUserMessageForTicket.get(ticket.id);
      if(!source&&!SINGLE_DIALOG){await answer({text:'Сообщений клиента пока нет',show_alert:true});return;}
      return await sendSupportReplyPrompt(query,operator,answer,ticket,source);
    }
    if(SINGLE_DIALOG&&action==='close'&&!ticket.assigned_operator_id) {
      await answer({text:'Отправляю предложение завершить обращение…'});await claimAndOpenTicket(ticket.id,userId);
      return sendCustomerClosePrompt(db.getTicketById.get(ticket.id));
    }
    if (!operatorCanControlTicket(ticket, userId, query)) {
      await bot.answerCallbackQuery(query.id, { text: 'Тикет назначен другому оператору', show_alert: true });
      return;
    }
    if (action === 'ticketmenu' || action === 'ticketmain') {
      await answer();
      await editTicketActionKeyboard(
        query.message,
        ticket,
        ticket.status === 'closed' ? 'closed' : 'open',
        action === 'ticketmenu'
      );
      return;
    }
    if (action === 'customercontrol') {
      await answer({
        text: ticket.source === 'telegram'
          ? 'Отправляю предложение клиенту…'
          : 'Отправляю предложение в веб-чат…'
      });
      await sendCustomerClosePrompt(ticket);
      return;
    }
    if (action === 'close') {
      if (ticket.status === 'closed') {
        await bot.answerCallbackQuery(query.id, { text: 'Тикет уже закрыт' });
      } else {
        await answer({ text: 'Отправляю предложение завершить обращение…' });
        await sendCustomerClosePrompt(ticket);
      }
      return;
    }
    await bot.answerCallbackQuery(query.id);
  } catch (error) {
    const message = error.alreadyAssigned ? error.message : 'Ошибка. Проверьте уведомления.';
    if (!callbackAnswered) {
      await answer({ text: message, show_alert: true });
    } else {
      await bot.sendMessage(query.message.chat.id, `⚠️ ${message}`).catch(() => {});
    }
    console.error('[TG private] callback:', tgError(error));
  }
}

function parseCommand(text) {
  const match = String(text || '').trim().toLowerCase().match(/^(\/\w+)(?:@\w+)?/);
  return match ? match[1] : null;
}

async function handleMessage(msg) {
  connected = true;
  resetPollingErrors();
  if (!tgEnabled() || msg.chat?.type !== 'private') return;
  if (await handleTelegramServiceMessage(msg)) return;
  if (msg.from?.is_bot) return;
  if (!isAuthorized(msg.from?.id)) {
    return handleCustomerMessage(msg);
  }
  const operator = registerOperator(msg.from);
  const command = parseCommand(msg.text || msg.caption);
  if (command === '/start') return handleStart(msg);
  if (command === '/admin') {
    await deleteTelegramMessage(msg.chat.id, msg.message_id);
    return sendDashboard(operator);
  }
  if (command === '/queue') {
    await deleteTelegramMessage(msg.chat.id, msg.message_id);
    return sendDashboard(operator);
  }
  if (command === '/waiting') {
    await deleteTelegramMessage(msg.chat.id, msg.message_id);
    return sendTicketList(operator, 'waiting');
  }
  if (command === '/open') {
    await deleteTelegramMessage(msg.chat.id, msg.message_id);
    return sendTicketList(operator, 'mine');
  }
  if (command === '/closed') {
    await deleteTelegramMessage(msg.chat.id, msg.message_id);
    return sendTicketList(operator, 'closed');
  }
  if (command === '/system') {
    await deleteTelegramMessage(msg.chat.id, msg.message_id);
    return updateOperatorDashboard(operator, controlCenterModel());
  }
  const inboxTarget=supportReplyTarget(msg);
  if(inboxTarget) {
    const source=inboxTarget.message_id?db.getMessageById.get(inboxTarget.message_id):null;
    const ticket=db.getTicketById.get(inboxTarget.ticket_id||source?.ticket_id);
    if(!ticket||ticket.status!=='open')return bot.sendMessage(msg.chat.id,'Тикет закрыт. Ответ не отправлен.');
    if(!ticketAccessible(ticket,operator.telegram_user_id))return bot.sendMessage(msg.chat.id,'Тикет назначен другому оператору. Ответ не отправлен.');
    if(!cfg().telegramForwardOperatorMessages)return;
    if(command==='/close')return closeTicketFromTelegram(ticket);
    const opened=await claimAndOpenTicket(ticket.id,operator.telegram_user_id);
    const thread=SINGLE_DIALOG?opened:db.getTelegramThreadForTicketOperator.get(ticket.id,operator.telegram_user_id);
    if(thread)await forwardOperatorMessage(msg,ticket,thread,operator,{inboxTarget});
    return;
  }
  const threadId = msg.message_thread_id;
  const thread = threadId
    ? db.getTelegramThreadByDestination.get(String(msg.chat.id), threadId)
    : null;
  if (!thread||SINGLE_DIALOG) {
    if (!SINGLE_DIALOG&&msg.reply_to_message) {
      const notification = db.getTelegramNotificationByDestination.get(
        String(msg.chat.id),
        msg.reply_to_message.message_id
      );
      if (notification) {
        await bot.sendMessage(msg.chat.id, 'Сначала нажмите «Взять тикет», затем отвечайте внутри созданной темы.');
        return;
      }
    }
    if (msg.text || msg.caption || msg.document || msg.photo || msg.video) {
      await bot.sendMessage(msg.chat.id, 'Нажмите «Ответить» под сообщением клиента или ответьте на него через Reply. Обращения: /queue');
    }
    return;
  }

  const ticket = db.getTicketById.get(thread.ticket_id);
  if (!ticket) return;
  if (!ticketAccessible(ticket,operator.telegram_user_id)) {
    await bot.sendMessage(msg.chat.id, 'Тикет больше не назначен вам.', { message_thread_id: threadId });
    return;
  }
  if (command === '/close') {
    if (ticket.status === 'closed') {
      return bot.sendMessage(msg.chat.id, 'Тикет уже закрыт.', { message_thread_id: threadId });
    }
    return closeTicketFromTelegram(ticket);
  }
  if (ticket.status === 'closed') {
    await bot.sendMessage(msg.chat.id, 'Тикет закрыт. Создайте новое обращение, если снова понадобится помощь.', {
      message_thread_id: threadId,
      reply_markup: ticketKeyboard(ticket, 'closed')
    });
    return;
  }
  if (!cfg().telegramForwardOperatorMessages) return;
  await forwardOperatorMessage(msg, ticket, thread, operator);
}

function queueIncomingMessage(msg, { persist = true } = {}) {
  const key = String(msg?.chat?.id || msg?.from?.id || 'unknown');
  const chatId = String(msg?.chat?.id || '');
  const messageId = Number(msg?.message_id || 0);
  if (persist && chatId && messageId) {
    db.enqueueTelegramIncomingMessage.run(chatId, messageId, JSON.stringify(msg));
  }
  const previous = incomingMessageQueues.get(key) || Promise.resolve();
  const task = previous.catch(() => {}).then(async () => {
    // A scheduled retry can become stale while it waits behind the live update
    // for the same chat. Do not execute it after that live update succeeded.
    if (!persist && chatId && messageId &&
        !db.getTelegramIncomingMessage.get(chatId, messageId)) return;
    if(db.deliveryHeld.get('incoming',chatId+':'+messageId))return;
    try {
      const result = await handleIncomingMessageWithRetry(msg);
      if (chatId && messageId) {
        db.completeTelegramIncomingMessage.run(chatId, messageId);
      }
      return result;
    } catch (error) {
      if (chatId && messageId && db.getTelegramIncomingMessage.get(chatId, messageId)) {
        const queued = db.getTelegramIncomingMessage.get(chatId, messageId);
        const attempts = Number(queued?.attempts || 0) + 1;
        const delaySeconds = deliveryRetryDelaySeconds(attempts);
        db.markTelegramIncomingMessageAttempt.run(
          tgError(error).slice(0, 1000),
          `+${delaySeconds} seconds`,
          chatId,
          messageId
        );
        if (attempts >= 3) {
          operationalAlert(
            `tg-incoming-${chatId}-${messageId}`,
            `Входящее сообщение Telegram не обработано после ${attempts} попыток`,
            tgError(error)
          ).catch(() => {});
        }
      }
      throw error;
    }
  });
  incomingMessageQueues.set(key, task);
  task.finally(() => {
    if (incomingMessageQueues.get(key) === task) incomingMessageQueues.delete(key);
  }).catch(() => {});
  return task;
}

async function processIncomingRetryQueue() {
  if (shuttingDown || incomingRetryRunning || !tgEnabled()) return;
  incomingRetryRunning = true;
  try {
    const queuedMessages = db.getPendingTelegramIncomingMessages.all(20);
    for (const queued of queuedMessages) {
      if (shuttingDown) break;
      let message;
      try {
        message = JSON.parse(queued.payload);
      } catch {
        db.completeTelegramIncomingMessage.run(queued.chat_id, queued.message_id);
        continue;
      }
      await queueIncomingMessage(message, { persist: false }).catch(() => {});
    }
  } catch (error) {
    deliveryStats.lastError = tgError(error);
    console.error('[TG private] incoming retry queue:', tgError(error));
  } finally {
    incomingRetryRunning = false;
  }
}

async function forwardOperatorMessage(msg, ticket, thread, operator, {inboxTarget=null} = {}) {
  const incomingKey = `${msg.chat.id}:${msg.message_id}`;
  if (incomingMessages.has(incomingKey) ||
      db.getMessageByTelegramDestination.get(String(msg.chat.id), msg.message_id)) {
    deliveryStats.incomingDuplicates++;
    return;
  }
  incomingMessages.add(incomingKey);
  try {
    const rawText = msg.text || msg.caption || null;
    let type = 'text';
    let fileUrl = null;
    let fileName = null;
    let fileMime = null;
    if (msg.photo || msg.video || msg.document || msg.voice || msg.audio || msg.animation || msg.video_note) {
      const file = await downloadFile(msg);
      if (file) {
        fileUrl = file.url;
        fileName = file.name;
        fileMime = file.mime;
        type = file.type;
      } else {
        deliveryStats.mediaFailures++;
        await operationalAlert(
          `tg-media-${ticket.id}`,
          `Не удалось получить файл оператора (тикет ${shortId(ticket)})`,
          `Telegram message_id=${msg.message_id}`
        );
        await bot.sendMessage(
          inboxTarget?msg.chat.id:thread.chat_id,
          '⚠️ Файл не доставлен клиенту. Отправьте его повторно или как документ.',
          inboxTarget?{}:{ message_thread_id: thread.thread_id }
        );
      }
    }
    if (!rawText && !fileUrl) return;
    const current=db.getTicketById.get(ticket.id);
    if(!current||current.status!=='open'||!isAuthorized(operator.telegram_user_id)||!ticketAccessible(current,operator.telegram_user_id)){
      await bot.sendMessage(msg.chat.id,'Обращение закрыто или доступ изменён. Ответ не отправлен.');return;
    }

    // Telegram Reply selects the destination only. The customer receives a
    // regular support message, without the operator's routing quote.
    const replyToId = null;
    const replyMessage = null;
    const id = uuidv4();
    db.saveMessage.run(
      id,
      ticket.id,
      'support',
      operator.display_name,
      rawText,
      type,
      fileUrl,
      fileName,
      fileMime,
      msg.message_id,
      replyToId
    );
    db.updateTelegramDelivery.run(String(msg.chat.id), msg.message_id, id);
    if(inboxTarget){
      if(SINGLE_DIALOG)supportDialogs.remember(msg.chat.id,msg.message_id,ticket.id,operator.telegram_user_id,'response',inboxTarget.message_id,id,msg.media_group_id?String(msg.media_group_id):null);
      else supportInbox.remember(msg.chat.id,msg.message_id,inboxTarget.message_id,operator.telegram_user_id,msg.media_group_id?String(msg.media_group_id):null,id);
    }
    if(SINGLE_DIALOG){
      // Persistence, not the customer's receipt, gates operator-chat cleanup.
      supportDialogs.answered(db.getMessageById.get(id));
      scheduleDeliveryQueue(0);
      supportDialogs.cleanup(ticket.id).catch(()=>{});
    }
    const message = {
      id,
      ticket_id: ticket.id,
      sender: 'support',
      sender_name: operator.display_name,
      content: rawText,
      message_type: type,
      file_url: fileUrl,
      file_name: fileName,
      file_mime: fileMime,
      created_at: new Date().toISOString(),
      reply_to_id: replyToId,
      reply_to_content: replyMessage?.content || null,
      reply_to_sender_name: replyMessage?.sender_name || null,
      reply_to_type: replyMessage?.message_type || null,
      reply_to_file_name: replyMessage?.file_name || null
    };
    db.markSupportRead.run(ticket.id);
    clearTicketReminders(ticket.id).catch(error => {
      console.warn('[TG private] clear answered reminders:', tgError(error));
    });
    lifecycle.cancelOperatorWait?.(ticket.id);
    io?.to(`ticket:${ticket.id}`).emit('message', message);
    io?.to('admin').emit('admin_new_message', { ticketId: ticket.id, message });
    io?.to('admin').emit('admin_tickets', db.getTicketsForAdmin.all());

    // Client delivery is independent from the operator transcript. A slow or
    // failed Rich-message edit must never hold back an operator's response.
    deliverCustomerReply(ticket, message).catch(error => {
      console.error('[TG private] customer delivery:', tgError(error));
    });

    if (ticket.source !== 'telegram') {
      // Re-emit from the durable DB record until the web client confirms it
      // rendered the reply. This path does not depend on the Rich card.
      db.markWebDeliveryAttempt.run('+2 seconds', id);
      scheduleDeliveryQueue(2 * 1000);
    }

    if(SINGLE_DIALOG&&sharedTickets()){
      refreshTicketDialog(ticket.id).catch(error=>console.warn('[TG private] shared transcript:',tgError(error)));
    }else if (type === 'text') {
      publishTicketTranscript(ticket, thread).catch(error => {
        console.warn('[TG private] operator transcript refresh:', tgError(error));
      });
    } else {
      moveTicketTranscriptBelowMedia(ticket, thread)
        .then(() => publishTicketTranscript(ticket, thread))
        .catch(error => console.warn('[TG private] operator media transcript:', tgError(error)));
    }
    await setTopicStatus(thread, ticket, cfg().telegramOpenEmoji).catch(() => {});
    push.send(ticket.id, rawText || fileName || 'Новое сообщение').catch(() => {});
  } finally {
    incomingMessages.delete(incomingKey);
  }
}

function publicUploadPath(fileUrl) {
  if (!fileUrl || typeof fileUrl !== 'string' || !fileUrl.startsWith('/uploads/')) return null;
  let relative;
  try {
    relative = decodeURIComponent(fileUrl.slice('/uploads/'.length));
  } catch {
    return null;
  }
  if (!relative || relative !== path.basename(relative) || relative.includes('\0')) return null;
  const uploadsDir = path.resolve(process.env.UPLOADS_DIR || path.join(__dirname, '../public/uploads'));
  const filePath = path.resolve(uploadsDir, relative);
  return filePath.startsWith(`${uploadsDir}${path.sep}`) ? filePath : null;
}

async function sendWithDocumentFallback(primary, chatId, filePath, options) {
  try {
    return await primary();
  } catch (error) {
    const message = tgError(error).toLowerCase();
    if (message.includes('wrong file identifier') ||
        message.includes('photo_invalid') ||
        message.includes('failed to get http url content') ||
        message.includes('bad request')) {
      return bot.sendDocument(chatId, filePath, options);
    }
    throw error;
  }
}

async function sendMessageToThread(ticket, message, thread) {
  if(SINGLE_DIALOG)return supportDialogs.sync(ticket,thread.operator_id,{notify:message.sender==='user'});
  const options = {
    message_thread_id: thread.thread_id,
    ...(message.sender === 'user'
      ? { reply_markup: ticketKeyboard(ticket, ticket.status === 'closed' ? 'closed' : 'open') }
      : {})
  };
  const filePath = publicUploadPath(message.file_url);
  const content = String(message.content || '').trim();
  if (message.message_type === 'text') {
    return publishTicketTranscript(ticket, thread);
  }

  const transcriptWasMoved = await moveTicketTranscriptBelowMedia(ticket, thread);
  const captionPrefix = message.sender === 'user'
    ? `👤 ${ticket.user_name || 'Клиент'}`
    : `↩️ ${message.sender_name || cfg().supportName}`;
  const caption = `${captionPrefix}${content ? `\n\n${content}` : ''}`.slice(0, 1000);
  try {
    let sent;
    if (message.message_type === 'image' && filePath) {
      sent = await sendWithDocumentFallback(
        () => bot.sendPhoto(thread.chat_id, filePath, { ...options, caption }),
        thread.chat_id,
        filePath,
        { ...options, caption }
      );
    } else if (message.message_type === 'video' && filePath) {
      sent = await sendWithDocumentFallback(
        () => bot.sendVideo(thread.chat_id, filePath, { ...options, caption }),
        thread.chat_id,
        filePath,
        { ...options, caption }
      );
    } else if (message.message_type === 'audio' && filePath) {
      sent = await sendWithDocumentFallback(
        () => bot.sendAudio(thread.chat_id, filePath, { ...options, caption }),
        thread.chat_id,
        filePath,
        { ...options, caption }
      );
    } else if (filePath) {
      sent = await bot.sendDocument(thread.chat_id, filePath, { ...options, caption });
    } else {
      throw new Error('Attachment file is unavailable');
    }
    await publishTicketTranscript(ticket, thread);
    return sent;
  } catch (error) {
    if (transcriptWasMoved) {
      publishTicketTranscript(ticket, thread).catch(recoveryError => {
        console.warn('[TG private] transcript recovery:', tgError(recoveryError));
      });
    }
    throw error;
  }
}

async function sendMessageToCustomer(ticket, message) {
  const chatId = String(ticket.telegram_customer_chat_id || ticket.telegram_customer_id || '');
  if (!chatId) throw new Error('Telegram customer chat is unavailable');
  const filePath = publicUploadPath(message.file_url);
  const content = String(message.content || '').trim();
  const options = {};
  if (message.message_type === 'text') {
    // Rich messages are excellent for the operator's single transcript card,
    // but this is the actual customer delivery path. Use Telegram's stable
    // sendMessage endpoint here: a Rich API transport hiccup must never make
    // an operator reply appear to be sent when the customer did not receive it.
    return bot.sendMessage(
      chatId,
      `👨‍💻 ${message.sender_name || cfg().supportName}\n\n${content.slice(0, 3900)}`,
      options
    );
  }
  const caption = content.slice(0, 1000);
  if (message.message_type === 'image' && filePath) {
    return sendWithDocumentFallback(
      () => bot.sendPhoto(chatId, filePath, { ...options, caption }),
      chatId,
      filePath,
      { ...options, caption }
    );
  }
  if (message.message_type === 'video' && filePath) {
    return sendWithDocumentFallback(
      () => bot.sendVideo(chatId, filePath, { ...options, caption }),
      chatId,
      filePath,
      { ...options, caption }
    );
  }
  if (message.message_type === 'audio' && filePath) {
    return sendWithDocumentFallback(
      () => bot.sendAudio(chatId, filePath, { ...options, caption }),
      chatId,
      filePath,
      { ...options, caption }
    );
  }
  if (filePath) return bot.sendDocument(chatId, filePath, { ...options, caption });
  throw new Error('Attachment file is unavailable');
}

function customerDeliveryChatId(ticket, message) {
  return String(
    ticket?.telegram_customer_chat_id ||
    ticket?.telegram_customer_id ||
    message?.telegram_customer_chat_id ||
    message?.telegram_customer_id ||
    ''
  );
}

function queueOperatorMessageCleanup(message) {
  if(SINGLE_DIALOG){
    const queued=supportDialogs.answered(message);
    if(message?.ticket_id)refreshTicketDialog(message.ticket_id).catch(()=>{});
    if(queued)scheduleDeliveryQueue(0);
    return queued;
  }
  const inboxCleanup=supportInbox.answered(message);
  if(inboxCleanup){scheduleDeliveryQueue(0);return true;}
  if (message?.message_type !== 'text' || !message?.ticket_id ||
      !message?.telegram_chat_id || !message?.telegram_message_id) return false;
  db.enqueueOperatorMessageCleanup.run(
    message.id,
    message.ticket_id,
    String(message.telegram_chat_id),
    Number(message.telegram_message_id)
  );
  scheduleDeliveryQueue(0);
  return true;
}

// Socket.IO emission is not a delivery receipt: mobile Telegram webviews can
// lose it. This is called only after the client rendered the persisted reply.
function confirmWebCustomerDelivery(ticketId, messageId) {
  const message = db.getMessageById.get(messageId);
  if (!message || message.ticket_id !== ticketId || message.sender !== 'support') return false;
  db.markWebMessageDelivered.run(ticketId, messageId);
  queueOperatorMessageCleanup(db.getMessageById.get(messageId));
  return true;
}

async function waitForCustomerDeliverySlot(chatId) {
  const waitMs = Math.max(0, Number(customerDeliveryNextAt.get(chatId) || 0) - Date.now());
  if (waitMs) await wait(waitMs);
}

async function deliverCustomerReplyNow(ticket, message, chatId) {
  const settings = cfg();
  const fresh = db.getTicketById.get(ticket?.id || message?.ticket_id);
  if (!tgEnabled() || !settings.telegramCustomerEnabled ||
      !settings.telegramCustomerDeliverReplies || fresh?.source !== 'telegram' ||
      (fresh?.status !== 'open'&&!closureDelivery.pending(fresh?.id)) || closingCustomerTickets.has(fresh.id) ||
      message?.sender !== 'support') {
    return null;
  }
  if(fresh.status==='closed'&&!validClosure.get(fresh.id))return null;
  const saved = db.getMessageById.get(message.id) || message;
  if(db.deliveryHeld.get('customer',String(saved.id)))return null;
  if (saved.telegram_customer_message_id || customerDeliveryMessages.has(saved.id)) {
    return saved.telegram_customer_message_id || null;
  }
  const oldestPending = db.getNextTelegramCustomerReply.get(fresh.id);
  if (oldestPending && oldestPending.id !== saved.id) {
    return null;
  }
  customerDeliveryMessages.add(saved.id);
  try {
    await waitForCustomerDeliverySlot(chatId);
    if(db.getTicketById.get(fresh.id)?.status!=='open'&&(!closureDelivery.pending(fresh.id)||!validClosure.get(fresh.id)))return null;
    const sent = await sendMessageToCustomer(fresh, saved);
    if (!sent?.message_id) throw new Error('Telegram did not confirm customer delivery');
    db.updateTelegramCustomerDelivery.run(sent.message_id, saved.id);
    const current = db.getTicketById.get(fresh.id);
    if ((current?.status !== 'open'&&!closureDelivery.pending(fresh.id)) || closingCustomerTickets.has(fresh.id)) {
      await deleteTelegramMessage(
        String(fresh.telegram_customer_chat_id),
        sent.message_id
      );
      return null;
    }
    customerDeliveryNextAt.set(chatId, Date.now() + TELEGRAM_CUSTOMER_SEND_INTERVAL_MS);
    queueOperatorMessageCleanup(db.getMessageById.get(saved.id));
    deliveryStats.customerDelivered++;
    deliveryStats.lastSuccessAt = new Date().toISOString();
    return sent.message_id;
  } catch (error) {
    const attempts = Number(saved.telegram_customer_attempts || 0) + 1;
    const delaySeconds = Math.max(
      deliveryRetryDelaySeconds(attempts),
      telegramRetryAfterSeconds(error)
    );
    customerDeliveryNextAt.set(chatId, Date.now() + delaySeconds * 1000);
    db.markTelegramCustomerAttempt.run(
      tgError(error).slice(0, 1000),
      `+${delaySeconds} seconds`,
      saved.id
    );
    scheduleDeliveryQueue(delaySeconds * 1000 + 250);
    deliveryStats.customerFailed++;
    deliveryStats.lastError = tgError(error);
    if (attempts >= 3) {
      await operationalAlert(
        `tg-customer-delivery-${saved.id}`,
        `Ответ не доставлен Telegram-клиенту после ${attempts} попыток`,
        `Тикет ${shortId(fresh)}: ${tgError(error)}`
      );
    }
    throw error;
  } finally {
    customerDeliveryMessages.delete(saved.id);
  }
}

function deliverCustomerReply(ticket, message) {
  const chatId = customerDeliveryChatId(ticket, message);
  if (!chatId) return deliverCustomerReplyNow(ticket, message, chatId);
  const previous = customerDeliveryQueues.get(chatId) || Promise.resolve();
  const queued = previous.catch(() => {}).then(() =>
    deliverCustomerReplyNow(ticket, message, chatId)
  );
  customerDeliveryQueues.set(chatId, queued);
  queued.finally(() => {
    if (customerDeliveryQueues.get(chatId) === queued) customerDeliveryQueues.delete(chatId);
  }).catch(() => {});
  return queued;
}

function operatorDialogModel(ticket,{view='dialog'}={}) {
  if(view.startsWith('files:'))return dialogFilesModel(ticket,Number(view.slice(6))||0);
  const content=ticketTranscriptModel(ticket);
  const latest=db.db.prepare("SELECT sender FROM messages WHERE ticket_id=? AND sender!='system' AND COALESCE(is_auto,0)=0 ORDER BY created_at DESC,rowid DESC LIMIT 1").get(ticket.id);
  const counts=db.db.prepare(`SELECT COUNT(*) total,
    COALESCE(SUM(CASE WHEN CASE WHEN ?='telegram' THEN telegram_customer_message_id IS NULL ELSE web_delivered_at IS NULL END THEN 1 ELSE 0 END),0) pending,
    COALESCE(SUM(CASE WHEN telegram_customer_message_id IS NULL AND telegram_customer_last_error IS NOT NULL THEN 1 ELSE 0 END),0) failed
    FROM messages WHERE ticket_id=? AND sender='support' AND COALESCE(is_auto,0)=0`).get(ticket.source,ticket.id);
  const label=supportDeliveryStatus({source:ticket.source,online:!!lifecycle.isCustomerInChat?.(ticket.id),
    pending:counts.pending,total:counts.total,failed:ticket.source==='telegram'?counts.failed:0,waitingForOperator:latest?.sender==='user'});
  const fallback=label+'\n\n'+content.fallback;
  const rows=ticketKeyboard(ticket,ticket.assigned_operator_id?'open':'unassigned').inline_keyboard;
  const closing=closeRequests.pending(ticket.id);
  const closingBlocks=closing?[paragraph(`⏳ Клиенту предложено завершить обращение. Автоматическое закрытие в ${transcriptClock(new Date(closing.deadline).toISOString())}, если клиент не продолжит разговор.`)]:[];
  return richPanel({blocks:[...label.split('\n').map((line,index)=>paragraph(index===0?{type:'bold',text:line}:line)),...closingBlocks,divider(),...content.rich.blocks],rows,
    markdown:label.split('\n').map((line,index)=>index===0?'**'+markdownEscape(line)+'**':'_'+markdownEscape(line)+'_').join('\n\n')+'\n\n'+content.markdown,fallback});
}

async function refreshTicketDialog(ticketId) {
  if(!SINGLE_DIALOG||!tgEnabled())return;
  const ticket=db.getTicketById.get(ticketId);if(!ticket||ticket.status!=='open')return;
  const rows=db.db.prepare('SELECT operator_id FROM telegram_operator_dialogs WHERE ticket_id=? AND message_id IS NOT NULL').all(ticketId);
  for(const row of rows)await supportDialogs.sync(ticket,row.operator_id);
}

const serverMetrics=createServerMetrics();
const livePanels=createLivePanels(db.db);

function panelModelFor(operator,view='home',page=0){
  if(view==='system'||view==='confirm-clear')return controlCenterModel();
  if(view.startsWith('list:'))return ticketListModel(operator,view.slice(5),page);
  return dashboardModel(operator);
}

async function refreshOperatorPanels(){
  if(!tgEnabled()||shuttingDown||livePanelsRefreshing)return;
  livePanelsRefreshing=true;
  try{for(const row of livePanels.due()){
    if(!isAuthorized(row.operator_id))continue;
    const operator=db.getTelegramOperator.get(row.operator_id);if(!operator?.active)continue;
    try{const model=panelModelFor(operator,row.view,row.page);await updateOperatorDashboard(operator,model,{background:true,expectedView:row.view,expectedPage:row.page});}
    catch(error){livePanels.failed(row.operator_id,Math.max(15000,telegramRetryAfterSeconds(error)*1000));}
  }}finally{livePanelsRefreshing=false;}
}

const supportDialogs=createSupportDialogs({
  db,shared:sharedTickets,enabled:tgEnabled,authorized:isAuthorized,send:sendRichOrText,edit:editRichOrDisable,
  model:operatorDialogModel,keyboard:ticketKeyboard,remove:deleteTelegramMessage,
  removeTopic:(chat,id)=>bot.deleteForumTopic(chat,id),expired:cleanupExpired,
  retryDelay:(attempt,error)=>Math.max(deliveryRetryDelaySeconds(attempt),telegramRetryAfterSeconds(error)),
  errorText:tgError,onError:error=>{console.warn('[TG private] dialog:',tgError(error));scheduleDeliveryQueue(3000);}
});

async function forwardSingleDialog(ticket,message) {
  if(message.telegram_message_id||forwardingMessages.has(message.id))return message.telegram_message_id||null;
  forwardingMessages.add(message.id);
  try {
    let fresh=db.getTicketById.get(ticket.id);
    if(!fresh||fresh.status!=='open')return null;
    const operators=await registeredAuthorizedOperators({discover:true});
    if(!sharedTickets()&&!fresh.assigned_operator_id&&operators.length===1&&cfg().telegramAutoAssignSingleOperator) {
      db.assignTicketIfUnassigned.run(operators[0].telegram_user_id,fresh.id);fresh=db.getTicketById.get(fresh.id);
    }
    const recipients=!sharedTickets()&&fresh.assigned_operator_id?operators.filter(op=>String(op.telegram_user_id)===String(fresh.assigned_operator_id)):operators;
    if(!recipients.length)return null;
    let delivered=null;
    for(const op of recipients)delivered=await supportDialogs.sync(fresh,op.telegram_user_id,{notify:message.sender==='user'});
    if(delivered?.message_id){db.updateTelegramDelivery.run(String(recipients.at(-1).telegram_user_id),delivered.message_id,message.id);deliveryStats.delivered++;}
    return delivered?.message_id||null;
  }catch(error) {
    const attempts=Number(message.telegram_attempts||0)+1,delay=deliveryRetryDelaySeconds(attempts);
    db.markTelegramAttempt.run(tgError(error).slice(0,1000),'+'+delay+' seconds',message.id);scheduleDeliveryQueue(delay*1000);throw error;
  }finally{forwardingMessages.delete(message.id);}
}

async function reconcileDialogCleanup() {
  if(!tgEnabled())return;
  const closed=db.db.prepare(`SELECT DISTINCT t.* FROM tickets t WHERE t.status='closed' AND (
    EXISTS(SELECT 1 FROM telegram_ticket_threads th WHERE th.ticket_id=t.id) OR
    EXISTS(SELECT 1 FROM telegram_ticket_notifications n WHERE n.ticket_id=t.id) OR
    EXISTS(SELECT 1 FROM telegram_operator_dialogs d WHERE d.ticket_id=t.id AND d.message_id IS NOT NULL)) LIMIT 50`).all();
  for(const ticket of closed)await supportDialogs.close(ticket);
  await supportDialogs.retry();
}

function dialogFilesModel(ticket,requestedPage=0) {
  const files=db.getMessages.all(ticket.id).filter(m=>m.file_url).reverse();
  const size=6,maxPage=Math.max(0,Math.ceil(files.length/size)-1),page=Math.max(0,Math.min(requestedPage,maxPage));
  const blocks=[heading('Вложения · '+(ticket.user_name||'Клиент')),paragraph(`Всего: ${files.length} · страница ${page+1}/${maxPage+1}`)];
  const rows=[];
  for(const file of files.slice(page*size,(page+1)*size)){
    blocks.push(paragraph([{type:'bold',text:file.file_name||transcriptAttachmentLabel(file)},` · ${file.sender==='user'?'клиент':'поддержка'}`]));
    const actions=[{text:'Открыть',callback_data:'dialogfile:'+file.id},{text:'Ответить',callback_data:'dialogreply:'+file.id}];
    blocks.push({type:'buttons',buttons:actions});rows.push(actions);
  }
  if(!files.length)blocks.push(paragraph('Вложений пока нет'));
  const navigation=[];
  if(page>0)navigation.push({text:'← Назад',callback_data:`dialogfiles:${ticket.id}:${page-1}`});
  if(page<maxPage)navigation.push({text:'Дальше →',callback_data:`dialogfiles:${ticket.id}:${page+1}`});
  const bottom=[...(navigation.length?[navigation]:[]),[{text:'К диалогу',callback_data:'ticketmain:'+ticket.id}]];
  const fallback=['Вложения · '+ticket.user_name,...files.slice(page*size,(page+1)*size).map(m=>m.file_name||transcriptAttachmentLabel(m))].join('\n');
  const model=richPanel({blocks,rows:bottom,markdown:fallback,fallback});
  model.replyMarkup={inline_keyboard:[...rows,...bottom]};return model;
}

async function dialogAttachmentAction(query,operator,answer) {
  const action=String(query.data),single=action.startsWith('dialogfile:');
  const file=single?db.getMessageById.get(action.slice('dialogfile:'.length)):null;
  const [,ticketId,page]=action.split(':');
  const ticket=db.getTicketById.get(single?(file?.ticket_id||''):ticketId);
  if(!ticket||ticket.status!=='open'){await answer({text:'Обращение закрыто',show_alert:true});return;}
  if(!ticketAccessible(ticket,operator.telegram_user_id)){await answer({text:'Обращение у другого оператора',show_alert:true});return;}
  if(!single){
    await answer();supportDialogs.setView(ticket.id,operator.telegram_user_id,'files:'+Math.max(0,Number(page)||0));
    await supportDialogs.sync(ticket,operator.telegram_user_id);return;
  }
  const localPath=publicUploadPath(file?.file_url);
  if(!localPath||!fs.existsSync(localPath)){await answer({text:'Файл недоступен',show_alert:true});return;}
  await answer();
  supportDialogs.retire(ticket.id,operator.telegram_user_id,'preview');await supportDialogs.cleanup();
  const rows=[[{text:'Ответить / отправить файл',callback_data:'dialogreply:'+file.id}],[{text:'Убрать вложение',callback_data:'dialoghide:'+ticket.id}]];
  const title=file.file_name||transcriptAttachmentLabel(file),text=file.content||'Вложение';
  const options={caption:(text||title).slice(0,1000),disable_notification:true,reply_markup:{inline_keyboard:rows}};
  let sent;
  const base=String(process.env.PUBLIC_URL||'').replace(/\/$/,'');
  const mediaType=({image:'photo',video:'video',audio:'audio'})[file.message_type]||'document';
  if(base&&richMessagesAvailable&&richBlocksAvailable){
    const media={type:mediaType,[mediaType]:{type:mediaType,media:base+file.file_url}};
    const model=richPanel({blocks:[heading(title,4),media,paragraph(text)],rows,fallback:title+'\n'+text});
    try{sent=await bot.sendRichMessage(query.message.chat.id,model.rich,{disable_notification:true,reply_markup:{inline_keyboard:[]}});}
    catch(error){
      // A rejected media block says nothing about support for native menu buttons.
      if(Number(error?.response?.body?.error_code)!==400)throw error;
    }
  }
  if(!sent){
    if(file.message_type==='image')sent=await sendWithDocumentFallback(()=>bot.sendPhoto(query.message.chat.id,localPath,options),query.message.chat.id,localPath,options);
    else if(file.message_type==='video')sent=await sendWithDocumentFallback(()=>bot.sendVideo(query.message.chat.id,localPath,options),query.message.chat.id,localPath,options);
    else if(file.message_type==='audio')sent=await sendWithDocumentFallback(()=>bot.sendAudio(query.message.chat.id,localPath,options),query.message.chat.id,localPath,options);
    else sent=await bot.sendDocument(query.message.chat.id,localPath,options);
  }
  supportDialogs.remember(query.message.chat.id,sent.message_id,ticket.id,operator.telegram_user_id,'preview',file.id);
  scheduleDeliveryQueue(3000);
}

const supportInbox=createSupportInbox({
  db,shared:sharedTickets, send:sendSupportInboxMessage,
  enabled:()=>tgEnabled()&&cfg().telegramForwardUserMessages,
  authorized:isAuthorized,
  operators:()=>db.getActiveTelegramOperators.all(),
  retryDelay:(attempt,error)=>Math.max(deliveryRetryDelaySeconds(attempt),telegramRetryAfterSeconds(error)),
  onError:error=>{console.warn('[TG private] support inbox:',tgError(error));scheduleDeliveryQueue(1000);},
  remove:deleteTelegramMessage, expired:cleanupExpired
});

function supportReplyTarget(msg) {
  if(!isAuthorized(msg.from?.id)||msg.chat?.type!=='private')return null;
  return (SINGLE_DIALOG?supportDialogs.target(msg):null)||supportInbox.target(msg);
}

async function sendSupportInboxMessage(ticket,message,chatId,remember) {
  const prefix=`👤 ${ticket.user_name||'Клиент'} · #${shortId(ticket)}`;
  const content=String(message.content||'');
  const options={disable_notification:false,reply_markup:{inline_keyboard:[[
    {text:'Ответить',callback_data:'reply:'+message.id}
  ]]}};
  let sent;
  let remaining=content;
  const file=publicUploadPath(message.file_url);
  if(message.message_type!=='text') {
    if(!file)throw Error('Attachment file is unavailable');
    const caption=prefix+'\n\n'+content.slice(0,900-prefix.length);
    remaining=content.slice(900-prefix.length);
    if(message.message_type==='image')sent=await sendWithDocumentFallback(()=>bot.sendPhoto(chatId,file,{...options,caption}),chatId,file,{...options,caption});
    else if(message.message_type==='video')sent=await sendWithDocumentFallback(()=>bot.sendVideo(chatId,file,{...options,caption}),chatId,file,{...options,caption});
    else if(message.message_type==='audio')sent=await sendWithDocumentFallback(()=>bot.sendAudio(chatId,file,{...options,caption}),chatId,file,{...options,caption});
    else sent=await bot.sendDocument(chatId,file,{...options,caption});
    remember(sent.message_id);
  }
  if(message.message_type==='text'||remaining) {
    do {
      const chunk=remaining.slice(0,3500);remaining=remaining.slice(3500);
      sent=await sendRichOrText(chatId,`**${markdownEscape(prefix)}**\n\n${markdownEscape(chunk||'Сообщение клиента')}`,options,prefix+'\n\n'+(chunk||'Сообщение клиента'));
      remember(sent.message_id);
    }while(remaining);
  }
  return sent;
}

async function beginSupportInboxReply(query,operator,answer) {
  const target=supportInbox.source(query.message.chat.id,query.message.message_id,operator.telegram_user_id);
  if(!target||query.data!=='reply:'+target.message_id) {
    await answer({text:'Сообщение недоступно. Выберите другое входящее сообщение.',show_alert:true});return;
  }
  const source=db.getMessageById.get(target.message_id),ticket=source&&db.getTicketById.get(source.ticket_id);
  return sendSupportReplyPrompt(query,operator,answer,ticket,source);
}

async function sendSupportReplyPrompt(query,operator,answer,ticket,source) {
  if(!ticket||ticket.status!=='open'){await answer({text:'Тикет закрыт',show_alert:true});return;}
  if(!ticketAccessible(ticket,operator.telegram_user_id)) {
    await answer({text:'Тикет назначен другому оператору',show_alert:true});return;
  }
  await answer();
  await claimAndOpenTicket(ticket.id,operator.telegram_user_id);
  if(SINGLE_DIALOG) {
    await supportDialogs.prompt(ticket,operator.telegram_user_id,source,()=>bot.sendMessage(query.message.chat.id,
      `Ответ для ${ticket.user_name} · #${shortId(ticket)}. Напишите сообщение или прикрепите фото, видео, голосовое либо файл.`,
      {reply_markup:{force_reply:true,input_field_placeholder:'Ответ или вложение для этого клиента'},disable_notification:true}));
    scheduleDeliveryQueue(1000);return;
  }
  const thread=db.getTelegramThreadByDestination.get(String(query.message.chat.id),Number(query.message.message_thread_id||0));
  const options={reply_markup:{force_reply:true,input_field_placeholder:'Напишите ответ или прикрепите фото'}};
  if(thread?.ticket_id===ticket.id&&String(thread.operator_id)===String(operator.telegram_user_id))options.message_thread_id=thread.thread_id;
  const sent=await bot.sendMessage(query.message.chat.id,
    `Ответ для ${ticket.user_name} · #${shortId(ticket)}. Напишите сообщение или прикрепите фото/файл в ответ на эту подсказку.`,options);
  supportInbox.remember(query.message.chat.id,sent.message_id,source.id,operator.telegram_user_id);
}

function publishSupportInbox(ticket,message) {
  if(message.sender==='user')supportInbox.publish(ticket,message).catch(error=>{
    console.warn('[TG private] support inbox enqueue:',tgError(error));scheduleDeliveryQueue(1000);
  });
}

async function forwardMessage(ticket, message, options = {}) {
  if(db.deliveryHeld.get('operator',String(message.id)))return null;
  const settings = cfg();
  if (!tgEnabled()) return null;
  if (message.sender === 'user' && !settings.telegramForwardUserMessages) return null;
  if (message.sender === 'support' && !settings.telegramForwardAdminMessages) return null;
  if(SINGLE_DIALOG)return forwardSingleDialog(ticket,message);
  publishSupportInbox(db.getTicketById.get(ticket.id)||ticket,message);
  if(sharedTickets()){
    const fresh=db.getTicketById.get(ticket.id);if(!fresh||fresh.status!=='open')return null;
    const operators=await registeredAuthorizedOperators({discover:true});let sent=null;
    for(const op of operators){const thread=await ensurePrivateThread(fresh,op);if(thread)sent=await publishTicketTranscript(fresh,thread);}
    if(sent?.message_id)db.updateTelegramDelivery.run(String(operators.at(-1).telegram_user_id),sent.message_id,message.id);
    return sent?.message_id||null;
  }
  if (message.telegram_message_id || forwardingMessages.has(message.id)) {
    return message.telegram_message_id || null;
  }

  let fresh = db.getTicketById.get(ticket.id);
  if (!fresh || fresh.status === 'closed') return null;
  if (!fresh.assigned_operator_id) {
    const operators = await registeredAuthorizedOperators({ discover: true });
    if (operators.length === 1 && cfg().telegramAutoAssignSingleOperator) {
      await autoAssignTicket(fresh, operators[0], { replay: false, message });
      fresh = db.getTicketById.get(fresh.id);
      const deliveredDuringAssignment = db.getMessageById.get(message.id);
      if (deliveredDuringAssignment?.telegram_message_id) {
        return deliveredDuringAssignment.telegram_message_id;
      }
    } else {
      deliveryStats.unassigned++;
      publishSupportInbox(fresh,message);
      if (message.sender === 'user') {
        for (const operator of operators) {
          await sendAssignmentNotification(fresh, operator, {
            forceNew: false,
            message
          });
        }
      }
      return null;
    }
  }

  const operator = db.getTelegramOperator.get(String(fresh.assigned_operator_id));
  if (!operator || !operator.active || !isAuthorized(operator.telegram_user_id)) {
    db.unassignTicket.run(fresh.id);
    return null;
  }
  publishSupportInbox(fresh,message);
  let thread = db.getTelegramThreadForTicketOperator.get(fresh.id, operator.telegram_user_id);
  if (!thread) thread = await ensurePrivateThread(fresh, operator);
  if (!thread) return null;

  if(db.deliveryHeld.get('operator',String(message.id)))return null;
  forwardingMessages.add(message.id);
  const deliveryStartedAt = Date.now();
  try {
    const sent = await sendMessageToThread(fresh, message, thread);
    if (!sent) throw new Error('Telegram did not confirm delivery');
    db.updateTelegramDelivery.run(String(thread.chat_id), sent.message_id, message.id);
    deliveryStats.delivered++;
    deliveryStats.lastSuccessAt = new Date().toISOString();
    if (message.sender === 'user') {
      setTopicStatus(thread, fresh, settings.telegramWaitEmoji).catch(() => {});
    }
    return sent.message_id;
  } catch (error) {
    if (isThreadNotFound(error)) {
      db.deleteTelegramThread.run(fresh.id, operator.telegram_user_id);
      topicStatus.delete(topicKey(thread.chat_id, thread.thread_id));
      await operationalAlert(
        `tg-thread-${fresh.id}`,
        `Приватная тема тикета ${shortId(fresh)} недоступна`,
        tgError(error)
      );
    }
    const attempts = Number(message.telegram_attempts || 0) + 1;
    const delaySeconds = deliveryRetryDelaySeconds(attempts);
    db.markTelegramAttempt.run(tgError(error).slice(0, 1000), `+${delaySeconds} seconds`, message.id);
    scheduleDeliveryQueue(delaySeconds * 1000 + 250);
    deliveryStats.failed++;
    deliveryStats.lastError = tgError(error);
    if (attempts >= 3) {
      await operationalAlert(
        `tg-delivery-${message.id}`,
        `Сообщение не доставлено оператору после ${attempts} попыток`,
        `Тикет ${shortId(fresh)}: ${tgError(error)}`
      );
    }
    throw error;
  } finally {
    observeLatency('deliveryMs', deliveryStartedAt);
    forwardingMessages.delete(message.id);
  }
}

async function processDeliveryQueue() {
  if (shuttingDown || deliveryRunning || !tgEnabled()) return;
  deliveryRunning = true;
  try {
    const customerReplies = db.getPendingTelegramCustomerReplies.all(20);
    const blockedCustomerTickets = new Set();
    for (const message of customerReplies) {
      if (shuttingDown) break;
      if (blockedCustomerTickets.has(message.ticket_id)) continue;
      const ticket = db.getTicketById.get(message.ticket_id);
      if (!ticket) continue;
      try {
        await deliverCustomerReply(ticket, message);
      } catch {
        blockedCustomerTickets.add(message.ticket_id);
      }
    }
    if (shuttingDown) return;
    await processTicketClosures();
    if(SINGLE_DIALOG)await supportDialogs.retry();
    else {await supportInbox.retry();await supportInbox.cleanup();}
    const messages = db.getPendingPrivateTelegramMessages.all(20);
    for (const message of messages) {
      if (shuttingDown) break;
      const ticket = db.getTicketById.get(message.ticket_id);
      if (!ticket) continue;
      if (Number(message.telegram_attempts || 0) > 0) deliveryStats.retried++;
      await forwardMessage(ticket, message, { fromQueue: true }).catch(() => {});
      await wait(250);
    }
    if (shuttingDown) return;

    const webDeliveries = db.getPendingWebDeliveries.all(20);
    for (const message of webDeliveries) {
      if (shuttingDown) break;
      io?.to(`ticket:${message.ticket_id}`).emit('message', {
        id: message.id,
        ticket_id: message.ticket_id,
        sender: message.sender,
        sender_name: message.sender_name,
        content: message.content,
        message_type: message.message_type,
        file_url: message.file_url,
        file_name: message.file_name,
        file_mime: message.file_mime,
        created_at: message.created_at,
        reply_to_id: message.reply_to_id
      });
      const attempts = Number(message.web_delivery_attempts || 0) + 1;
      const delaySeconds = deliveryRetryDelaySeconds(attempts);
      db.markWebDeliveryAttempt.run(`+${delaySeconds} seconds`, message.id);
    }

    if (shuttingDown) return;
    const operatorCleanupMessages = db.getPendingOperatorMessageCleanup.all(20);
    for (const cleanup of operatorCleanupMessages) {
      if (shuttingDown) break;
      let permanent = cleanupExpired(cleanup.created_at) ? 'Telegram: deletion window of 48 hours expired' : '';
      const removed = !permanent && await deleteTelegramMessage(cleanup.chat_id, cleanup.telegram_message_id, reason => { permanent = reason; });
      if (removed) {
        db.deleteOperatorMessageCleanup.run(cleanup.message_id);
      } else if (permanent) {
        db.blockOperatorMessageCleanup.run(permanent.slice(0, 1000), cleanup.message_id);
      } else {
        const attempts = Number(cleanup.attempts || 0) + 1;
        const delaySeconds = Math.min(900, 15 * (2 ** Math.min(attempts - 1, 6)));
        db.markOperatorMessageCleanupAttempt.run(
          'Telegram did not confirm operator message deletion',
          `+${delaySeconds} seconds`,
          cleanup.message_id
        );
      }
      await wait(150);
    }

    if (shuttingDown) return;
    const cleanupMessages = db.getPendingTelegramCustomerCleanup.all(20);
    for (const cleanup of cleanupMessages) {
      if (shuttingDown) break;
      let permanent = cleanupExpired(cleanup.created_at) ? 'Telegram: deletion window of 48 hours expired' : '';
      const removed = !permanent && await deleteTelegramMessage(cleanup.chat_id, cleanup.message_id, reason => { permanent = reason; });
      if (removed) {
        db.deleteTelegramCustomerCleanup.run(cleanup.chat_id, cleanup.message_id);
      } else if (permanent) {
        db.blockTelegramCustomerCleanup.run(permanent.slice(0, 1000), cleanup.chat_id, cleanup.message_id);
      } else {
        const attempts = Number(cleanup.attempts || 0) + 1;
        const delaySeconds = Math.min(900, 15 * (2 ** Math.min(attempts - 1, 6)));
        db.markTelegramCustomerCleanupAttempt.run(
          'Telegram did not confirm message deletion',
          `+${delaySeconds} seconds`,
          cleanup.chat_id,
          cleanup.message_id
        );
      }
      await wait(150);
    }
    if (!shuttingDown && (messages.length === 20 || customerReplies.length === 20 ||
        webDeliveries.length === 20 || operatorCleanupMessages.length === 20 || cleanupMessages.length === 20 ||
        db.getPendingTelegramCustomerReplies.all(1).length ||
        db.getPendingWebDeliveries.all(1).length ||
        db.getPendingOperatorMessageCleanup.all(1).length)) {
      scheduleDeliveryQueue(1000);
    }
  } catch (error) {
    deliveryStats.lastError = tgError(error);
    console.error('[TG private] delivery queue:', tgError(error));
  } finally {
    deliveryRunning = false;
  }
}

async function replayUnsentMessages(ticket, limit = 30) {
  const messages = db.getUnsentMessagesForTelegram.all(ticket.id, limit);
  for (const message of messages) {
    await forwardMessage(db.getTicketById.get(ticket.id), message, { fromQueue: true }).catch(() => {});
    await wait(250);
  }
  if (messages.length === limit) {
    const thread = db.getTelegramThreadForTicket.get(ticket.id);
    if (thread&&!SINGLE_DIALOG) {
      await bot.sendMessage(
        thread.chat_id,
        '⚠️ Более старая история доступна в Mini App.',
        { message_thread_id: thread.thread_id }
      ).catch(() => {});
    }
    scheduleDeliveryQueue(250);
  }
}

async function closeTicketFromTelegram(ticket){
  const startedAt=Date.now();db.closeTicket.run(ticket.id);lifecycle.cancelOperatorWait?.(ticket.id);
  io?.to(`ticket:${ticket.id}`).emit('ticket_closed',{by:'support'});
  io?.to('admin').emit('admin_ticket_status',{ticketId:ticket.id,status:'closed'});
  io?.to('admin').emit('admin_tickets',db.getTicketsForAdmin.all());
  await notifyTicketClosed(db.getTicketById.get(ticket.id));observeLatency('closeMs',startedAt);
}

async function processTicketClosures(options={}){
  if(shuttingDown)return 0;
  retireOldClosures.run();
  return closureDelivery.process(async row=>{
    const ticket=db.getTicketById.get(row.ticket_id);if(!ticket||ticket.status!=='closed')return 'superseded';
    if(SINGLE_DIALOG)await supportDialogs.close(ticket);
    if(ticket.source==='telegram'){
      if(!tgEnabled())return false;
      if(!validClosure.get(ticket.id))return 'superseded';
      const pending=db.db.prepare("SELECT COUNT(*) n FROM messages WHERE ticket_id=? AND sender='support' AND COALESCE(is_auto,0)=0 AND telegram_customer_message_id IS NULL").get(ticket.id).n;
      if(pending)return false;
    }
    return applyTicketClosed(ticket,{customerReason:row.reason,extraMessageIds:JSON.parse(row.extra_ids)});
  },options);
}
async function notifyTicketClosed(ticket,{customerReason=cfg().telegramCustomerClosedBySupportText,extraMessageIds=[]}={}){
  closureDelivery.enqueue(ticket,customerReason,extraMessageIds);
  if(SINGLE_DIALOG)await supportDialogs.close(ticket);
  scheduleDeliveryQueue(0);
  return processTicketClosures({ticketId:ticket.id});
}

async function applyTicketClosed(ticket, {
  customerReason = cfg().telegramCustomerClosedBySupportText,
  extraMessageIds = []
} = {}) {
  const thread = db.getTelegramThreadForTicket.get(ticket.id);
  const fresh = db.getTicketById.get(ticket.id) || ticket;
  clearTicketReminders(ticket.id).catch(error => {
    console.warn('[TG private] clear closed reminders:', tgError(error));
  });
  if (fresh.source === 'telegram' && fresh.telegram_customer_chat_id) {
    const sent=await showClosedCustomerLauncher(fresh,customerReason,{extraMessageIds});
    if(sent==='superseded')return sent;
    if(!sent)return false;
  }
  if (thread&&!SINGLE_DIALOG) {
    await setTopicStatus(thread, fresh, cfg().telegramClosedEmoji).catch(() => {});
    await publishTicketTranscript(fresh, thread).catch(() => {});
    if (cfg().telegramCloseTopicOnClose) {
      await bot.closeForumTopic(thread.chat_id, thread.thread_id).catch(() => {});
    }
  }
  db.closeTelegramThreadsForTicket.run(ticket.id);
  const operator = fresh.assigned_operator_id
    ? db.getTelegramOperator.get(String(fresh.assigned_operator_id))
    : null;
  await updateAssignmentNotifications(fresh, operator);
  if(cfg().telegramCleanupClosedTopics&&cfg().telegramCleanupClosedHours===0)scheduleCleanupOldTopics();
}

async function autoCloseTicket(ticket,extra={}){
  lifecycle.cancelOperatorWait?.(ticket.id);
  return notifyTicketClosed(ticket,{customerReason:formatTemplate(cfg().telegramCustomerClosedBySystemText,extra)});
}

async function warnInactivity(ticket, extra = {}) {
  const thread = db.getTelegramThreadForTicket.get(ticket.id);
  if (thread&&!SINGLE_DIALOG) {
    await bot.sendMessage(
      thread.chat_id,
      formatTemplate(cfg().telegramWarnInactivityText, extra),
      { message_thread_id: thread.thread_id }
    ).catch(() => {});
  }
  if (ticket.source === 'telegram' && ticket.telegram_customer_chat_id) {
    const text = formatTemplate(cfg().inactivityWarningText, extra);
    await sendCustomerRichNotice(
      ticket,
      `## ⚠️ Тикет скоро закроется\n\n${text}`,
      `⚠️ Тикет скоро закроется\n\n${text}`
    ).catch(() => {});
  }
}

async function sendTyping(ticket) {
  if(SINGLE_DIALOG)return;
  const thread = db.getTelegramThreadForTicket.get(ticket.id);
  if (!thread) return;
  await bot.sendChatAction(thread.chat_id, 'typing', {
    message_thread_id: thread.thread_id
  }).catch(() => {});
}

async function sendCustomerTyping(ticket) {
  if (!tgEnabled() || ticket?.source !== 'telegram' || !ticket.telegram_customer_chat_id) return;
  await bot.sendChatAction(ticket.telegram_customer_chat_id, 'typing').catch(() => {});
}

async function checkTopicAlive(ticket) {
  if(SINGLE_DIALOG)return true;
  if (!tgEnabled()) return true;
  const thread = db.getTelegramThreadForTicket.get(ticket.id);
  if (!thread) return true;
  try {
    await bot.sendChatAction(thread.chat_id, 'typing', {
      message_thread_id: thread.thread_id
    });
    return true;
  } catch (error) {
    if (isThreadNotFound(error)) {
      db.deleteTelegramThread.run(ticket.id, thread.operator_id);
      return true;
    }
    return true;
  }
}

function scheduleCleanupOldTopics(delayMs = 10000) {
  clearTimeout(cleanupTimer);
  cleanupTimer = setTimeout(() => {
    cleanupTimer = null;
    cleanupOldTopics().catch(() => {});
  }, delayMs);
}

async function cleanupOldTopics() {
  if(SINGLE_DIALOG){await reconcileDialogCleanup();return;}
  const settings = cfg();
  if (!tgEnabled() || !settings.telegramCleanupClosedTopics) return;
  const cutoff = new Date(
    Date.now() - settings.telegramCleanupClosedHours * 60 * 60 * 1000
  ).toISOString().replace('T', ' ').slice(0, 19);
  const threads = db.getClosedTelegramThreadsBefore.all(cutoff);
  for (const thread of threads) {
    try {
      await bot.deleteForumTopic(thread.chat_id, thread.thread_id);
    } catch (error) {
      if (!isThreadNotFound(error)) {
        console.error(`[TG private] cleanup ${shortId(thread)}:`, tgError(error));
        continue;
      }
    }
    const notifications = db.getTelegramNotificationsForTicket.all(thread.ticket_id);
    for (const notification of notifications) {
      await bot.deleteMessage(notification.chat_id, notification.message_id).catch(() => {});
    }
    db.deleteTelegramNotificationsForTicket.run(thread.ticket_id);
    db.deleteTelegramThread.run(thread.ticket_id, thread.operator_id);
    topicStatus.delete(topicKey(thread.chat_id, thread.thread_id));
    focusMarkers.delete(topicKey(thread.chat_id, thread.thread_id));
    await wait(350);
  }
}

async function downloadFile(msg) {
  let lastError;
  let permanentFailure = false;
  for (let attempt = 1; attempt <= TELEGRAM_FILE_DOWNLOAD_ATTEMPTS; attempt++) {
    try {
      let fileId;
      let fileName;
      let fileMime;
      let type;
      if (msg.photo) {
        const photo = msg.photo[msg.photo.length - 1];
        fileId = photo.file_id;
        fileName = `photo_${Date.now()}.jpg`;
        fileMime = 'image/jpeg';
        type = 'image';
      } else if (msg.video) {
        fileId = msg.video.file_id;
        fileName = msg.video.file_name || `video_${Date.now()}.mp4`;
        fileMime = msg.video.mime_type || 'video/mp4';
        type = 'video';
      } else if (msg.document) {
        fileId = msg.document.file_id;
        fileName = msg.document.file_name || `file_${Date.now()}`;
        const normalized = normalizeIncomingDocument(fileName, msg.document.mime_type);
        fileMime = normalized.mime;
        type = normalized.type;
      } else if (msg.voice) {
        fileId = msg.voice.file_id;
        fileName = `voice_${Date.now()}.ogg`;
        fileMime = msg.voice.mime_type || 'audio/ogg';
        type = 'audio';
      } else if (msg.audio) {
        fileId = msg.audio.file_id;
        fileName = msg.audio.file_name || `audio_${Date.now()}.mp3`;
        fileMime = msg.audio.mime_type || 'audio/mpeg';
        type = 'audio';
      } else if (msg.animation) {
        fileId = msg.animation.file_id;
        fileName = msg.animation.file_name || `animation_${Date.now()}.mp4`;
        fileMime = msg.animation.mime_type || 'video/mp4';
        type = 'video';
      } else if (msg.video_note) {
        fileId = msg.video_note.file_id;
        fileName = `video_note_${Date.now()}.mp4`;
        fileMime = 'video/mp4';
        type = 'video';
      }
      if (!fileId) return null;
      const link = await bot.getFileLink(fileId);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), TELEGRAM_FILE_DOWNLOAD_TIMEOUT_MS);
      let response;
      try {
        response = await fetch(link, { signal: controller.signal });
      } finally {
        clearTimeout(timeout);
      }
      if (!response.ok) throw new Error(`Telegram file download failed: ${response.status}`);
      const maxBytes = cfg().uploadMaxMb * 1024 * 1024;
      const declaredLength = Number(response.headers.get('content-length') || 0);
      if (declaredLength > maxBytes) throw new Error('File too large');
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > maxBytes) throw new Error('File too large');
      const directory = process.env.UPLOADS_DIR || path.join(__dirname, '../public/uploads');
      if (!fs.existsSync(directory)) fs.mkdirSync(directory, { recursive: true });
      const cleanName = String(fileName).replace(/[^a-zA-Z0-9._-]/g, '_').slice(-160) || 'file';
      const safeName = `tg_${uuidv4()}_${cleanName}`;
      await fsp.writeFile(path.join(directory, safeName), buffer, { flag: 'wx' });
      return {
        url: `/uploads/${safeName}`,
        name: String(fileName).slice(0, 255),
        mime: fileMime,
        type
      };
    } catch (error) {
      lastError = error;
      console.error(`[TG private] download attempt ${attempt}:`, tgError(error));
      if (tgError(error).startsWith('Unsupported Telegram file type') ||
          tgError(error) === 'File too large') {
        permanentFailure = true;
        break;
      }
      if (attempt < TELEGRAM_FILE_DOWNLOAD_ATTEMPTS) await wait(attempt * 1000);
    }
  }
  deliveryStats.lastError = tgError(lastError);
  if (!permanentFailure && lastError) throw lastError;
  return null;
}

function reactionLabel(reaction) {
  if (!reaction) return '';
  if (reaction.type === 'emoji') return reaction.emoji || '';
  if (reaction.type === 'custom_emoji') return '💠';
  if (reaction.type === 'paid') return '⭐';
  return '';
}

async function handleMessageReaction(update) {
  if (!tgEnabled() || update.chat?.type !== 'private' || !isAuthorized(update.user?.id)) return;
  const message = db.getMessageByTelegramDestination.get(
    String(update.chat.id),
    update.message_id
  );
  if (!message) return;
  const reactions = (update.new_reaction || []).map(reactionLabel).filter(Boolean);
  db.updateMessageReactions.run(JSON.stringify(reactions), message.id);
  io?.to(`ticket:${message.ticket_id}`).emit('message_reactions', {
    messageId: message.id,
    reactions
  });
  io?.to('admin').emit('admin_message_reactions', {
    ticketId: message.ticket_id,
    messageId: message.id,
    reactions
  });
}

async function handleMessageReactionCount(update) {
  if (!tgEnabled() || update.chat?.type !== 'private') return;
  const message = db.getMessageByTelegramDestination.get(
    String(update.chat.id),
    update.message_id
  );
  if (!message) return;
  const reactions = (update.reactions || []).map(item => {
    const label = reactionLabel(item.type);
    return label && item.total_count > 1 ? `${label} ${item.total_count}` : label;
  }).filter(Boolean);
  db.updateMessageReactions.run(JSON.stringify(reactions), message.id);
  io?.to(`ticket:${message.ticket_id}`).emit('message_reactions', {
    messageId: message.id,
    reactions
  });
}

function status(now = new Date()) {
  const settings = cfg();
  const withinWorkHours = isWithinWorkHours(settings, now);
  let registeredOperators = 0;
  let unassignedTickets = 0;
  let assignedOpenTickets = 0;
  let pendingMessages = 0;
  let oldestPendingSeconds = null;
  let pendingCustomerReplies = 0;
  let oldestCustomerReplySeconds = null;
  let pendingIncomingMessages = 0;
  let oldestIncomingMessageSeconds = null;
  let openTelegramCustomerTickets = 0;
  try {
    registeredOperators = db.getActiveTelegramOperators.all().length;
    unassignedTickets = db.db.prepare(
      `SELECT COUNT(*) AS count FROM tickets WHERE status='open' AND assigned_operator_id IS NULL`
    ).get().count;
    assignedOpenTickets = db.db.prepare(
      `SELECT COUNT(*) AS count FROM tickets WHERE status='open' AND assigned_operator_id IS NOT NULL`
    ).get().count;
    openTelegramCustomerTickets = db.db.prepare(
      `SELECT COUNT(*) AS count FROM tickets WHERE status='open' AND source='telegram'`
    ).get().count;
    const pending = db.db.prepare(`
      SELECT COUNT(*) AS count, MIN(m.created_at) AS oldest
      FROM messages m
      JOIN tickets t ON t.id = m.ticket_id
      WHERE t.status = 'open'
        AND (?=1 OR t.assigned_operator_id IS NOT NULL)
        AND m.sender != 'system'
        AND COALESCE(m.is_auto, 0) = 0
        AND m.telegram_message_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM telegram_delivery_holds h WHERE h.kind='operator' AND h.item_id=m.id)
    `).get(sharedTickets()?1:0);
    pendingMessages = Number(pending?.count || 0);
    if (pending?.oldest) {
      oldestPendingSeconds = Math.max(
        0,
        Math.round((Date.now() - new Date(`${pending.oldest}Z`).getTime()) / 1000)
      );
    }
    const pendingCustomers = db.db.prepare(`
      SELECT COUNT(*) AS count, MIN(m.created_at) AS oldest
      FROM messages m
      JOIN tickets t ON t.id = m.ticket_id
      WHERE m.sender = 'support'
        AND t.source = 'telegram'
        AND m.telegram_customer_message_id IS NULL
        AND t.status='open' AND t.telegram_customer_chat_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM telegram_delivery_holds h WHERE h.kind='customer' AND h.item_id=m.id)
    `).get();
    pendingCustomerReplies = Number(pendingCustomers?.count || 0);
    if (pendingCustomers?.oldest) {
      oldestCustomerReplySeconds = Math.max(
        0,
        Math.round((Date.now() - new Date(`${pendingCustomers.oldest}Z`).getTime()) / 1000)
      );
    }
    const pendingIncoming = db.db.prepare(`
      SELECT COUNT(*) AS count, MIN(created_at) AS oldest
      FROM telegram_incoming_message_queue q
      WHERE NOT EXISTS (SELECT 1 FROM telegram_delivery_holds h WHERE h.kind='incoming' AND h.item_id=q.chat_id||':'||q.message_id)
    `).get();
    pendingIncomingMessages = Number(pendingIncoming?.count || 0);
    if (pendingIncoming?.oldest) {
      oldestIncomingMessageSeconds = Math.max(
        0,
        Math.round((Date.now() - new Date(`${pendingIncoming.oldest}Z`).getTime()) / 1000)
      );
    }
  } catch {}
  return {
    mode: 'private',
    operatorLayout:SINGLE_DIALOG?'dialog':'topics',
    sharedTickets:!!sharedTickets(),
    dialogs:SINGLE_DIALOG?supportDialogs.diagnostics():null,
    closures:closureDelivery.diagnostics(),
    configured: !!TOKEN,
    operatorAccessConfigured: ADMIN_IDS.size > 0 || db.getActiveTelegramOperators.all().length > 0,
    enabled: !!cfg().telegramEnabled,
    botStarted: !!bot,
    connected,
    botUsername: botUsername || null,
    threadedModeEnabled,
    richMessagesAvailable,
    richBlocksAvailable,
    videoForward: videoRouter.status(),
    transport: webhookInbox?.status() || {mode:webhookUrl?'webhook':'polling'},
    polling: {
      ...(pollingLease?.status() || { owner: false, pausedUntil: null }),
      ...pollingStats
    },
    allowedOperators: Math.max(ADMIN_IDS.size, db.getActiveTelegramOperators.all().length),
    registeredOperators,
    unassignedTickets,
    assignedOpenTickets,
    customerChannelEnabled: !!cfg().telegramCustomerEnabled,
    openTelegramCustomerTickets,
    miniAppConfigured: !!adminWebAppUrl(),
    pollingIntervalMs: POLLING_INTERVAL_MS,
    apiRequestTimeoutMs: TELEGRAM_API_TIMEOUT_MS,
    pollingLongPollTimeoutSeconds: TELEGRAM_LONG_POLL_TIMEOUT_SECONDS,
    pollingRequestTimeoutMs: TELEGRAM_POLL_REQUEST_TIMEOUT_MS,
    fileApiRequestTimeoutMs: TELEGRAM_FILE_API_TIMEOUT_MS,
    fileDownloadTimeoutMs: TELEGRAM_FILE_DOWNLOAD_TIMEOUT_MS,
    fileDownloadAttempts: TELEGRAM_FILE_DOWNLOAD_ATTEMPTS,
    pendingThreadCreates: creatingThreads.size,
    pendingTopicStatusUpdates: topicStatusUpdates.size,
    latency: latencySummary(),
    delivery: {
      ...deliveryStats,
      inFlight: forwardingMessages.size,
      customerInFlight: customerDeliveryMessages.size,
      customerQueuedChats: customerDeliveryQueues.size,
      customerNextSendInMs: [...customerDeliveryNextAt.values()].reduce((soonest, nextAt) => {
        const delay = Math.max(0, Number(nextAt || 0) - Date.now());
        return soonest == null ? delay : Math.min(soonest, delay);
      }, null),
      pendingMessages,
      oldestPendingSeconds,
      pendingCustomerReplies,
      oldestCustomerReplySeconds,
      pendingIncomingMessages,
      oldestIncomingMessageSeconds,
      scheduledInMs: deliveryWakeAt ? Math.max(0, deliveryWakeAt - Date.now()) : null
    },
    reminders: {
      ...reminderStats,
      enabled: !!settings.telegramUnansweredReminderEnabled,
      firstAfterMinutes: settings.telegramUnansweredReminderMinutes,
      repeatEveryMinutes: settings.telegramUnansweredRepeatMinutes,
      workHoursOnly: true,
      withinWorkHours,
      pausedOutsideWorkHours: !withinWorkHours,
      timezone: settings.timezone,
      workStartHour: settings.workStartHour,
      workEndHour: settings.workEndHour,
      inFlight: reminderRunning
    }
  };
}

async function shutdown() {
  shuttingDown = true;
  clearTimeout(cleanupTimer);
  clearInterval(deliveryTimer);
  clearInterval(livePanelsTimer);
  clearInterval(incomingRetryTimer);
  clearInterval(reminderTimer);
  clearTimeout(deliveryWakeTimer);
  for (const timer of topicStatusVerificationTimers.values()) clearTimeout(timer);
  topicStatusVerificationTimers.clear();
  topicStatusUpdates.clear();
  incomingMessageQueues.clear();
  customerDeliveryQueues.clear();
  customerDeliveryNextAt.clear();
  cleanupTimer = null;
  deliveryTimer = null;
  incomingRetryTimer = null;
  reminderTimer = null;
  deliveryWakeTimer = null;
  await pollingLease?.stop();
  pollingLease = null;
  await stopBot('shutdown');
}

async function createTopic(ticketId) {
  if (!tgEnabled()) return null;
  const readyDeadline = Date.now() + 8000;
  while (bot && !connected && Date.now() < readyDeadline) await wait(200);

  let lastError = null;
  for (let attempt = 1; attempt <= TOPIC_CREATE_ATTEMPTS; attempt++) {
    const ticket = db.getTicketById.get(ticketId);
    if (!ticket || ticket.status !== 'open') return null;
    try {
      const operators = await registeredAuthorizedOperators({ discover: true });
      if (!operators.length) throw new Error('No registered Telegram operator');
      if(sharedTickets()){let result=null;for(const operator of operators)result=await ensurePrivateThread(ticket,operator);return (SINGLE_DIALOG?result?.root_message_id:result?.thread_id)||null;}
      if (operators.length === 1 && cfg().telegramAutoAssignSingleOperator) {
        const thread = await autoAssignTicket(ticket, operators[0], {
          suppressFailureReport: true
        });
        return (SINGLE_DIALOG?thread?.root_message_id:thread?.thread_id)||null;
      }
      for (const operator of operators) {
        await sendAssignmentNotification(ticket, operator, { forceNew: false });
      }
      return null;
    } catch (error) {
      lastError = error;
      const current = db.getTicketById.get(ticketId);
      if (!current || current.status !== 'open') return null;
      console.warn(
        `[TG private] create topic ${shortId(ticket)} attempt ${attempt}/${TOPIC_CREATE_ATTEMPTS}:`,
        tgError(error)
      );
      if (attempt < TOPIC_CREATE_ATTEMPTS) {
        await wait(TOPIC_CREATE_RETRY_MS * attempt);
      }
    }
  }

  const ticket = db.getTicketById.get(ticketId);
  const operators = await registeredAuthorizedOperators({ discover: true });
  if (ticket && operators.length === 1) {
    await reportAssignmentFailure(ticket, operators[0], lastError);
  } else if (ticket) {
    await operationalAlert(
      'telegram-no-operators',
      `Тикет ${shortId(ticket)} ждёт регистрации оператора`,
      'Откройте личный чат с ботом и выполните /start.'
    );
    for (const telegramUserId of ADMIN_IDS) {
      await bot.sendMessage(
        telegramUserId,
        `🆕 Новый тикет ${shortId(ticket)} ждёт оператора.\nОтправьте /start, затем откройте /queue.`,
        { disable_notification: false }
      ).catch(() => {});
    }
  }
  return null;
}

module.exports = {
  receiveWebhook: (req,res) => webhookInbox ? webhookInbox.receive(req,res) : res.status(503).end(),
  webhookStatus: () => webhookInbox?.status() || {mode:'polling'},
  queueBusy: (kind,id) => kind==='incoming' ? incomingMessageQueues.has(String(id).split(':')[0]) : kind==='customer' ? customerDeliveryMessages.has(String(id)) : forwardingMessages.has(String(id)),
  wakeDelivery: () => {scheduleDeliveryQueue(1);setTimeout(()=>processIncomingRetryQueue(),1);},
  init,
  createTopic,
  forwardMessage,
  deliverCustomerReply,
  confirmWebCustomerDelivery,
  processDeliveryQueue,
  processIncomingRetryQueue,
  sendCustomerControl,
  sendCustomerClosePrompt,
  processCustomerCloseRequests,
  refreshOpenTicketTranscripts,
  refreshTicketDialog,
  reconcileOperatorAccess,
  refreshOperatorPanels,
  clearTicketReminders,
  notifyTicketClosed,
  autoCloseTicket,
  sendTyping,
  sendCustomerTyping,
  warnInactivity,
  checkTopicAlive,
  status,
  processUnansweredReminders,
  notifyOperationalIssue: operationalAlert,
  shutdown
};

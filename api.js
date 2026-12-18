const DISCORD_API_BASE = 'https://discord.com/api/v9';
const DISCORD_EPOCH = 1420070400000n;

const UNDELETABLE_MESSAGE_TYPES = new Set([
  1, 2, 3, 4, 5, 8, 14, 15, 16, 17, 18, 21
]);

function dateToSnowflake(dateInput) {
  if (!dateInput) return null;
  const ms = typeof dateInput === 'number' ? dateInput : Date.parse(dateInput);
  if (!Number.isFinite(ms)) return null;
  const diff = BigInt(Math.max(0, Math.trunc(ms))) - DISCORD_EPOCH;
  if (diff < 0n) return '0';
  return (diff << 22n).toString();
}

function encodeEmojiParam(emoji) {
  if (!emoji || typeof emoji !== 'object') return '';
  if (emoji.id) {
    return encodeURIComponent(`${emoji.name || 'emoji'}:${emoji.id}`);
  }
  return encodeURIComponent(emoji.name || '');
}

function flattenDiscordErrors(errorsObj, prefix = '') {
  if (!errorsObj || typeof errorsObj !== 'object') return [];
  const out = [];
  if (Array.isArray(errorsObj._errors)) {
    for (const item of errorsObj._errors) {
      if (item && item.message) {
        out.push(prefix ? `${prefix}: ${item.message}` : item.message);
      }
    }
  }
  for (const [key, val] of Object.entries(errorsObj)) {
    if (key === '_errors') continue;
    const nextPrefix = prefix ? `${prefix}.${key}` : key;
    if (val && typeof val === 'object') {
      out.push(...flattenDiscordErrors(val, nextPrefix));
    }
  }
  return out;
}

function sleepWithSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));

    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

class DiscordApiError extends Error {
  constructor(message, status, code = null, retryAfter = null, payload = null) {
    super(message);
    this.name = 'DiscordApiError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.payload = payload;
  }
}

class DiscordAPI {
  constructor(token, { superProperties = null, onRateLimit = null, onLog = null, fetchImpl = null } = {}) {
    this.token = token;
    this.superProperties = superProperties;
    this.onRateLimit = onRateLimit;
    this.onLog = onLog;
    this.fetchImpl = fetchImpl || globalThis.fetch.bind(globalThis);
  }

  setToken(token) {
    this.token = token;
  }

  setSuperProperties(props) {
    this.superProperties = props || null;
  }

  async _waitProactiveBucket(response, signal) {
    const remaining = response.headers.get('X-RateLimit-Remaining');
    const resetAfter = response.headers.get('X-RateLimit-Reset-After');
    if (remaining === '0' && resetAfter && !Number.isNaN(Number(resetAfter))) {
      const proactiveMs = Math.ceil(Number(resetAfter) * 1000) + 150;
      if (proactiveMs > 0 && proactiveMs <= 60000) {
        if (proactiveMs >= 2000 && this.onRateLimit) {
          this.onRateLimit(proactiveMs);
        }
        await sleepWithSignal(proactiveMs, signal);
      }
    }
  }

  async request(method, path, { signal = null, maxRetries = 5, maxIndexRetries = 25, body = null, extraHeaders = null } = {}) {
    if (!this.token) {
      throw new DiscordApiError('No Discord token available.', 401);
    }

    const url = `${DISCORD_API_BASE}${path}`;
    let attempt = 0;
    let indexAttempts = 0;

    while (true) {
      if (signal && signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const headers = { Authorization: this.token };
      if (this.superProperties) {
        headers['X-Super-Properties'] = this.superProperties;
      }
      if (extraHeaders && typeof extraHeaders === 'object') {
        Object.assign(headers, extraHeaders);
      }
      const fetchOpts = { method, headers, signal };
      if (body !== null && body !== undefined) {
        headers['Content-Type'] = 'application/json';
        fetchOpts.body = typeof body === 'string' ? body : JSON.stringify(body);
      }

      let response;
      try {
        response = await this.fetchImpl(url, fetchOpts);
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        attempt += 1;
        if (attempt > maxRetries) {
          throw new DiscordApiError(`Network error: ${err.message || err}`, 0);
        }
        const backoffMs = Math.min(30000, 1000 * Math.pow(2, attempt - 1));
        if (this.onLog) this.onLog(`Network error, retrying in ${(backoffMs / 1000).toFixed(1)}s...`, 'warn');
        await sleepWithSignal(backoffMs, signal);
        continue;
      }

      if (response.status === 429) {
        let retryAfterSec = null;
        try {
          const data = await response.json();
          if (data && typeof data.retry_after === 'number' && data.retry_after > 0) {
            retryAfterSec = data.retry_after;
          }
        } catch {
          retryAfterSec = null;
        }
        if (retryAfterSec === null) {
          const hdr = response.headers.get('Retry-After');
          if (hdr && !Number.isNaN(Number(hdr)) && Number(hdr) > 0) {
            retryAfterSec = Number(hdr);
          } else {
            retryAfterSec = 5;
          }
        }

        attempt += 1;
        if (attempt > maxRetries) {
          throw new DiscordApiError('Exceeded maximum rate-limit retries (429).', 429, null, retryAfterSec);
        }

        const waitMs = Math.ceil(retryAfterSec * 1000) + 300;
        if (this.onRateLimit) this.onRateLimit(waitMs);
        if (this.onLog) this.onLog(`Rate limited (429). Waiting ${(waitMs / 1000).toFixed(1)}s...`, 'warn');
        await sleepWithSignal(waitMs, signal);
        continue;
      }

      if (response.status === 202) {
        let retryAfterSec = 2;
        try {
          const data = await response.json();
          if (data && typeof data.retry_after === 'number' && data.retry_after > 0) {
            retryAfterSec = data.retry_after;
          }
        } catch {
          retryAfterSec = 2;
        }

        indexAttempts += 1;
        if (indexAttempts > maxIndexRetries) {
          throw new DiscordApiError('Discord search index still building (202) after retries.', 202, null, retryAfterSec);
        }

        const waitMs = Math.ceil(retryAfterSec * 1000) + 250;
        if (this.onLog) this.onLog(`Discord search indexing (202). Waiting ${(waitMs / 1000).toFixed(1)}s...`, 'info');
        await sleepWithSignal(waitMs, signal);
        continue;
      }

      if (response.status >= 500 && response.status < 600) {
        attempt += 1;
        if (attempt > maxRetries) {
          throw new DiscordApiError(`Discord server error (${response.status}).`, response.status);
        }
        const backoffMs = Math.min(30000, 1000 * Math.pow(2, attempt - 1));
        if (this.onLog) this.onLog(`Server error ${response.status}, retrying in ${(backoffMs / 1000).toFixed(1)}s...`, 'warn');
        await sleepWithSignal(backoffMs, signal);
        continue;
      }

      if (response.status === 204) {
        await this._waitProactiveBucket(response, signal);
        return null;
      }

      let payload = null;
      const contentType = response.headers.get('Content-Type') || '';
      if (contentType.includes('application/json')) {
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
      } else {
        try {
          payload = await response.text();
        } catch {
          payload = null;
        }
      }

      if (!response.ok) {
        const baseMsg =
          (payload && typeof payload === 'object' && payload.message) ||
          `HTTP ${response.status}`;
        const details =
          payload && typeof payload === 'object' && payload.errors
            ? flattenDiscordErrors(payload.errors)
            : [];
        const msg = details.length > 0 ? `${baseMsg} (${details.join('; ')})` : baseMsg;
        const code = payload && typeof payload === 'object' ? payload.code : null;
        throw new DiscordApiError(msg, response.status, code, null, payload);
      }

      await this._waitProactiveBucket(response, signal);
      return payload;
    }
  }

  async getMe(signal) {
    return this.request('GET', '/users/@me', { signal });
  }

  async updateProfile({ avatar = undefined, globalName = undefined } = {}, signal = null) {
    const body = {};
    if (avatar !== undefined) body.avatar = avatar;
    if (globalName !== undefined) body.global_name = globalName;
    return this.request('PATCH', '/users/@me', { body, signal });
  }

  async updateUserProfileDetails({ bio = '', pronouns = '' } = {}, signal = null) {
    return this.request('PATCH', '/users/@me/profile', { body: { bio, pronouns }, signal });
  }

  async clearGuildNickname(guildId, signal = null) {
    return this.request('PATCH', `/guilds/${encodeURIComponent(guildId)}/members/@me`, {
      body: { nick: null },
      signal
    });
  }

  async finishMfa(ticket, mfaCode, signal = null) {
    return this.request('POST', '/mfa/finish', {
      body: { ticket, mfa_type: 'totp', data: String(mfaCode || '').trim() },
      signal,
      maxRetries: 1
    });
  }

  async deleteAccount(password, mfaCode = '', signal = null, mfaAuthToken = null) {
    const body = { password };
    if (mfaCode && mfaCode.trim() && !mfaAuthToken) {
      body.code = mfaCode.trim();
    }
    const extraHeaders = mfaAuthToken ? { 'X-Discord-MFA-Authorization': mfaAuthToken } : null;
    return this.request('POST', '/users/@me/delete', { body, extraHeaders, signal, maxRetries: 2 });
  }

  async getRelationships(signal) {
    return this.request('GET', '/users/@me/relationships', { signal });
  }

  async removeRelationship(userId, signal) {
    return this.request('DELETE', `/users/@me/relationships/${encodeURIComponent(userId)}`, { signal });
  }

  async getDMChannels(signal) {
    return this.request('GET', '/users/@me/channels', { signal });
  }

  async closeDMChannel(channelId, silent = true, signal = null) {
    const query = silent ? '?silent=true' : '';
    return this.request('DELETE', `/channels/${encodeURIComponent(channelId)}${query}`, { signal });
  }

  async getGuilds(signal) {
    return this.request('GET', '/users/@me/guilds', { signal });
  }

  async leaveGuild(guildId, signal = null) {
    return this.request('DELETE', `/users/@me/guilds/${encodeURIComponent(guildId)}`, { signal });
  }

  async getGuildChannels(guildId, signal) {
    return this.request('GET', `/guilds/${encodeURIComponent(guildId)}/channels`, { signal });
  }

  async searchMessages({ guildId = null, channelId = null, authorId = null, content = '', minId = null, maxId = null, has = '', offset = 0, signal = null }) {
    if (!guildId && !channelId) {
      throw new DiscordApiError('searchMessages requires guildId or channelId.', 400);
    }
    const params = new URLSearchParams();
    params.set('include_nsfw', 'true');
    if (authorId) params.set('author_id', authorId);
    if (guildId && channelId) params.set('channel_id', channelId);
    if (content && content.trim()) params.set('content', content.trim());
    if (minId) params.set('min_id', minId);
    if (maxId) params.set('max_id', maxId);
    if (has) params.set('has', has);
    if (offset > 0) params.set('offset', String(offset));

    const basePath = guildId
      ? `/guilds/${encodeURIComponent(guildId)}/messages/search`
      : `/channels/${encodeURIComponent(channelId)}/messages/search`;

    return this.request('GET', `${basePath}?${params.toString()}`, { signal });
  }

  async getChannelMessages(channelId, beforeId = null, limit = 100, signal = null) {
    const params = new URLSearchParams();
    params.set('limit', String(Math.min(100, Math.max(1, Math.floor(limit) || 100))));
    if (beforeId) params.set('before', beforeId);
    return this.request('GET', `/channels/${encodeURIComponent(channelId)}/messages?${params.toString()}`, { signal });
  }

  async deleteMessage(channelId, messageId, signal = null) {
    return this.request(
      'DELETE',
      `/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}`,
      { signal }
    );
  }

  async removeOwnReaction(channelId, messageId, emoji, signal = null, burst = false) {
    const encoded = encodeEmojiParam(emoji);
    if (!encoded) return null;
    const typeSeg = burst ? '1/' : '';
    return this.request(
      'DELETE',
      `/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}/reactions/${encoded}/${typeSeg}@me`,
      { signal }
    );
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    DISCORD_API_BASE,
    DISCORD_EPOCH,
    UNDELETABLE_MESSAGE_TYPES,
    dateToSnowflake,
    encodeEmojiParam,
    flattenDiscordErrors,
    sleepWithSignal,
    DiscordApiError,
    DiscordAPI
  };
}

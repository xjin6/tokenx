'use strict';

const { randomUUID } = require('node:crypto');
const SAFE_ERRORS = new Set(['not_activated', 'invalid_session', 'invalid_code', 'authorization_changed', 'device_mismatch', 'invalid_device_proof', 'retry_later', 'inbox_unavailable', 'invalid_service_response', 'invalid_request']);
const errorCode = error => SAFE_ERRORS.has(error?.code) ? error.code : 'inbox_unavailable';
const integer = value => Number.isSafeInteger(value) && value >= 0;

class ClientInbox {
  constructor({ client, device, transport, clock, pollSeconds = 60 }) {
    this.client = client;
    this.device = device;
    this.transport = transport || ((url, body) => client.transport(url, body));
    this.clock = clock || (() => client.serverNow?.() ?? Date.now() / 1000);
    this.pollSeconds = Math.max(30, pollSeconds);
    this.identity = '';
    this.epoch = 0;
    this.serial = 0;
    this.appliedSerial = 0;
    this.pending = null;
    this.clear();
  }
  clear() {
    this.messages = new Map(); this.unreadCount = 0; this.nextBefore = null;
    this.error = null; this.loading = false; this.nextCheck = 0;
  }
  syncIdentity() {
    const identity = this.client.session ? `${this.client.generation}:${this.client.session.licenseId}` : '';
    if (identity !== this.identity) {
      this.identity = identity; this.epoch++; this.pending = null; this.clear();
    }
    return identity;
  }
  status() {
    this.syncIdentity();
    return { licenseId: this.client.session?.licenseId || null, unreadCount: this.unreadCount, loading: this.loading, error: this.error };
  }
  snapshot() {
    return { ...this.status(), messages: [...this.messages.values()].sort((a, b) => b.id - a.id), nextBefore: this.nextBefore };
  }
  async request(action, fields = {}) {
    if (!this.syncIdentity()) throw Object.assign(new Error('not_activated'), { code: 'not_activated' });
    const epoch = this.epoch, licenseId = this.client.session.licenseId;
    const message = JSON.stringify({ domain: 'tokenx-client-inbox-v1', session: this.client.session.session,
      action, sentAt: Math.floor(this.clock()), requestId: randomUUID(), ...fields });
    const signature = await this.device.sign(message);
    if (this.syncIdentity() === '' || epoch !== this.epoch) throw Object.assign(new Error('operation_cancelled'), { code: 'operation_cancelled' });
    const response = await this.transport(this.client.serviceUrl.replace(/\/$/, '') + '/v1/inbox', { message, signature });
    this.syncIdentity();
    if (epoch !== this.epoch) throw Object.assign(new Error('operation_cancelled'), { code: 'operation_cancelled' });
    if (response?.status !== 200) throw Object.assign(new Error(response?.body?.error || 'inbox_unavailable'), { code: response?.body?.error || 'inbox_unavailable' });
    const result = response.body;
    if (!result || result.licenseId !== licenseId || !integer(result.unreadCount) || !integer(result.serverTime)) {
      throw Object.assign(new Error('invalid_service_response'), { code: 'invalid_service_response' });
    }
    return result;
  }
  async refresh({ before = null } = {}) {
    if (!this.syncIdentity()) return this.snapshot();
    if (before !== null && (!integer(before) || before === 0)) throw Object.assign(new Error('invalid_request'), { code: 'invalid_request' });
    if (this.pending) return this.pending;
    const epoch = this.epoch, serial = ++this.serial;
    this.loading = true;
    const work = (async () => {
      try {
        const result = await this.request('list', { before });
        if (!Array.isArray(result.messages) || result.messages.length > 50 || result.nextBefore !== null && (!integer(result.nextBefore) || result.nextBefore === 0)) throw Object.assign(new Error('invalid_service_response'), { code: 'invalid_service_response' });
        const ids = new Set();
        for (const item of result.messages) {
          if (!item || !integer(item.id) || item.id === 0 || ids.has(item.id) || !/^TXS-[a-f0-9-]{36}$/.test(item.ticketId)
            || typeof item.title !== 'string' || item.title.length > 160 || typeof item.body !== 'string' || item.body.length > 4000
            || !integer(item.createdAt) || item.readAt !== null && !integer(item.readAt)
            || before !== null && item.id >= before) throw Object.assign(new Error('invalid_service_response'), { code: 'invalid_service_response' });
          ids.add(item.id);
        }
        if (epoch !== this.epoch) return this.snapshot();
        for (const item of result.messages) {
          const readAt = Math.max(this.messages.get(item.id)?.readAt || 0, item.readAt || 0) || null;
          this.messages.set(item.id, { id:item.id, ticketId:item.ticketId, title:item.title, body:item.body, createdAt:item.createdAt, readAt });
        }
        for (const id of [...this.messages.keys()].sort((a,b)=>b-a).slice(250)) this.messages.delete(id);
        if (serial >= this.appliedSerial) { this.unreadCount = result.unreadCount; this.appliedSerial = serial; }
        this.nextBefore = result.nextBefore;
        this.error = null;
      } catch (error) {
        if (epoch === this.epoch) {
          this.error = errorCode(error);
          if (['invalid_session','invalid_code','authorization_changed','device_mismatch','invalid_device_proof'].includes(this.error)) {
            this.messages.clear(); this.unreadCount = 0; this.nextBefore = null;
          }
        }
      } finally {
        if (epoch === this.epoch) { this.loading = false; this.nextCheck = this.clock() + (this.error === 'retry_later' ? 120 : this.pollSeconds); }
      }
      return this.snapshot();
    })();
    this.pending = work;
    try { return await work; } finally { if (this.pending === work) this.pending = null; }
  }
  async read(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 50 || ids.some(id => !integer(id) || id === 0)) throw Object.assign(new Error('invalid_request'), { code:'invalid_request' });
    this.syncIdentity(); const epoch = this.epoch, serial = ++this.serial;
    try {
      const result = await this.request('read', { ids:[...new Set(ids)] });
      if (epoch !== this.epoch) return this.snapshot();
      for (const id of ids) if (this.messages.has(id)) this.messages.get(id).readAt = result.serverTime;
      if (serial >= this.appliedSerial) { this.unreadCount = result.unreadCount; this.appliedSerial = serial; }
      this.error = null;
      return this.snapshot();
    } catch (error) {
      if (epoch === this.epoch) this.error = errorCode(error);
      throw error;
    }
  }
  tick() {
    if (!this.syncIdentity() || this.pending || this.clock() < this.nextCheck) return Promise.resolve(this.snapshot());
    return this.refresh();
  }
}

module.exports = { ClientInbox };

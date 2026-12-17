// Durable Object: mỗi phòng cờ là một object riêng (tên object = mã phòng).
// Dùng WebSocket Hibernation: khi phòng không có tin nhắn, object được "ngủ"
// để tiết kiệm hạn mức, kết nối WebSocket vẫn giữ nguyên.

import { DurableObject } from 'cloudflare:workers';
import { newRoomData, isValidId, roleOf, join, snapshot, handle, approveRecovery } from './room-logic.js';

const MAX_SOCKETS = 12;
const MAX_MESSAGE = 2048;
const IDLE_MS = 24 * 60 * 60 * 1000; // dọn phòng bỏ trống sau 24 giờ

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.data = newRoomData();
    // "ping" -> "pong" do hệ thống trả lời, không đánh thức object đang ngủ.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get('room');
      if (saved) this.data = saved;
    });
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Cần kết nối WebSocket', { status: 426 });
    }
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) {
      return new Response('Phòng đã đầy', { status: 503 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------- gửi tin ----------

  send(ws, obj) {
    try {
      ws.send(JSON.stringify(obj));
    } catch (e) {
      /* kết nối đã đóng */
    }
  }

  joinedSockets() {
    return this.ctx.getWebSockets().filter((ws) => {
      const att = ws.deserializeAttachment();
      return att && att.id;
    });
  }

  connectedIds(exclude) {
    const ids = new Set();
    for (const ws of this.joinedSockets()) {
      if (ws !== exclude) ids.add(ws.deserializeAttachment().id);
    }
    return ids;
  }

  presence(exclude) {
    const ids = this.connectedIds(exclude);
    return {
      w: !!this.data.seats.w && ids.has(this.data.seats.w),
      b: !!this.data.seats.b && ids.has(this.data.seats.b),
    };
  }

  broadcast(obj, exclude) {
    for (const ws of this.joinedSockets()) {
      if (ws !== exclude) this.send(ws, obj);
    }
  }

  broadcastPresence(exclude) {
    this.broadcast(
      {
        t: 'presence',
        seats: { w: !!this.data.seats.w, b: !!this.data.seats.b },
        online: this.presence(exclude),
      },
      exclude
    );
  }

  sendSnapshot(ws, exclude) {
    const id = ws.deserializeAttachment().id;
    this.send(ws, snapshot(this.data, roleOf(this.data, id), this.presence(exclude)));
  }

  async save() {
    await this.ctx.storage.put('room', this.data);
    await this.ctx.storage.setAlarm(Date.now() + IDLE_MS);
  }

  // ---------- sự kiện WebSocket ----------

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) return;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (e) {
      return;
    }
    if (!msg || typeof msg.t !== 'string') return;

    if (msg.t === 'join') {
      if (!isValidId(msg.id)) {
        this.send(ws, { t: 'error', code: 'bad_id' });
        return;
      }
      ws.serializeAttachment({ id: msg.id });
      const had = roleOf(this.data, msg.id);
      const role = join(this.data, msg.id, msg.want, {
        prev: msg.prev,
        connected: this.connectedIds(ws),
      });
      if (had !== role) await this.save();
      this.sendSnapshot(ws);
      const oldSide = roleOf(this.data, msg.prev);
      if (role === 'spectator' && oldSide !== 'spectator' &&
          !this.connectedIds(ws).has(msg.prev)) {
        ws.serializeAttachment({ id: msg.id, recoveryOld: msg.prev });
        const opponentId = this.data.seats[oldSide === 'w' ? 'b' : 'w'];
        for (const peer of this.joinedSockets()) {
          if (peer.deserializeAttachment().id === opponentId)
            this.send(peer, { t: 'recovery_request', request: msg.id });
        }
      }
      this.broadcastPresence();
      return;
    }

    const att = ws.deserializeAttachment();
    if (!att || !att.id) {
      this.send(ws, { t: 'error', code: 'not_joined' });
      return;
    }

    if (msg.t === 'recovery_answer') {
      const requester = this.joinedSockets().find(s => {
        const a = s.deserializeAttachment();
        return a.id === msg.request && a.recoveryOld;
      });
      if (!requester) return;
      const a = requester.deserializeAttachment();
      const oldSide = roleOf(this.data, a.recoveryOld);
      if (oldSide === 'spectator' || roleOf(this.data, att.id) !== (oldSide === 'w' ? 'b' : 'w')) return;
      if (msg.accept === true && !this.connectedIds(requester).has(a.recoveryOld) &&
          approveRecovery(this.data, att.id, a.recoveryOld, a.id)) {
        requester.serializeAttachment({ id: a.id });
        await this.save();
        for (const peer of this.joinedSockets()) this.sendSnapshot(peer);
        this.broadcastPresence();
      } else {
        requester.serializeAttachment({ id: a.id });
        this.send(requester, { t: 'recovery_denied' });
      }
      return;
    }

    if (msg.t === 'chat') {
      // chống bấm dồn: tối đa 1 câu mỗi 2 giây cho mỗi người (bộ nhớ tạm, đủ cho mục đích này)
      this.chatAt = this.chatAt || new Map();
      const now = Date.now();
      if (now - (this.chatAt.get(att.id) || 0) < 2000) {
        this.send(ws, { t: 'error', code: 'too_fast' });
        return;
      }
      this.chatAt.set(att.id, now);
    }

    const role = roleOf(this.data, att.id);
    const res = handle(this.data, role, msg);
    if (res.changed) await this.save();
    if (res.error) this.send(ws, { t: 'error', code: res.error });
    if (res.resync) this.sendSnapshot(ws);
    for (const ev of res.events) {
      if (ev.t === 'snapshot') {
        for (const s of this.joinedSockets()) this.sendSnapshot(s);
      } else {
        this.broadcast(ev);
      }
    }
  }

  async webSocketClose(ws, code) {
    try {
      ws.close(1000, 'bye');
    } catch (e) {
      /* đã đóng */
    }
    this.broadcastPresence(ws);
  }

  async webSocketError(ws) {
    this.broadcastPresence(ws);
  }

  // Dọn phòng bỏ trống quá lâu để không tốn dung lượng lưu trữ.
  async alarm() {
    if (this.ctx.getWebSockets().length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + 6 * 60 * 60 * 1000);
      return;
    }
    await this.ctx.storage.deleteAll();
    this.data = newRoomData();
  }
}

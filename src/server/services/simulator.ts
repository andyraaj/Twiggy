import { EventEmitter } from 'node:events';
import type { DbClient } from '../db/database.js';
import { ORDER_LIFECYCLE, type Order, type OrderStatus } from '../../shared/types.js';

const STAGE_MESSAGES: Record<OrderStatus, string> = {
  PLACED: 'Order placed and awaiting restaurant confirmation.',
  ACCEPTED: 'Restaurant accepted your order and assigned a kitchen slot.',
  PREPARING: 'Chef is freshly preparing your dishes.',
  OUT_FOR_DELIVERY: 'Delivery partner picked up your order and is on the way.',
  DELIVERED: 'Order delivered! Enjoy your meal.',
  CANCELLED: 'Order was cancelled.',
};

export interface OrderUpdatePayload {
  order_id: string;
  user_id: string;
  status: OrderStatus;
  message: string;
  timestamp: string;
  order?: Order;
}

export class OrderSimulator {
  private db: DbClient;
  private stepMs: number;
  private emitter = new EventEmitter();
  private timers = new Map<string, NodeJS.Timeout[]>();
  private getOrderFn?: (userId: string, orderId: string) => Promise<Order>;

  constructor(db: DbClient, stepMs: number) {
    this.db = db;
    this.stepMs = stepMs;
    this.emitter.setMaxListeners(200);
  }

  attachOrderLoader(fn: (userId: string, orderId: string) => Promise<Order>): void {
    this.getOrderFn = fn;
  }

  onUpdate(listener: (payload: OrderUpdatePayload) => void): () => void {
    this.emitter.on('order_update', listener);
    return () => {
      this.emitter.off('order_update', listener);
    };
  }

  schedule(orderId: string, userId: string): void {
    this.cancelTimers(orderId);
    const created: NodeJS.Timeout[] = [];
    // Advance from PLACED (0) -> ACCEPTED (1) -> PREPARING (2) -> OUT_FOR_DELIVERY (3) -> DELIVERED (4)
    for (let idx = 1; idx < ORDER_LIFECYCLE.length; idx++) {
      const targetStatus = ORDER_LIFECYCLE[idx];
      const timer = setTimeout(() => {
        void this.advanceTo(orderId, userId, targetStatus);
      }, this.stepMs * idx);
      timer.unref?.();
      created.push(timer);
    }
    this.timers.set(orderId, created);
  }

  cancelTimers(orderId: string): void {
    const list = this.timers.get(orderId);
    if (list) {
      for (const t of list) clearTimeout(t);
      this.timers.delete(orderId);
    }
  }

  stopAll(): void {
    for (const orderId of [...this.timers.keys()]) {
      this.cancelTimers(orderId);
    }
  }

  async syncElapsedStatus(orderId: string, userId: string): Promise<void> {
    const row = await this.db.get<{ status: OrderStatus; placed_at: string }>(
      'SELECT status, placed_at FROM orders WHERE order_id = ? AND user_id = ?',
      [orderId, userId],
    );
    if (!row || row.status === 'DELIVERED' || row.status === 'CANCELLED') {
      return;
    }
    const elapsedMs = Math.max(0, Date.now() - Date.parse(row.placed_at));
    const currentIdx = ORDER_LIFECYCLE.indexOf(row.status);
    const targetIdx = Math.min(
      ORDER_LIFECYCLE.length - 1,
      Math.floor(elapsedMs / this.stepMs),
    );
    if (targetIdx <= currentIdx) return;

    for (let i = currentIdx + 1; i <= targetIdx; i++) {
      await this.advanceTo(orderId, userId, ORDER_LIFECYCLE[i]);
    }
  }

  private async advanceTo(
    orderId: string,
    userId: string,
    targetStatus: OrderStatus,
  ): Promise<void> {
    try {
      const row = await this.db.get<{ status: OrderStatus }>(
        'SELECT status FROM orders WHERE order_id = ? AND user_id = ?',
        [orderId, userId],
      );
      if (!row || row.status === 'CANCELLED' || row.status === 'DELIVERED') {
        this.cancelTimers(orderId);
        return;
      }
      const currentIdx = ORDER_LIFECYCLE.indexOf(row.status);
      const targetIdx = ORDER_LIFECYCLE.indexOf(targetStatus);
      if (targetIdx <= currentIdx) return;

      const now = new Date().toISOString();
      const message = STAGE_MESSAGES[targetStatus];
      await this.db.transaction(async (tx) => {
        await tx.run(
          'UPDATE orders SET status = ?, updated_at = ? WHERE order_id = ? AND status != ?',
          [targetStatus, now, orderId, 'CANCELLED'],
        );
        await tx.run(
          'INSERT INTO order_events (order_id, status, message, timestamp) VALUES (?, ?, ?, ?)',
          [orderId, targetStatus, message, now],
        );
      });

      if (targetStatus === 'DELIVERED') {
        this.cancelTimers(orderId);
      }

      let order: Order | undefined;
      if (this.getOrderFn) {
        try {
          order = await this.getOrderFn(userId, orderId);
        } catch {
          order = undefined;
        }
      }

      this.emitter.emit('order_update', {
        order_id: orderId,
        user_id: userId,
        status: targetStatus,
        message,
        timestamp: now,
        order,
      } satisfies OrderUpdatePayload);
    } catch {
      // Ignore transient errors if DB closed during shutdown/tests.
    }
  }

  emitManual(payload: OrderUpdatePayload): void {
    this.emitter.emit('order_update', payload);
  }
}

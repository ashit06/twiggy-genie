import type { Clock, IdGenerator, OrderSchedule, Profile, Restaurant, Dish, TokenKind, User, PreviewOrderOutput, Order } from '@twiggy/contracts';
import type { StageSeconds } from '@twiggy/contracts';
import { toPublicRestaurant, loadDataset, type Dataset } from '@twiggy/db';

// FAKE in-memory state shared by the fake services. Not persistent.

export interface FakeUser extends User {
  password: string | null;
}

export interface FakeToken {
  id: string;
  token: string;
  userId: string;
  kind: TokenKind;
  label: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
}

export interface FakeCart {
  restaurantId: string | null;
  /** dish id -> quantity, in insertion order. */
  items: Map<string, number>;
  version: number;
}

export interface FakeConfirmation {
  id: string;
  userId: string;
  cartHash: string;
  snapshot: PreviewOrderOutput;
  total: number;
  highValue: boolean;
  challengedAt: Date | null;
  expiresAt: Date;
  usedAt: Date | null;
  orderId: string | null;
}

export interface FakeOrder {
  userId: string;
  order: Omit<Order, 'status'>;
  schedule: OrderSchedule;
  cancelledAt: Date | null;
  lastPublished: string | null;
}

export interface FakeContext {
  clock: Clock;
  ids: IdGenerator;
  stageSeconds: StageSeconds;
  store: FakeStore;
}

export class FakeStore {
  readonly restaurants = new Map<string, Restaurant>();
  readonly dishes = new Map<string, Dish>();
  readonly users = new Map<string, FakeUser>();
  readonly profiles = new Map<string, Profile>();
  readonly tokens = new Map<string, FakeToken>();
  readonly carts = new Map<string, FakeCart>();
  readonly confirmations = new Map<string, FakeConfirmation>();
  readonly orders = new Map<string, FakeOrder>();

  constructor(dataset: Dataset = loadDataset()) {
    for (const r of dataset.restaurants) this.restaurants.set(r.id, toPublicRestaurant(r));
    for (const d of dataset.dishes) this.dishes.set(d.id, d);
  }

  cart(userId: string): FakeCart {
    let c = this.carts.get(userId);
    if (!c) {
      c = { restaurantId: null, items: new Map(), version: 0 };
      this.carts.set(userId, c);
    }
    return c;
  }
}

import { randomUUID } from "node:crypto";
import { newVisitorState, weightOf, type VisitorState } from "./visitor-state";

/**
 * Every live demo visitor's state, in memory, bounded three ways (ADR-0005):
 *
 * - a visitor idle for `idleMs` (24 hours) is gone;
 * - at most `maxVisitors` states are kept; making room evicts the visitor idle longest;
 * - the states together hold at most `maxWeight` entries; going over evicts the
 *   visitors idle longest until it fits again.
 *
 * A Map iterates in insertion order, and every touch re-inserts, so the first
 * entry is always the visitor idle longest.
 */
export interface VisitorStoreOptions {
  maxVisitors: number;
  maxWeight: number;
  idleMs: number;
  now?: () => number;
}

export const VISITOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export class VisitorStore {
  private readonly states = new Map<string, VisitorState>();
  private totalWeight = 0;
  private readonly now: () => number;
  /** Visitors removed for room, not for idleness. Reported by the health endpoint. */
  evicted = 0;

  constructor(private readonly options: VisitorStoreOptions) {
    this.now = options.now ?? Date.now;
  }

  /** The visitor's state, or undefined if they have none or it expired. Marks them active. */
  get(id: string | undefined): VisitorState | undefined {
    this.expire();
    if (!id || !VISITOR_ID.test(id)) return undefined;
    const state = this.states.get(id);
    if (!state) return undefined;
    state.lastSeen = this.now();
    this.states.delete(id);
    this.states.set(id, state);
    return state;
  }

  /** A new, empty state under a fresh random id. */
  create(): VisitorState {
    this.expire();
    while (this.states.size >= this.options.maxVisitors) this.evictOldest();
    const state = newVisitorState(randomUUID(), this.now());
    this.states.set(state.id, state);
    this.totalWeight += state.weight;
    return state;
  }

  /** Call after changing a state: re-weighs it and evicts others if the total is over. */
  changed(state: VisitorState) {
    if (this.states.get(state.id) !== state) return;
    const w = weightOf(state);
    this.totalWeight += w - state.weight;
    state.weight = w;
    while (this.totalWeight > this.options.maxWeight && this.states.size > 1) this.evictOldest(state.id);
  }

  delete(id: string | undefined) {
    const state = id ? this.states.get(id) : undefined;
    if (!state) return;
    this.states.delete(state.id);
    this.totalWeight -= state.weight;
  }

  /** Drops every state idle for longer than idleMs. */
  expire() {
    const cutoff = this.now() - this.options.idleMs;
    for (const state of this.states.values()) {
      if (state.lastSeen > cutoff) break;
      this.delete(state.id);
    }
  }

  stats() {
    this.expire();
    return { visitors: this.states.size, weight: this.totalWeight, evicted: this.evicted };
  }

  private evictOldest(except?: string) {
    for (const id of this.states.keys()) {
      if (id === except) continue;
      this.delete(id);
      this.evicted++;
      return;
    }
  }
}

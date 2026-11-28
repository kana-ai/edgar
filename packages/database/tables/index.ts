import type { AgentTables } from './agents';
import type { ChatTables } from './chat';
import type { DeliveryTables } from './delivery';
import type { EngineTables } from './engine';
import type { FeedTables } from './feeds';
import type { RuntimeTables } from './runtime';
import type { WorkspaceTables } from './workspace';

/** Every table the migrations create, by name. */
export interface Tables
  extends
    WorkspaceTables,
    EngineTables,
    DeliveryTables,
    AgentTables,
    RuntimeTables,
    FeedTables,
    ChatTables {}

export * from './agents';
export type * from './chat';
export * from './delivery';
export * from './engine';
export * from './feeds';
export type * from './json';
export * from './runtime';
export type * from './workspace';

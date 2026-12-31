import { z } from 'zod';
import { PromptTemplateSchema } from '../prompt/index.js';
import { ITEM_TYPE_ALLMA_PROMPT_TEMPLATE, ITEM_TYPE_ALLMA_FLOW_DEFINITION, ITEM_TYPE_ALLMA_EXTERNAL_STEP_REGISTRY, ITEM_TYPE_ALLMA_AGENT } from '../common/core.js'; 
import { StepTypeSchema } from '../steps/index.js';
import { AgentSchema } from '../agent/agent.js'; 

// --- Prompt Template Storage Items (Versioned Model) ---

export const PromptTemplateMetadataStorageItemSchema = z.object({
  PK: z.string().startsWith('PROMPT_TEMPLATE#'),
  SK: z.literal('METADATA'),
  itemType: z.literal(ITEM_TYPE_ALLMA_PROMPT_TEMPLATE),
  id: z.string(),
  name: z.string(),
  description: z.string().optional().nullable(),
  latestVersion: z.number().int().positive(),
  publishedVersion: z.number().int().positive().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type PromptTemplateMetadataStorageItem = z.infer<typeof PromptTemplateMetadataStorageItemSchema>;

export const PromptTemplateVersionStorageItemSchema = PromptTemplateSchema.extend({
  PK: z.string().startsWith('PROMPT_TEMPLATE#'),
  SK: z.string().startsWith('VERSION#'),
  itemType: z.literal(ITEM_TYPE_ALLMA_PROMPT_TEMPLATE),
});
export type PromptTemplateVersionStorageItem = z.infer<typeof PromptTemplateVersionStorageItemSchema>;

// --- Flow Definition Storage Items (Versioned Model) ---

export const FlowMetadataStorageItemSchema = z.object({
  PK: z.string().startsWith('FLOW_DEF#'),
  SK: z.literal('METADATA'),
  itemType: z.literal(ITEM_TYPE_ALLMA_FLOW_DEFINITION),
  id: z.string(),
  name: z.string(),
  description: z.string().optional().nullable(),
  tags: z.array(z.string()).optional().default([]),
  flowVariables: z.record(z.any()).optional().default({}),
  latestVersion: z.number().int().positive(),
  publishedVersion: z.number().int().positive().optional(),
  /** Id of the config bundle (CDK config import) that last imported this flow. Absent for flows made elsewhere. */
  configBundleId: z.string().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type FlowMetadataStorageItem = z.infer<typeof FlowMetadataStorageItemSchema>;

// --- Agent Storage Items ---

/**
 * Storage schema for an Agent's metadata record.
 */
export const AgentMetadataStorageItemSchema = AgentSchema.extend({
    PK: z.string().startsWith('AGENT#'),
    SK: z.literal('METADATA'),
    itemType: z.literal(ITEM_TYPE_ALLMA_AGENT),
});
export type AgentMetadataStorageItem = z.infer<typeof AgentMetadataStorageItemSchema>;

/**
 * Storage schema for the mapping between a Flow and an Agent.
 * This allows efficiently finding all agents a flow belongs to.
 */
export const FlowAgentMappingStorageItemSchema = z.object({
    PK: z.string().startsWith('FLOW_DEF#'), // PK is the flow's PK
    SK: z.string().startsWith('AGENT#'),   // SK is the agent's PK prefix + ID
});
export type FlowAgentMappingStorageItem = z.infer<typeof FlowAgentMappingStorageItemSchema>;

// --- External Step Registry Item ---

export const ExternalStepRegistryItemSchema = z.object({
  PK: z.string(), // e.g., EXTERNAL_STEP#allma-data-ingestion/crawler
  SK: z.literal('METADATA'),
  itemType: z.literal(ITEM_TYPE_ALLMA_EXTERNAL_STEP_REGISTRY),
  moduleIdentifier: z.string(), // e.g., allma-data-ingestion/crawler
  lambdaArn: z.string(),
  displayName: z.string(),
  description: z.string().optional(),
  stepType: StepTypeSchema, // e.g., DATA_LOAD
  defaultConfig: z.record(z.any()), // Default configuration for the step
});
export type ExternalStepRegistryItem = z.infer<typeof ExternalStepRegistryItemSchema>;
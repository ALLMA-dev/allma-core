import { AllmaExportFormat, ImportApiResponse, StepDefinitionSchema, FlowDefinitionSchema, PromptTemplateSchema, McpConnectionSchema, StepDefinition, FlowDefinition, AgentSchema, Agent, applyFlowImportDefaults, collectCustomConfigWarnings } from '@allma/core-types';
import { FlowDefinitionService } from '../allma-admin/services/flow-definition.service.js';
import { StepDefinitionService } from '../allma-admin/services/step-definition.service.js';
import { PromptTemplateService } from '../allma-admin/services/prompt-template.service.js';
import { McpConnectionService } from '../allma-admin/services/mcp-connection.service.js';
import { AgentService } from '../allma-admin/services/agent.service.js';
import { validateAllmaConfig, ValidationResult, log_warn, log_info } from '@allma/core-sdk';

export class AllmaImporterService {
  /**
   * Validates the raw data for an import operation by calling the centralized validator from the SDK.
   * @param rawData The raw, unparsed data from the import request.
   * @param sourceFileName Optional name of the source file for more descriptive error messages.
   * @returns A discriminated union indicating success with parsed data, or failure with structured errors.
   */
  public validateImportData(rawData: unknown, sourceFileName?: string): ValidationResult {
    // This delegates to the centralized validator in the SDK.
    return validateAllmaConfig(rawData, sourceFileName);
  }

  public async import(
    data: AllmaExportFormat,
    options: { overwrite: boolean; configBundleId?: string }
  ): Promise<ImportApiResponse> {
    const result: ImportApiResponse = {
      created: { flows: 0, steps: 0, prompts: 0, mcpConnections: 0, agents: 0 },
      updated: { flows: 0, steps: 0, prompts: 0, mcpConnections: 0, agents: 0 },
      skipped: { flows: 0, steps: 0, prompts: 0, mcpConnections: 0, agents: 0 },
      errors: [],
    };

    // Step 1: Import Step Definitions
    if (data.stepDefinitions) {
      for (const step of data.stepDefinitions) {
        try {
          const existing = await StepDefinitionService.get(step.id);
          if (existing) {
            if (options.overwrite) {
              await StepDefinitionService.update(step.id, step);
              result.updated.steps++;
            } else {
              result.skipped.steps++;
            }
          } else {
            await StepDefinitionService.create(step as any);
            result.created.steps++;
          }
        } catch (error: any) {
          result.errors.push({
            id: step.id,
            type: 'step',
            message: error.message || 'An unknown error occurred',
          });
        }
      }
    }

    // Step 2: Import Prompt Templates
    if (data.promptTemplates) {
        for (const prompt of data.promptTemplates) {
          try {
            const existingMaster = await PromptTemplateService.getMaster(prompt.id);
            if (existingMaster) {
              if (options.overwrite) {
                await PromptTemplateService.updateMaster(prompt.id, {
                    name: prompt.name,
                    description: prompt.description,
                });

                const existingVersion = await PromptTemplateService.getVersion(prompt.id, prompt.version);
                if (existingVersion) {
                  await PromptTemplateService.updateVersion(prompt.id, prompt.version, prompt, { ignorePublishedStatus: true });
                } else {
                  await PromptTemplateService.createVersionFromImport(prompt.id, prompt);
                }
                if (prompt.isPublished) {
                    await PromptTemplateService.publishVersion(prompt.id, prompt.version);
                }
                result.updated.prompts++;
              } else {
                result.skipped.prompts++;
              }
            } else {
              await PromptTemplateService.createPromptFromImport(prompt);
              result.created.prompts++;
            }
          } catch (error: any) {
            result.errors.push({
              id: prompt.id,
              type: 'prompt',
              message: error.message || 'An unknown error occurred',
            });
          }
        }
    }

    // Step 3: Import Flow Definitions
    if (data.flows) {
        for (const flow of data.flows) {
          try {
            // Re-parse the flow object.
            // It ensures that optional fields with defaults (like `flowVariables`) are
            // correctly initialized on the object before it's passed to any service.
            // Authoring-format flows omit the server-owned `createdAt`/`updatedAt`
            // fields; stamp them (and default `version`) at import time so they pass
            // the full schema. Full flows already carrying these are unchanged.
            const stampedFlow = applyFlowImportDefaults(flow as Record<string, unknown>, new Date().toISOString());
            const parsedFlow = FlowDefinitionSchema.parse(stampedFlow) as FlowDefinition;

            // Non-fatal warn-mode lint (Flows-as-Code Phase 0): validate each step's
            // `customConfig` against the module-config registry and log any mismatches.
            // This never throws and never blocks import; enforcement is a later phase.
            const customConfigWarnings = collectCustomConfigWarnings(parsedFlow);
            if (customConfigWarnings.length > 0) {
              log_warn(
                'Flow import: one or more steps have a customConfig that does not match its module schema. Non-fatal; the flow was still imported.',
                { flowId: parsedFlow.id, flowVersion: parsedFlow.version, warnings: customConfigWarnings },
                parsedFlow.id,
              );
            }

            const existingMaster = await FlowDefinitionService.getMaster(parsedFlow.id);
            if (existingMaster) {
              if (options.overwrite) {
                const name = parsedFlow.name as string;
                const description = parsedFlow.description as string;
                const tags = parsedFlow.tags as string[];
                await FlowDefinitionService.updateMaster(parsedFlow.id, {
                    name,
                    description,
                    tags,
                    ...(parsedFlow.flowVariables && { flowVariables: parsedFlow.flowVariables }),
                    configBundleId: options.configBundleId,
                });

                const existingVersion = await FlowDefinitionService.getVersion(parsedFlow.id, parsedFlow.version);
                if (existingVersion) {
                  // The updateVersion service handles hydration, validation, and persistence.
                  await FlowDefinitionService.updateVersion(parsedFlow.id, parsedFlow.version, parsedFlow, { ignorePublishedStatus: true });
                } else {
                  await FlowDefinitionService.createVersionFromImport(parsedFlow);
                }
                if (parsedFlow.isPublished) {
                    await FlowDefinitionService.publishVersion(parsedFlow.id, parsedFlow.version);
                }
                result.updated.flows++;
              } else {
                result.skipped.flows++;
              }
            } else {
              // The create service also handles hydration and validation.
              await FlowDefinitionService.createFlowFromImport(parsedFlow);
              if (options.configBundleId) {
                await FlowDefinitionService.updateMaster(parsedFlow.id, { configBundleId: options.configBundleId });
              }
              result.created.flows++;
            }
          } catch (error: any) {
            result.errors.push({
              id: flow.id,
              type: 'flow',
              message: error.message || 'An unknown error occurred',
            });
          }
        }
    }

    // Step 4: Import MCP Connections
    if (data.mcpConnections) {
      for (const connection of data.mcpConnections) {
        try {
          const existing = await McpConnectionService.get(connection.id);
          if (existing) {
            if (options.overwrite) {
              const { id, createdAt, updatedAt, ...updateData } = connection;
              await McpConnectionService.update(connection.id, updateData);
              result.updated.mcpConnections++;
            } else {
              result.skipped.mcpConnections++;
            }
          } else {
            const { createdAt, updatedAt, ...createData } = connection;
            await McpConnectionService.create(createData);
            result.created.mcpConnections++;
          }
        } catch (error: any) {
          result.errors.push({
            id: connection.id,
            type: 'mcpConnection',
            message: error.message || 'An unknown error occurred during MCP connection import',
          });
        }
      }
    }

    // Step 5: Import Agents
    if (data.agents) {
        for (const agent of data.agents) {
            try {
                const existing = await AgentService.get(agent.id);
                if (existing) {
                    if (options.overwrite) {
                        const { id, createdAt, updatedAt, ...updateData } = agent;
                        await AgentService.update(agent.id, updateData);
                        result.updated.agents++;
                    } else {
                        result.skipped.agents++;
                    }
                } else {
                    const { createdAt, updatedAt, ...createData } = agent;
                    await AgentService.create(createData as Agent);
                    result.created.agents++;
                }
            } catch (error: any) {
                result.errors.push({
                    id: agent.id,
                    type: 'agent',
                    message: error.message || 'An unknown error occurred during Agent import',
                });
            }
        }
    }

    // Runs last and only on a clean, non-empty import: a failed or empty bundle must never take flows down.
    if (options.configBundleId && result.errors.length === 0 && data.flows?.length) {
      await this.unpublishRemovedFlows(options.configBundleId, new Set(data.flows.map((f) => f.id)), result);
    }

    return result;
  }

  /**
   * Unpublishes (never deletes) published flows that this bundle imported earlier and no longer contains.
   * Flows with no readable owner marker stay published and are logged; flows owned by another bundle are left alone.
   * The GSI used by listMasters does not project `configBundleId`, so the marker is read from the master item.
   */
  private async unpublishRemovedFlows(configBundleId: string, bundleFlowIds: Set<string>, result: ImportApiResponse): Promise<void> {
    const unpublishedFlowIds: string[] = [];
    const unknownOwnerFlowIds: string[] = [];

    const listed = await FlowDefinitionService.listMasters();
    for (const { id, publishedVersion } of listed) {
      if (!publishedVersion || bundleFlowIds.has(id)) continue;
      try {
        const master = await FlowDefinitionService.getMaster(id);
        const owner = master?.configBundleId;
        if (typeof owner !== 'string' || owner.length === 0) {
          unknownOwnerFlowIds.push(id);
        } else if (owner === configBundleId && master?.publishedVersion) {
          await FlowDefinitionService.unpublishVersion(id, master.publishedVersion);
          unpublishedFlowIds.push(id);
        }
      } catch (error: any) {
        result.errors.push({ id, type: 'flow', message: error.message || 'An unknown error occurred while unpublishing a flow removed from the bundle' });
      }
    }

    if (unknownOwnerFlowIds.length > 0) {
      log_warn(
        'Config import left published flows that are not in the bundle: their owner is unknown (no bundle marker), so they were not unpublished.',
        { configBundleId, flowIds: unknownOwnerFlowIds },
      );
    }
    if (unpublishedFlowIds.length > 0) {
      log_info('Config import unpublished flows removed from the bundle.', { configBundleId, flowIds: unpublishedFlowIds });
      result.unpublishedFlowIds = unpublishedFlowIds;
    }
  }
}
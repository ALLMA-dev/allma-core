import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { AllmaImporterService } from '../services/allma-importer.service.js';
import { AllmaExportFormat, StepDefinition, FlowDefinition, PromptTemplate, McpConnection, Agent } from '@allma/core-types';
import { sendCloudFormationResponse, CloudFormationEvent, log_info, log_error } from '@allma/core-sdk';
import fs from 'fs';
import path from 'path';
import AdmZip from 'adm-zip';
import { Readable } from 'stream';

const s3Client = new S3Client({});

/**
 * Downloads an asset from S3 to a local temporary file.
 * @param bucket The S3 bucket name.
 * @param key The S3 object key.
 * @returns The local file path where the asset was saved.
 */
async function downloadAsset(bucket: string, key: string): Promise<string> {
  const command = new GetObjectCommand({ Bucket: bucket, Key: key });
  const response = await s3Client.send(command);
  const localPath = path.join('/tmp', path.basename(key));
  
  if (response.Body instanceof Readable) {
    const writer = fs.createWriteStream(localPath);
    response.Body.pipe(writer);
    return new Promise((resolve, reject) => {
      writer.on('finish', () => resolve(localPath));
      writer.on('error', reject);
    });
  }
  
  throw new Error('Failed to download asset from S3.');
}

/**
 * Validates and aggregates config data from a single file.
 * This now uses the centralized validation service.
 * @param data The parsed JSON data from a file.
 * @param allStepDefinitions Accumulator for step definitions.
 * @param allFlows Accumulator for flows.
 * @param allPromptTemplates Accumulator for prompt templates.
 * @param allMcpConnections Accumulator for MCP connections.
 * @param allAgents Accumulator for agents.
 * @param sourceFileName The name of the file for error reporting.
 */
function aggregateConfigData(
  data: unknown,
  allStepDefinitions: StepDefinition[],
  allFlows: FlowDefinition[],
  allPromptTemplates: PromptTemplate[],
  allMcpConnections: McpConnection[],
  allAgents: Agent[],
  sourceFileName: string
): void {
  const importer = new AllmaImporterService();
  const validationResult = importer.validateImportData(data, sourceFileName);

  if (!validationResult.success) {
    // Format the structured error for clear logging in CloudFormation/CDK output.
    const errorMessages: string[] = [];
    validationResult.error.formErrors.forEach(err => errorMessages.push(err));
    for (const [field, errors] of Object.entries(validationResult.error.fieldErrors)) {
      if (errors) {
        errorMessages.push(`Field '${field}': ${errors.join(', ')}`);
      }
    }
    throw new Error(`Validation failed for ${sourceFileName}:\n- ${errorMessages.join('\n- ')}`);
  }

  const config = validationResult.data;
  if (config.stepDefinitions) {
    allStepDefinitions.push(...config.stepDefinitions);
  }
  if (config.flows) {
    allFlows.push(...config.flows);
  }
  if (config.promptTemplates) {
    allPromptTemplates.push(...config.promptTemplates);
  }
  if (config.mcpConnections) {
    allMcpConnections.push(...config.mcpConnections);
  }
  if (config.agents) {
    allAgents.push(...config.agents);
  }
}

/**
 * A utility to check if an item is a non-array, non-null object.
 */
function isObject(item: any): item is Record<string, any> {
  return (item && typeof item === 'object' && !Array.isArray(item));
}


export async function handler(event: CloudFormationEvent): Promise<void> {
  const { RequestType, ResourceProperties } = event;
  const { S3Bucket, S3Key, DeploymentParameters, BundleId } = ResourceProperties;

  try {
    if (RequestType === 'Delete') {
      await sendCloudFormationResponse(event, 'SUCCESS');
      return;
    }

    if (RequestType === 'Create' || RequestType === 'Update') {
      const localAssetPath = await downloadAsset(S3Bucket, S3Key);

      // Recursive renderer function to replace placeholders in config files.
      const renderTemplates = (value: any): any => {
        if (!DeploymentParameters) return value; // No-op if params aren't passed
        if (typeof value === 'string') {
            return value
                .replace(/{{stage}}/g, DeploymentParameters.stage)
                .replace(/{{accountId}}/g, DeploymentParameters.accountId)
                .replace(/{{region}}/g, DeploymentParameters.region);
        }
        if (Array.isArray(value)) {
            return value.map(item => renderTemplates(item));
        }
        if (isObject(value)) {
            const newObj: { [key: string]: any } = {};
            for (const key in value) {
              if (Object.prototype.hasOwnProperty.call(value, key)) {
                newObj[key] = renderTemplates(value[key]);
              }
            }
            return newObj;
        }
        return value;
      };

      const allStepDefinitions: StepDefinition[] = [];
      const allFlows: FlowDefinition[] = [];
      const allPromptTemplates: PromptTemplate[] = [];
      const allMcpConnections: McpConnection[] = [];
      const allAgents: Agent[] = [];

      if (S3Key.endsWith('.zip')) {
        const zip = new AdmZip(localAssetPath);
        const zipEntries = zip.getEntries();

        for (const entry of zipEntries) {
          if (!entry.isDirectory && entry.entryName.endsWith('.json')) {
            const fileContent = entry.getData().toString('utf8');
            let jsonData = JSON.parse(fileContent);

            // Apply rendering to flowVariables
            if (jsonData.flows && Array.isArray(jsonData.flows)) {
                jsonData.flows.forEach((flow: any) => {
                    if (flow.flowVariables) {
                        flow.flowVariables = renderTemplates(flow.flowVariables);
                    }
                });
            }

            aggregateConfigData(jsonData, allStepDefinitions, allFlows, allPromptTemplates, allMcpConnections, allAgents, entry.entryName);
          }
        }
      } else {
        const fileContent = fs.readFileSync(localAssetPath, 'utf8');
        let jsonData = JSON.parse(fileContent);

        // Apply rendering to flowVariables
        if (jsonData.flows && Array.isArray(jsonData.flows)) {
            jsonData.flows.forEach((flow: any) => {
                if (flow.flowVariables) {
                    flow.flowVariables = renderTemplates(flow.flowVariables);
                }
            });
        }
        aggregateConfigData(jsonData, allStepDefinitions, allFlows, allPromptTemplates, allMcpConnections, allAgents, path.basename(S3Key));
      }

      const finalConfig: AllmaExportFormat = {
        formatVersion: '1.0',
        exportedAt: new Date().toISOString(),
        stepDefinitions: allStepDefinitions,
        flows: allFlows,
        promptTemplates: allPromptTemplates,
        mcpConnections: allMcpConnections,
        agents: allAgents,
      };

      const importer = new AllmaImporterService();
      const result = await importer.import(finalConfig, {
        overwrite: true,
        // An old template without BundleId (e.g. on rollback) must neither stamp nor prune.
        configBundleId: typeof BundleId === 'string' && BundleId.length > 0 ? BundleId : undefined,
      });

      log_info('Import summary', { result });

      if (result.errors.length > 0) {
        const errorSummary = result.errors.map(e => `[${e.type}:${e.id}] ${e.message}`).join('; ');
        throw new Error(`Import failed with ${result.errors.length} errors: ${errorSummary}`);
      }

      await sendCloudFormationResponse(event, 'SUCCESS', { ImportedItems: result.created.flows + result.created.steps });
      return;
    }

    await sendCloudFormationResponse(event, 'SUCCESS');
  } catch (error: unknown) {
    const details = error instanceof Error ? { error: error.message, stack: error.stack } : { error: String(error) };
    log_error('Failed to process CDK configuration import', details);
    await sendCloudFormationResponse(event, 'FAILED', { Error: details.error });
  }
}
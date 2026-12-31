import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, it, expect } from 'vitest';
import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { AllmaStack } from '../../dist/lib/allma-stack.js';

const RESULT_WRITER_V2_FLAG = '@aws-cdk/aws-stepfunctions:useDistributedMapResultWriterV2';

const adminShellAssets = fs.mkdtempSync(path.join(os.tmpdir(), 'allma-admin-shell-'));
fs.writeFileSync(path.join(adminShellAssets, 'index.html'), '<html></html>');

function synthStateMachineStates(flagValue: boolean | undefined): Record<string, any> {
  const app = new cdk.App({
    context: {
      'aws:cdk:bundling-stacks': [],
      ...(flagValue !== undefined && { [RESULT_WRITER_V2_FLAG]: flagValue }),
    },
  });
  const stack = new AllmaStack(app, 'TestAllmaStack', {
    env: { account: '123456789012', region: 'us-east-1' },
    stageConfig: {
      awsAccountId: '123456789012',
      aiApiKeySecretArn: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:ai-key',
      ses: { verifiedDomain: 'mail.example.com' },
    },
    adminShell: { assetPath: adminShellAssets },
  });
  const template = Template.fromStack(stack);
  // CloudFormation intrinsics are replaced by a `${Ref:LogicalId}` marker so the ASL parses as JSON.
  const definitions = Object.values(template.findResources('AWS::StepFunctions::StateMachine'))
    .map(resource => resource.Properties.DefinitionString?.['Fn::Join']?.[1])
    .filter(Boolean)
    .map((parts: unknown[]) => parts
      .map(part => (typeof part === 'string' ? part : `\${${Object.keys(part as object)[0]}:${Object.values(part as object)[0]}}`))
      .join(''));
  const orchestrator = definitions.find(definition => definition.includes('ExecuteBranchesInParallel'));
  expect(orchestrator).toBeDefined();
  return findStates(JSON.parse(orchestrator!));
}

function findStates(node: unknown, found: Record<string, any> = {}): Record<string, any> {
  if (Array.isArray(node)) {
    node.forEach(child => findStates(child, found));
  } else if (node && typeof node === 'object') {
    const record = node as Record<string, any>;
    if (record.States && typeof record.States === 'object') Object.assign(found, record.States);
    Object.values(record).forEach(child => findStates(child, found));
  }
  return found;
}

describe('Distributed Map ResultWriter', () => {
  it.each([
    ['ExecuteBranchesInParallel', 'map_results_inline'],
    ['ExecuteBranchesFromS3', 'map_results_manifest'],
  ])('%s writes results under %s with the flag on, off and unset', (stateName, prefix) => {
    const rendered = [true, false, undefined].map(flag => synthStateMachineStates(flag)[stateName].ResultWriter);

    for (const writer of rendered) {
      expect(writer.Resource).toMatch(/:states:::s3:putObject$/);
      expect(writer.Parameters.Prefix).toBe(prefix);
      expect(writer.Parameters.Bucket).toMatch(/^\$\{Ref:.*ExecutionTracesBucket/);
      expect(writer.WriterConfig).toBeUndefined();
    }
    expect(rendered[0]).toEqual(rendered[1]);
    expect(rendered[1]).toEqual(rendered[2]);
  });
});

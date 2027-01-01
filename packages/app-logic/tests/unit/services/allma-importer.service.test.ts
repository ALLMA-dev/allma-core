import { describe, it, expect, beforeEach, onTestFinished, vi } from 'vitest';
import { DynamoDBDocumentClient, DeleteCommand, GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { StepType, AllmaExportFormat, ITEM_TYPE_ALLMA_FLOW_DEFINITION, PermanentStepError } from '@allma/core-types';
import { mockClient } from '../_helpers/aws-mock.js';
import { captureLogs } from '../_helpers/logger.js';

process.env.ALLMA_CONFIG_TABLE_NAME = 'test-config-table';
vi.hoisted(() => {
  process.env.LOG_LEVEL = 'WARN';
});

const { AllmaImporterService } = await import('../../../src/services/allma-importer.service.js');
const { PromptTemplateService } = await import('../../../src/allma-admin/services/prompt-template.service.js');
const { loadFlowDefinition } = await import('../../../src/allma-core/config-loader.js');

const ddbMock = mockClient(DynamoDBDocumentClient);
const NOW = '2026-01-01T00:00:00.000Z';
const FLOW_PK = 'FLOW_DEF#flow-1';
const PROMPT_PK = 'PROMPT_TEMPLATE#prompt-1';

let table: Map<string, Record<string, unknown>>;

const seed = (item: Record<string, unknown>) => table.set(`${item.PK}|${item.SK}`, item);

const flow = (version: number, isPublished: boolean) => ({
  id: 'flow-1',
  name: 'Flow One',
  version,
  isPublished,
  startStepInstanceId: 'start',
  steps: { start: { stepInstanceId: 'start', stepType: StepType.NO_OP, displayName: 'Start' } },
  createdAt: NOW,
  updatedAt: NOW,
});

const prompt = (version: number, isPublished: boolean) => ({
  id: 'prompt-1',
  name: 'Prompt One',
  content: 'Hello {{name}}',
  version,
  isPublished,
  createdAt: NOW,
  updatedAt: NOW,
});

const seedMaster = (pk: string, latestVersion: number, publishedVersion?: number) =>
  seed({ PK: pk, SK: 'METADATA', id: pk.split('#')[1], name: 'Existing', latestVersion, publishedVersion, createdAt: NOW, updatedAt: NOW });

const importData = (data: Partial<AllmaExportFormat>) =>
  new AllmaImporterService().import({ formatVersion: '1.0', exportedAt: NOW, ...data } as AllmaExportFormat, { overwrite: true });

const transactItems = () => ddbMock.commandCalls(TransactWriteCommand).flatMap((c) => c.args[0].input.TransactItems ?? []);
const puts = () => transactItems().flatMap((t) => (t.Put ? [t.Put] : []));
const updates = () => transactItems().flatMap((t) => (t.Update ? [t.Update] : []));

beforeEach(() => {
  ddbMock.reset();
  table = new Map();
  ddbMock.on(GetCommand).callsFake((input) => ({ Item: table.get(`${input.Key.PK}|${input.Key.SK}`) }));
  ddbMock.on(QueryCommand).callsFake((input) => ({
    Items: [...table.values()].filter((i) => i.PK === input.ExpressionAttributeValues[':pk'] && String(i.SK).startsWith('VERSION#')),
  }));
  ddbMock.on(UpdateCommand).callsFake((input) => ({ Attributes: table.get(`${input.Key.PK}|${input.Key.SK}`) }));
});

describe('AllmaImporterService.import — new version of an existing entity', () => {
  it('creates an unpublished new flow version and advances latestVersion', async () => {
    seedMaster(FLOW_PK, 1, 1);
    seed({ PK: FLOW_PK, SK: 'VERSION#1', ...flow(1, true) });

    const result = await importData({ flows: [flow(2, false)] as AllmaExportFormat['flows'] });

    expect(result.errors).toEqual([]);
    expect(result.updated.flows).toBe(1);
    const versionPut = puts().find((p) => p.Item?.SK === 'VERSION#2');
    expect(versionPut).toMatchObject({ ConditionExpression: 'attribute_not_exists(PK)', Item: { isPublished: false, version: 2 } });
    expect(updates().find((u) => u.Key?.SK === 'METADATA' && u.ExpressionAttributeValues?.[':latest'] !== undefined))
      .toMatchObject({ ExpressionAttributeValues: { ':latest': 2, ':expected': 1 } });
    expect(updates().some((u) => u.UpdateExpression?.includes('publishedVersion'))).toBe(false);
  });

  it('publishes the new flow version when the import marks it published', async () => {
    seedMaster(FLOW_PK, 1, 1);
    seed({ PK: FLOW_PK, SK: 'VERSION#1', ...flow(1, true) });

    const result = await importData({ flows: [flow(2, true)] as AllmaExportFormat['flows'] });

    expect(result.errors).toEqual([]);
    expect(result.updated.flows).toBe(1);
    const all = updates();
    expect(all).toContainEqual(expect.objectContaining({
      Key: { PK: FLOW_PK, SK: 'METADATA' },
      UpdateExpression: expect.stringContaining('publishedVersion = :v'),
      ExpressionAttributeValues: expect.objectContaining({ ':v': 2 }),
    }));
    expect(all).toContainEqual(expect.objectContaining({
      Key: { PK: FLOW_PK, SK: 'VERSION#2' },
      ExpressionAttributeValues: expect.objectContaining({ ':p': true }),
    }));
    expect(all).toContainEqual(expect.objectContaining({
      Key: { PK: FLOW_PK, SK: 'VERSION#1' },
      ExpressionAttributeValues: expect.objectContaining({ ':false': false }),
    }));
  });

  it('fills a missing slot below latestVersion without moving latestVersion back', async () => {
    seedMaster(FLOW_PK, 3, 3);

    const result = await importData({ flows: [flow(2, false)] as AllmaExportFormat['flows'] });

    expect(result.errors).toEqual([]);
    expect(puts().find((p) => p.Item?.SK === 'VERSION#2')).toBeDefined();
    expect(updates().find((u) => u.Key?.SK === 'METADATA'))
      .toMatchObject({ ExpressionAttributeValues: { ':latest': 3, ':expected': 3 } });
  });

  it('creates and publishes a new prompt version', async () => {
    seedMaster(PROMPT_PK, 1, 1);
    seed({ PK: PROMPT_PK, SK: 'VERSION#1', ...prompt(1, true) });

    const result = await importData({ promptTemplates: [prompt(2, true)] as AllmaExportFormat['promptTemplates'] });

    expect(result.errors).toEqual([]);
    expect(result.updated.prompts).toBe(1);
    expect(puts().find((p) => p.Item?.SK === 'VERSION#2')).toMatchObject({ ConditionExpression: 'attribute_not_exists(PK)' });
    expect(updates()).toContainEqual(expect.objectContaining({
      Key: { PK: PROMPT_PK, SK: 'METADATA' },
      ExpressionAttributeValues: expect.objectContaining({ ':v': 2 }),
    }));
  });

  it('publishes a prompt imported for an unseen id', async () => {
    const result = await importData({ promptTemplates: [prompt(1, true)] as AllmaExportFormat['promptTemplates'] });

    expect(result.errors).toEqual([]);
    expect(result.created.prompts).toBe(1);
    expect(puts().find((p) => p.Item?.SK === 'METADATA')).toMatchObject({ Item: { publishedVersion: 1 } });
    expect(puts().find((p) => p.Item?.SK === 'VERSION#1')).toMatchObject({ Item: { isPublished: true } });
  });

  it('still overwrites an existing version slot in place', async () => {
    seedMaster(FLOW_PK, 1);
    seed({ PK: FLOW_PK, SK: 'VERSION#1', ...flow(1, false) });

    const result = await importData({ flows: [flow(1, false)] as AllmaExportFormat['flows'] });

    expect(result.errors).toEqual([]);
    expect(result.updated.flows).toBe(1);
    expect(puts()).toHaveLength(1);
    expect(puts()[0].ConditionExpression).toBe('attribute_exists(PK)');
  });
});

describe('deleteVersion after an import left a version gap', () => {
  it('moves latestVersion to the highest remaining version', async () => {
    seedMaster(PROMPT_PK, 5);
    seed({ PK: PROMPT_PK, SK: 'VERSION#2', ...prompt(2, false) });
    seed({ PK: PROMPT_PK, SK: 'VERSION#5', ...prompt(5, false) });

    await PromptTemplateService.deleteVersion('prompt-1', 5);

    expect(updates().find((u) => u.Key?.SK === 'METADATA'))
      .toMatchObject({ ExpressionAttributeValues: expect.objectContaining({ ':latest': 2, ':currentVersion': 5 }) });
  });
});


describe('AllmaImporterService.import — pruning flows removed from the bundle', () => {
  const BUNDLE = 'stack/Importer';
  const flowOf = (id: string, isPublished = true) => ({ ...flow(1, isPublished), id, name: id });
  const pk = (id: string) => `FLOW_DEF#${id}`;
  const master = (id: string) => table.get(`${pk(id)}|METADATA`);
  const version = (id: string) => table.get(`${pk(id)}|VERSION#1`);
  const importBundle = (flowIds: string[], configBundleId: string | null = BUNDLE) =>
    new AllmaImporterService().import(
      { formatVersion: '1.0', exportedAt: NOW, flows: flowIds.map((id) => flowOf(id)) } as AllmaExportFormat,
      { overwrite: true, configBundleId: configBundleId ?? undefined },
    );

  const seedFlow = (id: string, owner: unknown, published = true) => {
    seed({
      PK: pk(id), SK: 'METADATA', itemType: ITEM_TYPE_ALLMA_FLOW_DEFINITION, id, name: id, latestVersion: 1,
      ...(published && { publishedVersion: 1 }), ...(owner !== undefined && { configBundleId: owner }), createdAt: NOW, updatedAt: NOW,
    });
    seed({ PK: pk(id), SK: 'VERSION#1', ...flowOf(id, published), authoringSource: 'visual' });
  };

  // Applies the `SET a = :v` / `REMOVE a` expressions the services write, so consecutive imports see each other's state.
  const apply = (key: { PK: string; SK: string }, expression: string, names: Record<string, string> = {}, values: Record<string, unknown> = {}) => {
    const item = table.get(`${key.PK}|${key.SK}`);
    if (!item) return undefined;
    for (const [, attr, value] of expression.matchAll(/#?(\w+) = (:\w+)/g)) item[names[`#${attr}`] ?? attr] = values[value];
    for (const [, attr] of expression.matchAll(/REMOVE (\w+)/g)) delete item[attr];
    return item;
  };

  const pageSize = 1;
  beforeEach(() => {
    ddbMock.on(QueryCommand).callsFake((input) => {
      if (input.IndexName !== 'GSI_ListItems_v2') {
        return { Items: [...table.values()].filter((i) => i.PK === input.ExpressionAttributeValues[':pk'] && String(i.SK).startsWith('VERSION#')) };
      }
      // Mirrors the real index: the owner marker is not projected, and results arrive one page at a time.
      const all = [...table.values()]
        .filter((i) => i.SK === 'METADATA' && i.itemType === input.ExpressionAttributeValues[':itemType'])
        .sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const start = input.ExclusiveStartKey ? all.findIndex((i) => i.id === input.ExclusiveStartKey.id) + 1 : 0;
      const page = all.slice(start, start + pageSize);
      return {
        Items: page.map(({ id, name, publishedVersion, latestVersion }) => ({ id, name, publishedVersion, latestVersion })),
        LastEvaluatedKey: start + pageSize < all.length ? { id: page[page.length - 1].id } : undefined,
      };
    });
    ddbMock.on(UpdateCommand).callsFake((input) => ({
      Attributes: apply(input.Key, input.UpdateExpression, input.ExpressionAttributeNames, input.ExpressionAttributeValues),
    }));
    ddbMock.on(TransactWriteCommand).callsFake((input) => {
      for (const t of input.TransactItems) {
        if (t.Put) seed(t.Put.Item);
        if (t.Update) apply(t.Update.Key, t.Update.UpdateExpression, t.Update.ExpressionAttributeNames, t.Update.ExpressionAttributeValues);
      }
      return {};
    });
  });

  it('unpublishes owned flows missing from the bundle across list pages, keeps their data and owner marker, and never deletes', async () => {
    seedFlow('old-a', BUNDLE);
    seedFlow('old-b', BUNDLE);
    seedFlow('old-c', BUNDLE);

    const result = await importBundle(['kept']);

    expect(result.errors).toEqual([]);
    expect(result.unpublishedFlowIds).toEqual(['old-a', 'old-b', 'old-c']);
    for (const id of ['old-a', 'old-b', 'old-c']) {
      expect(master(id)).toMatchObject({ id, configBundleId: BUNDLE, latestVersion: 1 });
      expect(master(id)).not.toHaveProperty('publishedVersion');
      expect(version(id)).toMatchObject({ isPublished: false });
    }
    expect(master('kept')).toMatchObject({ configBundleId: BUNDLE, publishedVersion: 1 });
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0);
    expect(transactItems().some((t) => t.Delete)).toBe(false);
  });

  it('makes an unpublished flow unstartable through LATEST_PUBLISHED', async () => {
    onTestFinished(captureLogs().restore);
    seedFlow('old-a', BUNDLE);

    await importBundle(['kept']);

    await expect(loadFlowDefinition('old-a', 'LATEST_PUBLISHED')).rejects.toBeInstanceOf(PermanentStepError);
  });

  it('publishes a flow again when a later bundle contains it', async () => {
    await importBundle(['flow-a', 'flow-b']);
    await importBundle(['flow-b']);
    expect(master('flow-a')).not.toHaveProperty('publishedVersion');

    await importBundle(['flow-a', 'flow-b']);

    expect(master('flow-a')).toMatchObject({ publishedVersion: 1, configBundleId: BUNDLE });
  });

  it('leaves admin-panel, other-bundle and invalid-marker flows published and names the unknown-owner ones in one warning', async () => {
    const logs = captureLogs();
    onTestFinished(logs.restore);
    seedFlow('admin-made', undefined);
    seedFlow('bad-marker', 42);
    seedFlow('empty-marker', '');
    seedFlow('other-bundle', 'other-stack/Importer');

    const result = await importBundle(['kept']);

    expect(result.errors).toEqual([]);
    expect(result.unpublishedFlowIds).toBeUndefined();
    for (const id of ['admin-made', 'bad-marker', 'empty-marker', 'other-bundle']) expect(master(id)).toHaveProperty('publishedVersion', 1);
    expect(transactItems().some((t) => t.Update?.UpdateExpression?.includes('REMOVE publishedVersion'))).toBe(false);
    expect(logs.withMessage('owner is unknown')).toEqual([
      expect.objectContaining({ level: 'WARN', flowIds: ['admin-made', 'bad-marker', 'empty-marker'] }),
    ]);
  });

  it('prunes nothing when the bundle has no flows', async () => {
    seedFlow('old-a', BUNDLE);

    const result = await new AllmaImporterService().import(
      { formatVersion: '1.0', exportedAt: NOW, flows: [] } as unknown as AllmaExportFormat,
      { overwrite: true, configBundleId: BUNDLE },
    );

    expect(result.unpublishedFlowIds).toBeUndefined();
    expect(master('old-a')).toHaveProperty('publishedVersion', 1);
  });

  it('prunes nothing when the import reports an error', async () => {
    seedFlow('old-a', BUNDLE);

    const result = await new AllmaImporterService().import(
      { formatVersion: '1.0', exportedAt: NOW, flows: [flowOf('kept'), { id: 'invalid' }] } as unknown as AllmaExportFormat,
      { overwrite: true, configBundleId: BUNDLE },
    );

    expect(result.errors).toEqual([expect.objectContaining({ id: 'invalid', type: 'flow' })]);
    expect(master('old-a')).toHaveProperty('publishedVersion', 1);
  });

  it('writes no owner marker and prunes nothing without a bundle id (admin API import)', async () => {
    seedFlow('old-a', BUNDLE);

    const result = await importBundle(['kept'], null);

    expect(result.errors).toEqual([]);
    expect(master('kept')).not.toHaveProperty('configBundleId');
    expect(master('old-a')).toHaveProperty('publishedVersion', 1);
  });

  it('stamps the marker on an existing flow that has none, without unpublishing it', async () => {
    seedFlow('flow-a', undefined);

    await importBundle(['flow-a']);

    expect(master('flow-a')).toMatchObject({ configBundleId: BUNDLE, publishedVersion: 1 });
  });

  it('reports a failed unpublish as an error and still unpublishes the other owned flows', async () => {
    seedFlow('old-a', BUNDLE);
    seedFlow('old-b', BUNDLE);
    ddbMock.on(TransactWriteCommand).callsFake((input) => {
      const items = input.TransactItems as { Update?: { Key: { PK: string; SK: string }; UpdateExpression: string } }[];
      if (items.some((t) => t.Update?.Key.PK === pk('old-a') && t.Update.UpdateExpression.includes('REMOVE publishedVersion'))) {
        throw new Error('throttled');
      }
      for (const t of items) if (t.Update) apply(t.Update.Key, t.Update.UpdateExpression, {}, (t.Update as any).ExpressionAttributeValues);
      return {};
    });

    const result = await importBundle(['kept']);

    expect(result.errors).toEqual([{ id: 'old-a', type: 'flow', message: 'throttled' }]);
    expect(result.unpublishedFlowIds).toEqual(['old-b']);
    expect(master('old-a')).toHaveProperty('publishedVersion', 1);
    expect(master('old-b')).not.toHaveProperty('publishedVersion');
  });
});

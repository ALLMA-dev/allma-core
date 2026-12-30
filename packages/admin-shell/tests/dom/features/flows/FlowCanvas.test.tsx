import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, waitFor } from '@testing-library/react';
import { ReactFlowProvider, useStoreApi } from 'reactflow';
import type { StepInstance } from '@allma/core-types';
import useFlowEditorStore from '../../../../src/features/flows/editor/hooks/useFlowEditorStore.js';
import { flowDefinitionToElements } from '../../../../src/features/flows/editor/flow-utils.js';
import { FlowCanvas } from '../../../../src/features/flows/editor/components/FlowCanvas.js';
import { makeFlow, makeStep } from '../../../_helpers/fixtures/flow-editor.js';
import { renderWithProviders } from '../../../_helpers/render.js';

let flowStore: ReturnType<typeof useStoreApi> | null = null;
function CaptureFlowStore() {
  flowStore = useStoreApi();
  return null;
}

// React Flow draws an edge only when its nodes have a size, and jsdom has no layout.
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: (entries: { target: Element }[]) => void) {}
    observe(target: Element): void { this.callback([{ target }]); }
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1; });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(250);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100);
  Object.assign(SVGElement.prototype, { getBBox: () => ({ x: 0, y: 0, width: 0, height: 0 }) });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('FlowCanvas', () => {
  it('creates one transition for handle and node-body drops, and none for a pane drop', async () => {
    flowStore = null;
    const at = (x: number) => ({ position: { x, y: 0 } }) as Partial<StepInstance>;
    const flow = makeFlow({
      a: makeStep('a', at(0)),
      b: makeStep('b', at(400)),
      c: makeStep('c', at(800)),
      d: makeStep('d', at(1200)),
      e: makeStep('e', at(1600)),
      f: makeStep('f', at(2000)),
    });
    const { nodes, edges } = flowDefinitionToElements(flow as never);
    useFlowEditorStore.getState().setFlow(flow, nodes, edges);
    const noop = () => undefined;
    const { container } = renderWithProviders(
      <ReactFlowProvider>
        <CaptureFlowStore />
        <FlowCanvas onNodeClick={noop} onEdgeClick={noop} onPaneClick={noop} onNodeDoubleClick={noop} onDropOnCanvas={noop} />
      </ReactFlowProvider>,
    );

    await waitFor(() => {
      const found = container.querySelector('.react-flow__node[data-id="a"] .react-flow__handle.source');
      expect(found).not.toBeNull();
    });
    const dragTo = (sourceNodeId: string, target: Element) => {
      fireEvent.mouseEnter(container.querySelector(`.react-flow__node[data-id="${sourceNodeId}"]`)!);
      const sourceHandle = container.querySelector(`.react-flow__node[data-id="${sourceNodeId}"] .react-flow__handle.source.connectable`)!;
      Object.assign(document, { elementFromPoint: () => target, elementsFromPoint: () => [target] });
      act(() => { fireEvent.mouseDown(sourceHandle, { button: 0, clientX: 1, clientY: 1 }); });
      act(() => { fireEvent.mouseMove(document, { clientX: 100, clientY: 10 }); });
      act(() => { fireEvent.mouseUp(target, { clientX: 100, clientY: 10 }); });
    };

    dragTo('a', container.querySelector('.react-flow__node[data-id="b"] .react-flow__handle.target')!);
    let step = useFlowEditorStore.getState().flowDefinition!.steps.a;
    expect(step.defaultNextStepInstanceId).toBe('b');
    expect(step.transitions ?? []).toHaveLength(0);

    dragTo('d', container.querySelector('.react-flow__node[data-id="c"] .react-flow__handle.target')!);
    step = useFlowEditorStore.getState().flowDefinition!.steps.d;
    expect(step.defaultNextStepInstanceId).toBe('c');
    expect(step.transitions ?? []).toHaveLength(0);

    const body = container.querySelector('.react-flow__node[data-id="f"]')!;
    const bodyStart = flowStore!.getState().onConnectStart!;
    const bodyEnd = flowStore!.getState().onConnectEnd!;
    bodyStart(new MouseEvent('mousedown'), { nodeId: 'e', handleId: 'bottom-center', handleType: 'source' });
    const bodyEvent = new MouseEvent('mouseup');
    Object.defineProperty(bodyEvent, 'target', { value: body });
    act(() => bodyEnd(bodyEvent));
    step = useFlowEditorStore.getState().flowDefinition!.steps.e;
    expect(step.defaultNextStepInstanceId).toBe('f');
    expect(step.transitions ?? []).toHaveLength(0);

    dragTo('a', container.querySelector('.react-flow__pane')!);
    expect(useFlowEditorStore.getState().flowDefinition!.steps.e.defaultNextStepInstanceId).toBe('f');
    expect(useFlowEditorStore.getState().flowDefinition!.steps.a.transitions ?? []).toHaveLength(0);
  });

  it('moves a limit exit when its edge is dragged, and adds no transition', async () => {
    flowStore = null;
    const at = (x: number) => ({ position: { x, y: 0 } }) as Partial<StepInstance>;
    const flow = makeFlow({
      a: makeStep('a', {
        ...at(0),
        transitions: [{ condition: '$.x', nextStepInstanceId: 'b', onMaxTransitions: { behavior: 'GO_TO_STEP', nextStepInstanceId: 'c' } }],
      } as never),
      b: makeStep('b', at(400)),
      c: makeStep('c', at(800)),
      d: makeStep('d', at(1200)),
    });
    const { nodes, edges } = flowDefinitionToElements(flow as never);
    useFlowEditorStore.getState().setFlow(flow, nodes, edges);
    const noop = () => undefined;
    const { container } = renderWithProviders(
      <ReactFlowProvider>
        <CaptureFlowStore />
        <FlowCanvas onNodeClick={noop} onEdgeClick={noop} onPaneClick={noop} onNodeDoubleClick={noop} onDropOnCanvas={noop} />
      </ReactFlowProvider>,
    );
    const anchor = await waitFor(() => {
      const found = container.querySelector('[data-testid="rf__edge-e-a-limit-c"] .react-flow__edgeupdater-target');
      expect(found).not.toBeNull();
      return found!;
    });
    const handle = container.querySelector('.react-flow__node[data-id="d"] .react-flow__handle.target')!;
    Object.assign(document, { elementFromPoint: () => handle, elementsFromPoint: () => [handle] });

    act(() => { fireEvent.mouseDown(anchor, { button: 0, clientX: 1, clientY: 1 }); });
    act(() => { fireEvent.mouseMove(document, { clientX: 5, clientY: 5 }); });
    act(() => { fireEvent.mouseUp(handle, { clientX: 5, clientY: 5 }); });

    const step = useFlowEditorStore.getState().flowDefinition!.steps.a;
    expect(step.transitions).toMatchObject([{ nextStepInstanceId: 'b', onMaxTransitions: { nextStepInstanceId: 'd' } }]);
    expect(step.transitions).toHaveLength(1);
    expect(step.defaultNextStepInstanceId).toBeUndefined();
  });
});

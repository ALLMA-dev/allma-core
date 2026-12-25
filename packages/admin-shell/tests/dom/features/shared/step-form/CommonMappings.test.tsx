import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { Accordion } from '@mantine/core';
import { useForm, type UseFormReturnType } from '@mantine/form';
import type { StepInstance } from '@allma/core-types';

vi.mock('@allma/ui-components', () => ({ EditableJsonView: () => null }));

import { CommonMappings } from '../../../../../src/features/shared/step-form/components/CommonMappings.js';
import { makeNode, makeStep, makeEdge } from '../../../../_helpers/fixtures/flow-editor.js';
import { renderWithProviders } from '../../../../_helpers/render.js';

let form: UseFormReturnType<StepInstance>;

function Harness(): JSX.Element {
  form = useForm<StepInstance>({
    initialValues: makeStep('a', {
      defaultNextStepInstanceId: 'b',
      transitions: [{ condition: '$.x', nextStepInstanceId: 'b' }],
    } as never),
  });
  return (
    <Accordion defaultValue="mappings">
      <CommonMappings
        form={form}
        readOnly={false}
        nodes={[makeNode('a'), makeNode('b'), makeNode('c')]}
        edges={[makeEdge('e1', 'a', 'b', { data: { edgeType: 'conditional', condition: '$.x' } })]}
        appliedDefinition={null}
      />
    </Accordion>
  );
}

describe('CommonMappings transition limits', () => {
  it('writes each limit and outcome to the field that the engine reads', () => {
    renderWithProviders(<Harness />);
    const choose = (input: HTMLElement, option: RegExp) => {
      fireEvent.click(input);
      fireEvent.click(within(document.getElementById(input.getAttribute('aria-controls')!)!).getByText(option));
    };

    const [defaultLimit, conditionalLimit] = screen.getAllByLabelText('Transition limit');
    fireEvent.change(defaultLimit, { target: { value: '0' } });
    fireEvent.change(conditionalLimit, { target: { value: '3' } });
    const [defaultOutcome, conditionalOutcome] = screen.getAllByLabelText('At the limit', { selector: 'input' });
    choose(defaultOutcome, /End this path/);
    choose(conditionalOutcome, /\(c\)/);
    choose(screen.getByLabelText(/step setting/, { selector: 'input' }), /Fail the flow/);

    expect(form.values).toMatchObject({
      defaultNextMaxTransitions: 0,
      defaultNextOnMaxTransitions: { behavior: 'END_PATH' },
      transitions: [{ nextStepInstanceId: 'b', maxTransitions: 3, onMaxTransitions: { behavior: 'GO_TO_STEP', nextStepInstanceId: 'c' } }],
      onMaxTransitions: { behavior: 'FAIL' },
    });
  });
});

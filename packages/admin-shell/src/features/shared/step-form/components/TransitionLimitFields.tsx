import { Group, NumberInput, Select } from '@mantine/core';
import { UseFormReturnType } from '@mantine/form';
import { StepInstance, TransitionLimitOutcome } from '@allma/core-types';
import React from 'react';

const STEP_PREFIX = 'step:';

const toOption = (outcome: TransitionLimitOutcome | undefined): string | null => {
    if (!outcome) return null;
    return outcome.behavior === 'GO_TO_STEP' ? `${STEP_PREFIX}${outcome.nextStepInstanceId}` : outcome.behavior;
};

const fromOption = (option: string | null): TransitionLimitOutcome | undefined => {
    if (!option) return undefined;
    if (option.startsWith(STEP_PREFIX)) return { behavior: 'GO_TO_STEP', nextStepInstanceId: option.slice(STEP_PREFIX.length) };
    return { behavior: option as 'FAIL' | 'END_PATH' };
};

interface TransitionLimitFieldsProps {
    form: UseFormReturnType<StepInstance>;
    /** Form path of the limit. Omit it for the step-level outcome, which has no limit of its own. */
    limitPath?: string;
    outcomePath: string;
    outcomeLabel: React.ReactNode;
    placeholder: string;
    nodeOptions: { value: string; label: string }[];
    readOnly: boolean;
}

export function TransitionLimitFields({ form, limitPath, outcomePath, outcomeLabel, placeholder, nodeOptions, readOnly }: TransitionLimitFieldsProps) {
    const setValue = (path: string, value: unknown) => form.setFieldValue(path as any, value as any);

    return (
        <Group grow align="flex-end">
            {limitPath && (
                <NumberInput
                    label="Transition limit"
                    placeholder="5"
                    min={0}
                    allowDecimal={false}
                    value={form.getInputProps(limitPath).value ?? ''}
                    onChange={value => setValue(limitPath, typeof value === 'number' ? value : undefined)}
                    readOnly={readOnly}
                />
            )}
            <Select
                label={outcomeLabel}
                placeholder={placeholder}
                data={[
                    { value: 'FAIL', label: 'Fail the flow' },
                    { value: 'END_PATH', label: 'End this path' },
                    { group: 'Go to step', items: nodeOptions.map(o => ({ ...o, value: `${STEP_PREFIX}${o.value}` })) },
                ]}
                value={toOption(form.getInputProps(outcomePath).value)}
                onChange={option => setValue(outcomePath, fromOption(option))}
                readOnly={readOnly}
                searchable clearable
            />
        </Group>
    );
}

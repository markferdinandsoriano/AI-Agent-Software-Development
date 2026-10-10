import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PlanTask, ProjectPlanPayload } from '@aico/shared';
import { PlanDetails } from './plan-details';

let n = 0;
const t = (key: string, role: PlanTask['role'], runnable: boolean, dependsOn: string[] = []): PlanTask => ({
  taskId: `0190a000-0000-7000-8000-${(++n).toString(16).padStart(12, '0')}`,
  key,
  title: `Task ${key}`,
  role,
  objective: 'Do it.',
  acceptanceCriteria: [],
  dependsOn,
  runnable,
});

describe('PlanDetails', () => {
  it('counts runnable planning tasks, names why others won’t run, shows merged order and explains it', () => {
    const plan: ProjectPlanPayload = {
      summary: 'Plan.',
      tasks: [
        t('el', 'ENGINEERING_LEAD', true, ['ba', 'pm']),
        t('pm', 'PRODUCT_MANAGER', true, ['ba']),
        t('ba', 'BUSINESS_ANALYST', true),
        t('web', 'FRONTEND', false, ['el']),
        t('qa', 'QA', false),
      ],
    };
    render(<PlanDetails plan={plan} projectName="Spring launch" />);
    expect(screen.getByText('3 tasks will run when the plan is approved.')).toBeInTheDocument();
    expect(screen.getByText('After: “Task ba”, “Task pm”')).toBeInTheDocument();
    // Phase 4 (ux §6.8): frontend runs now, so a non-runnable one has no agent.
    expect(screen.getByText('· no Frontend Developer agent is available, so it will be blocked')).toBeInTheDocument();
    expect(screen.queryByText(/Phase 4/)).not.toBeInTheDocument();
    // Phase 5: security and QA run too; nothing says "runs in Phase 5" any more.
    expect(screen.getByText('· no QA Engineer agent is available, so it will be blocked')).toBeInTheDocument();
    expect(screen.queryByText(/Phase 5/)).not.toBeInTheDocument();
    expect(
      screen.getByText('Planning tasks always run in this order: Business Analyst, then Product Manager, then Engineering Team Lead.'),
    ).toBeInTheDocument();
  });

  it('says a planning role without an agent will be blocked, and omits the order line with one planning role', () => {
    render(<PlanDetails plan={{ summary: 'Plan.', tasks: [t('ba', 'BUSINESS_ANALYST', false)] }} projectName="P" />);
    expect(screen.getByText('· no Business Analyst agent is available, so it will be blocked')).toBeInTheDocument();
    expect(screen.queryByText(/Planning tasks always run in this order/)).not.toBeInTheDocument();
  });
});

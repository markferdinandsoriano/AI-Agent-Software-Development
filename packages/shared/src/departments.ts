export interface DepartmentTemplate {
  name: string;
  description: string;
  children?: readonly DepartmentTemplate[];
}

export const DEFAULT_DEPARTMENT_TREE: readonly DepartmentTemplate[] = [
  { name: 'Executive Office', description: 'CEO agent and company-level coordination.' },
  {
    name: 'Business Analysis',
    description: 'Requirements discovery, business rules, user stories and acceptance criteria.',
  },
  { name: 'Product Management', description: 'Backlog, prioritization, milestones and delivery sequencing.' },
  { name: 'UI/UX', description: 'User flows, layouts, design tokens and accessibility.' },
  {
    name: 'Engineering',
    description: 'Architecture, implementation standards and release readiness.',
    children: [
      { name: 'Frontend Development', description: 'Accessible user interfaces and API integration.' },
      { name: 'Backend Development', description: 'APIs, domain services, schemas and background processing.' },
      { name: 'Security Engineering', description: 'Authorization review, vulnerability analysis and remediation.' },
      { name: 'Quality Assurance', description: 'Test plans, automated testing and defect verification.' },
    ],
  },
];

export function flattenDepartmentTemplates(tree: readonly DepartmentTemplate[]): DepartmentTemplate[] {
  return tree.flatMap((node) => [node, ...flattenDepartmentTemplates(node.children ?? [])]);
}

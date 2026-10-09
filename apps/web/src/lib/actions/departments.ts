'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createDepartmentBodySchema, departmentSchema } from '@aico/shared';
import { apiSend, apiSendNoContent } from '../api/client';
import { type ActionState, apiErrorState, formErrorState, formText, formValues, zodErrorState } from './state';

const BAD_SUBMISSION = 'That submission could not be read. Reload the page and try again.';
const optionalId = z.union([z.literal(''), z.uuid()]);

export async function saveDepartmentAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const id = optionalId.safeParse(formText(formData, 'departmentId'));
  if (!id.success) return formErrorState('Invalid department.', values);
  const parsed = createDepartmentBodySchema.safeParse({
    name: formText(formData, 'name'),
    description: formText(formData, 'description'),
    parentDepartmentId: formText(formData, 'parentDepartmentId') || null,
  });
  if (!parsed.success) return zodErrorState(parsed.error, values);

  const result = id.data
    ? await apiSend('PATCH', `/api/v1/departments/${id.data}`, parsed.data, departmentSchema)
    : await apiSend('POST', '/api/v1/departments', parsed.data, departmentSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  revalidatePath('/organization');
  return { status: 'success', message: id.data ? 'Department updated.' : 'Department created.', data: { id: result.data.id } };
}

export async function deleteDepartmentAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const id = z.uuid().safeParse(formText(formData, 'departmentId'));
  if (!id.success) return formErrorState('Invalid department.', {});
  const result = await apiSendNoContent('DELETE', `/api/v1/departments/${id.data}`);
  if (!result.ok) return apiErrorState(result.error, {});
  revalidatePath('/organization');
  return { status: 'success', message: 'Department deleted.' };
}

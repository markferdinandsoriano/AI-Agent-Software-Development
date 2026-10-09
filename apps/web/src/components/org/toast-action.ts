import { toast } from 'sonner';
import type { ActionState } from '@/lib/actions/state';

/**
 * Wraps a server action so the success toast fires as soon as the action resolves. Showing it from an effect would
 * be lost when the revalidated page unmounts the component first (for example after deleting the last department).
 */
export function withSuccessToast(action: (previous: ActionState, formData: FormData) => Promise<ActionState>) {
  return async (previous: ActionState, formData: FormData): Promise<ActionState> => {
    const result = await action(previous, formData);
    if (result.status !== 'success') return result;
    toast.success(result.message);
    // Marks the state as already announced so the inline status region does not announce it a second time.
    return { ...result, announced: true };
  };
}

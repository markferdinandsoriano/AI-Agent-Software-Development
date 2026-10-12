import 'server-only';
import { cache } from 'react';
import { projectDetailSchema } from '@aico/shared';
import { apiGet } from '../api/client';

/** Memoized per request so the page and its generateMetadata share one API call. */
export const getProject = cache((id: string) => apiGet(`/api/v1/projects/${id}`, projectDetailSchema));

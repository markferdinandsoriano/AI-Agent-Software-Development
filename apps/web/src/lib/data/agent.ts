import 'server-only';
import { cache } from 'react';
import { agentSchema } from '@aico/shared';
import { apiGet } from '../api/client';

/** Memoized per request so a page and its generateMetadata share one API call. */
export const getAgent = cache((id: string) => apiGet(`/api/v1/agents/${id}`, agentSchema));
